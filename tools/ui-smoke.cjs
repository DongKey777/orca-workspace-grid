"use strict";

const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { chromium } = require("playwright");
const { build } = require("esbuild");

function mockOrca({ saved, remembered, backups }) {
  const batches = new Map();
  const sessions = ["First", "Second", "Third"].map((title, i) => ({
    id: "example-chat-" + i,
    title,
    agent: "codex",
    workspace: "main",
    project: i < 2 ? "Demo" : "Library",
    state: "done",
    updatedAt: Date.now() - i * 1000,
  }));
  const storage = { ...saved };
  const test = (window.testGrid = {
    storage,
    reads: [],
    actions: [],
    sends: [],
    files: [],
    previews: [],
    backups,
    stops: [],
  });
  const disposable = () => ({ dispose() {} });
  const doc = { value: "", readOnly: false, onReplace: disposable, dispose() {} };
  window.orca = {
    document: { session: async () => doc },
    host: { has: () => false },
    storage: {
      get: async (key) => storage[key] ?? null,
      set: async (key, value) => {
        storage[key] = value;
      },
      onDidChange: disposable,
    },
    plugin: {
      on(event, handler) {
        if (event === "grid.changed") test.changed = handler;
        return disposable();
      },
      async request(method, a) {
        switch (method) {
          case "grid.backup": {
            // In-memory host facade only. Never persist draft text to layout storage.
            if (a.action === "list")
              return {
                identities: Object.values(test.backups)
                  .filter((v) => v.kind === a.kind && v.content !== undefined)
                  .map((v) => v.identity),
              };
            const key = JSON.stringify([a.kind, a.identity]);
            const prev = test.backups[key] ?? { revision: "initial" };
            if (a.action === "read") return { ...prev, persistent: true };
            if (a.revision !== prev.revision)
              throw Object.assign(Error("conflict"), { code: "conflict" });
            const revision = prev.revision + "1";
            if (a.action === "clear") {
              test.backups[key] = { revision };
              return { revision, persistent: true };
            }
            if (a.action !== "write") throw Error("Unexpected backup operation");
            const batch = batches.get(a.nonce) ?? "";
            if (a.offset !== batch.length) throw Error("Out of sequence");
            const bytes = batch + atob(a.content);
            if (bytes.length < a.size) {
              batches.set(a.nonce, bytes);
              return { received: bytes.length };
            }
            batches.delete(a.nonce);
            test.backups[key] = {
              revision,
              content: btoa(bytes),
              metadata: a.metadata,
              kind: a.kind,
              identity: a.identity,
            };
            return { revision, persistent: true, received: bytes.length };
          }
          case "grid.stop":
            test.stops.push(a);
            return { stopped: true };
          case "grid.visible":
            return {};
          case "grid.list":
            return { sessions };
          case "grid.welcome":
            if (a.action === "shown") storage.seen = true;
            return { show: a.action === "claim" && !storage.seen && !remembered };
          case "grid.stream":
            test.actions.push(a.action);
            if (a.action === "disconnect") remembered = false;
            return {
              connected: false,
              configured: remembered,
              saved: remembered,
              issue: remembered ? "restore_failed" : undefined,
              canSave: true,
              auto: !remembered,
            };
          case "grid.read":
            test.reads.push(a.id);
            if (test.readFailure === a.id) throw { code: "conflict" };
            if (test.liveId === a.id)
              return {
                id: a.id,
                live: true,
                scope: a.id,
                version: "snapshot",
                liveRevision: "base",
                state: "working",
                entries: [
                  { kind: "message", role: "assistant", itemId: "reply", text: test.liveText },
                ],
                truncated: false,
                ...test.timeline,
              };
            return {
              id: a.id,
              version: test.update ?? "1",
              state: test.working ? "working" : "done",
              turnKey: test.working ? "mock-turn" : undefined,
              scope: a.id,
              draftKey: a.id + "-draft",
              queue: { key: "a".repeat(64), cards: [] },
              entries: [
                {
                  kind: "message",
                  role: "user",
                  text: "문서 확인",
                  files: [{ name: "sample.txt", key: "fixture" }],
                },
                {
                  kind: "tool",
                  name: "Diff",
                  state: "completed",
                  changed: [
                    { path: "docs/new.md", deleted: false },
                    { path: "old.ts", deleted: true },
                  ],
                  turn: "change",
                  settled: { seconds: 2, outcome: "done" },
                },
                {
                  kind: "message",
                  role: "assistant",
                  turn: "change",
                  text:
                    (test.update ?? "") +
                    "**[README 초안](file:///project/README.md)** · [한글 경로](./문서%20(예시).md#L3C2)\n\n\x60src/index.ts:5\x60, docs/guide.md. [제외](javascript:bad)\n\n\x60\x60\x60txt\nexample.md\n\x60\x60\x60",
                },
              ],
              truncated: false,
            };
          case "grid.openFile":
          case "grid.attachmentAction":
            if (a.destination === "info" && test.holdInfo) {
              test.holdInfo = false;
              await new Promise((resolve) => {
                test.resumeInfo = resolve;
              });
              throw { code: "rate_limited" };
            }
            if (a.destination === "info")
              return {
                path: "/project/" + (a.key ? "sample.txt" : "README.md"),
                system: true,
                html: false,
              };
            test.files.push(a);
            if (a.destination === "side") {
              if (test.slow === a.href)
                await new Promise((resolve) => {
                  test.resumeFile = resolve;
                });
              const relative = a.href.split("#")[0].replace(/^file:\/\/\/project\//, "");
              return {
                path: "/project/" + relative,
                relative,
                kind: "text",
                text: "# Demo\n\nGrid preview\n\n[코드](src/example.ts:3)",
                ...(a.href.includes("#L3C2") ? { line: 3, column: 2 } : {}),
              };
            }
            return { opened: true };
          case "grid.preview":
            test.previews.push(a.key);
            return { text: "<img src=x onerror=alert(1)>" };
          case "grid.options":
            return undefined;
          case "grid.sendFiles":
          case "grid.send":
            test.sends.push({
              method,
              id: a.id,
              text: a.text,
              ...(a.steer ? { steer: true } : {}),
            });
            await new Promise((resolve) => {
              test.finish = resolve;
            });
            return { id: a.id, accepted: true, delivery: "admitted_submitted" };
          default:
            throw Error("Unexpected mock call " + method);
        }
      },
    },
  };
}

async function olderHistory(page) {
  await page.evaluate(() => {
    const grid = window.testGrid;
    const request = orca.plugin.request;
    const message = (text) => ({ itemId: text, kind: "message", role: "assistant", text });
    grid.liveId = "example-chat-0";
    grid.timeline = {
      state: "done",
      entries: [message("Newest message")],
      older: "empty",
    };
    grid.pages = [];
    let failOnce = true;
    orca.plugin.request = async (method, input) => {
      if (method !== "grid.older") return request(method, input);
      const { id, token } = input;
      grid.pages.push(token);
      const page = { id, scope: id, entries: [] };
      if (token === "empty") {
        await new Promise((resolve) => (grid.releaseOlder = resolve));
        return { ...page, older: "middle" };
      }
      if (token === "middle") {
        page.entries = Array.from({ length: 50 }, (_, i) => message("Middle " + i));
        return { ...page, older: "oldest" };
      }
      if (token !== "oldest") throw Error("unexpected page token");
      if (failOnce) {
        failOnce = false;
        throw { code: "invalid_params" };
      }
      return { ...page, entries: [message("Oldest message")] };
    };
  });
  const pane = page.locator('[data-slot="0"]');
  const stream = pane.locator(".transcript");
  const calls = () => page.evaluate(() => testGrid.pages);
  const frames = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  await pane.locator(".pick").click();
  await page.locator(".picker .result").filter({ hasText: "First" }).click();
  await stream.getByText("Newest message", { exact: true }).waitFor();
  assert.equal(await stream.evaluate((s) => s.scrollHeight === s.clientHeight), true);
  assert.equal(await pane.getByRole("button", { name: /이전 대화/ }).count(), 0);
  await stream.hover();
  await page.mouse.wheel(0, 120);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await frames();
  assert.deepEqual(await calls(), []);

  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => !!testGrid.releaseOlder);
  await page.mouse.wheel(0, -120);
  await page.mouse.wheel(0, -120);
  await frames();
  assert.deepEqual(await calls(), ["empty"]);
  await page.evaluate(() => testGrid.releaseOlder());
  const anchor = stream.getByText("Middle 0", { exact: true });
  await anchor.waitFor();
  await frames();
  assert.deepEqual(await calls(), ["empty", "middle"]);
  assert.equal(await stream.evaluate((s) => s.scrollTop > 0), true);

  await page.mouse.wheel(0, -10000);
  const status = pane.locator(".history-status");
  await status.filter({ hasText: "다시 시도" }).waitFor();
  await page.waitForFunction(
    () => document.querySelector('[data-slot="0"] .transcript').scrollTop === 0,
  );
  assert.deepEqual(await calls(), ["empty", "middle", "oldest"]);
  const before = await anchor.boundingBox();
  await page.mouse.wheel(0, -1);
  await stream.getByText("Oldest message", { exact: true }).waitFor();
  await status.waitFor({ state: "hidden" });
  await frames();
  assert.ok(Math.abs((await anchor.boundingBox()).y - before.y) < 2);
  assert.equal(await anchor.count(), 1);
  await page.mouse.wheel(0, -10000);
  await frames();
  assert.deepEqual(await calls(), ["empty", "middle", "oldest", "oldest"]);
  await pane.locator(".latest").click();
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-slot="0"] .transcript');
    return s.scrollHeight - s.clientHeight - s.scrollTop < 2;
  });
  console.log("PASS upward wheel on short history, empty page, retry at top, anchor and latest");
}

async function imageRecovery(page) {
  await page.evaluate(() => {
    const original = orca.plugin.request;
    const bytes = document.createElement("canvas").toDataURL("image/png").split(",")[1];
    const names = ["c11", "c12", "c13", "c21", "c22", "c23", "c24"];
    testGrid.imageRequests = Object.fromEntries(names.map((key) => [key, []]));
    orca.plugin.request = async (method, input, options) => {
      if (method !== "grid.image") return original(method, input, options);
      const { key, offset } = input;
      const requests = testGrid.imageRequests[key];
      requests.push(offset);
      if (key === "c11" && !testGrid.restored)
        throw { code: "action_failed", message: "image_unavailable" };
      if (key === "c12" && requests.length <= 2) {
        if (offset) throw { code: "conflict" };
        return {
          key,
          offset,
          total: 8,
          content: "AAAA",
          digest: "a".repeat(64),
          type: "image/png",
        };
      }
      if (key === "c13") throw { code: "too_large" };
      if (key === "c21") throw { code: "not_permitted" };
      return {
        key,
        offset,
        total: bytes.length,
        content: bytes,
        digest: "b".repeat(64),
        type: "image/png",
      };
    };
    testGrid.timeline = {
      version: "images",
      entries: [
        {
          kind: "message",
          role: "assistant",
          text: "Viewed image",
          images: names.map((key) => ({ key, alt: key + ".png" })),
        },
      ],
    };
    testGrid.changed({ ids: [testGrid.liveId] });
  });
  const tiles = page.locator('[data-slot="0"] .image-tile');
  await tiles.nth(0).getByText("원본 읽기 실패").waitFor();
  await tiles.nth(1).locator("img").waitFor();
  await tiles.nth(2).getByText("크기 초과").waitFor();
  await tiles.nth(3).getByText("접근 제한").waitFor();
  await tiles.nth(6).locator("img").waitFor();
  assert.deepEqual(await page.evaluate(() => testGrid.imageRequests.c12), [0, 4, 0]);
  assert.deepEqual(await page.evaluate(() => testGrid.imageRequests.c11), [0]);
  await page.evaluate(() => {
    testGrid.restored = true;
  });
  await tiles.nth(0).click();
  await tiles.nth(0).locator("img").waitFor();
  assert.deepEqual(await page.evaluate(() => testGrid.imageRequests.c11), [0, 0]);
  await tiles.nth(0).click();
  await page.locator(".image-viewer[open]").waitFor();
  await page.keyboard.press("Escape");
  console.log(
    "PASS seven image tiles, one clean transfer restart, specific failure labels and manual retry",
  );
}

async function changedFileOrigins(page) {
  const path = "/other/면접 자료/설계 사례.md";
  const demo = "/other/면접 자료/데모.html";
  await page.evaluate(
    ({ path, demo }) => {
      const request = orca.plugin.request;
      testGrid.calls = [];
      orca.plugin.request = async (method, a) => {
        if (method === "grid.openFile") testGrid.calls.push(a);
        return request(method, a);
      };
      testGrid.timeline = {
        version: "changed-files",
        state: "done",
        entries: [
          {
            kind: "tool",
            name: "Diff",
            state: "completed",
            changed: [path, demo].map((file) => ({ path: file, deleted: false })),
          },
          { kind: "message", role: "assistant", text: "[일반 링크](/other/demo.html)" },
        ],
      };
      testGrid.changed({ ids: [testGrid.liveId] });
    },
    { path, demo },
  );
  const pane = page.locator('[data-slot="0"]');
  const markdown = pane
    .locator(".changed-files button.file-row")
    .filter({ hasText: "설계 사례.md" });
  await markdown.waitFor();
  await markdown.evaluate((node) => node.click());
  assert.deepEqual(await page.evaluate(() => testGrid.calls), []);
  await markdown.click();
  await page.locator(".file-pane .side-markdown h1").waitFor();
  await pane.locator(".changed-files button.file-row").filter({ hasText: "데모.html" }).click();
  await markdown.click({ button: "right" });
  await page.locator('[data-link-action-popover] [data-destination="finder"]').click();
  await pane.getByText("일반 링크", { exact: true }).click({ modifiers: ["Meta"] });
  const calls = await page.evaluate(() => testGrid.calls);
  assert.deepEqual(
    calls.map((a) => [a.destination, a.href, a.fromChange]),
    [
      ["side", path, true],
      ["browser", demo, true],
      ["info", path, true],
      ["finder", path, true],
      ["browser", "/other/demo.html", undefined],
    ],
  );
  console.log("PASS changed-file clicks and menu actions stay distinct from plain links");
}

async function workerCounts(page) {
  const pane = page.locator('[data-slot="0"]');
  const group = pane.locator(".agent-cluster");
  const header = group.locator(":scope > summary");
  const pill = pane.locator("[data-worker-dock-pill]");
  async function update(states) {
    await page.evaluate((states) => {
      const roster = states.map((state, index) => ({
        key: "review-" + index,
        label: "검토 " + (index + 1),
        state,
        groupKey: "team",
        startedAt: Date.now() - 3000,
      }));
      testGrid.timeline = {
        version: states.join("/"),
        state: "working",
        entries: roster.map((agent, i) => ({
          itemId: "launch-" + i,
          kind: "subagent",
          roster: [agent],
        })),
        workers: roster
          .filter((agent) => agent.state === "working")
          .map((agent) => ({ ...agent, kind: "agent" })),
      };
      testGrid.changed({ ids: [testGrid.liveId] });
    }, states);
  }
  const states = Array.from({ length: 10 }, (_, i) => (i < 3 ? "working" : "completed"));
  await update(states);
  await header.filter({ hasText: "3개 작업 중" }).waitFor();
  assert.match(await header.innerText(), /하위 에이전트 10개 시작\s*· 3개 작업 중/);
  assert.equal(await pill.innerText(), "3개 실행 중");
  await pill.click();
  const rows = pane.locator("[data-worker-dock-row]");
  assert.equal(await rows.count(), 3);
  await rows.first().click();
  assert.equal(await group.locator(".agent-log").count(), 10);
  assert.equal(await group.locator(".agent-log[open]").count(), 1);
  const tally = group.locator(".agent-totals");
  assert.equal(await tally.innerText(), "전체 10개 · 3개 작업 중 · 7개 완료");
  states[0] = "failed";
  states[1] = "stopped";
  await update(states);
  await tally.filter({ hasText: "1개 실패" }).waitFor();
  assert.equal(
    await tally.innerText(),
    "전체 10개 · 1개 작업 중 · 7개 완료 · 1개 실패 · 1개 중지됨",
  );
  assert.equal(await group.locator(".agent-log[open]").count(), 1);
  assert.equal(await pill.innerText(), "1개 실행 중");
  assert.match(await header.innerText(), /1개 작업 중 \+1개 실패/);
  states[2] = "completed";
  await update(states);
  await pill.waitFor({ state: "hidden" });
  assert.match(await header.innerText(), /하위 에이전트 10개 실행\s*· 1개 실패/);
  assert.equal(await tally.innerText(), "전체 10개 · 8개 완료 · 1개 실패 · 1개 중지됨");
  await update(Array(10).fill("completed"));
  await header.filter({ hasText: "완료됨" }).waitFor();
  assert.equal(await tally.innerText(), "전체 10개 · 10개 완료");
  console.log("PASS ten agents, live dock subset, mixed outcomes and final totals");
}

async function mixedTimeline(page) {
  await page.evaluate(() => {
    const turn = "a".repeat(64);
    const key = "b".repeat(64);
    const label = "native_count_check";
    const agent = { key, label, state: "working", groupKey: "c".repeat(64) };
    const commands = Array.from({ length: 6 }, (_, index) => ({
      kind: "tool",
      itemId: "command-" + index,
      turn,
      name: "shell",
      state: index === 5 ? "running" : "completed",
      detail: "/bin/zsh -lc 'echo step-" + index + "'",
    }));
    const child = { kind: "subagent", turn, agentKey: key, role: "assistant" };
    testGrid.timeline = {
      version: "mixed",
      activeTurn: turn,
      entries: [
        { kind: "message", turn, role: "assistant", text: "명령과 에이전트 상태를 확인할게." },
        commands[0],
        { kind: "subagent", turn, itemId: "launch", roster: [agent] },
        commands[1],
        { ...child, itemId: "child-1", text: "하위 작업 시작" },
        ...commands.slice(2),
        { ...child, itemId: "child-2", text: "하위 작업 진행" },
      ],
      workers: [{ key, label, kind: "agent", state: "working" }],
    };
    testGrid.changed({ ids: [testGrid.liveId] });
  });
  const pane = page.locator('[data-slot="0"]');
  const pill = pane.locator("[data-worker-dock-pill]");
  await pill.waitFor();
  assert.equal(await pill.innerText(), "1개 실행 중");
  assert.equal(await pane.locator(".tool-group").count(), 1);
  assert.equal(await pane.locator(".tool-title").innerText(), "명령 6개 실행 중");
  assert.equal(await pane.locator(".tool-latest").innerText(), "echo step-5");
  assert.doesNotMatch(await pane.innerText(), /\/bin\/zsh|Ran subagent/);
  const agent = pane.locator("details.agent-log");
  assert.equal(await agent.count(), 1);
  assert.equal(await agent.locator("summary .agent-name").innerText(), "native_count_check");
  await pill.click();
  const row = pane.locator("[data-worker-dock-row]");
  assert.equal(await row.count(), 1);
  await row.click();
  await agent.getByText("하위 작업 진행", { exact: true }).waitFor();
  assert.equal(await agent.locator(".agent-step").count(), 2);
  assert.equal(await pill.getAttribute("aria-expanded"), "false");
  await page.evaluate(() => {
    const timeline = testGrid.timeline;
    timeline.version = "done";
    timeline.state = "done";
    timeline.workers = [];
    delete timeline.activeTurn;
    for (const entry of timeline.entries) {
      if (entry.kind === "tool") entry.state = "completed";
      if (entry.roster) entry.roster[0].state = "completed";
    }
    testGrid.changed({ ids: [testGrid.liveId] });
  });
  await pill.waitFor({ state: "hidden" });
  assert.equal(await pane.locator(".tool-title").innerText(), "명령 6개 실행함");
  console.log("PASS six interleaved commands, one agent disclosure and live worker count");
}

async function interactiveQuestions(page) {
  const id = "example-chat-2";
  await page.evaluate((id) => {
    const state = window.testGrid;
    state.answers = [];
    const request = orca.plugin.request;
    orca.plugin.request = async (method, a) => {
      if (method === "grid.answer") {
        state.answers.push(a);
        if (state.holdAnswer) {
          state.holdAnswer = false;
          await new Promise((resolve) => {
            state.releaseAnswer = resolve;
          });
        }
        if (a.key === state.prompt?.key) state.prompt = undefined;
        return { accepted: true };
      }
      const result = await request(method, a);
      if (method === "grid.read" && a.id === id)
        return { ...result, question: state.prompt, version: state.prompt?.key ?? "empty" };
      return result;
    };
  }, id);
  const panel = page.locator('[data-slot="1"]');
  const card = panel.locator("[data-native-chat-question-card]");
  const compose = panel.locator(".compose textarea");
  const field = card.locator("[data-native-chat-answer-field]");
  const choices = card.locator(".ask-choice");
  const option = (label) => ({ label });
  const share = {
    title: "공유 범위",
    options: ["전체", "팀만", "보류"].map(option),
    multi: false,
    allowText: true,
  };
  const show = async (key, questions, kind = "async") => {
    await page.evaluate(
      ({ id, prompt }) => {
        testGrid.prompt = prompt;
        testGrid.changed({ ids: [id] });
      },
      { id, prompt: { key, kind, questions } },
    );
    await card.filter({ hasText: questions[0].title }).waitFor();
    assert.equal(await page.locator(".ask-card:visible").count(), 1);
  };
  const answers = () =>
    page.evaluate(() =>
      testGrid.answers.map(({ id, key, action, answers }) => ({
        id,
        key,
        action,
        ...(answers ? { answers } : {}),
      })),
    );
  const answered = async (key, values) => {
    await card.waitFor({ state: "hidden" });
    assert.deepEqual((await answers()).at(-1), { id, key, action: "answer", answers: values });
    assert.equal(await compose.inputValue(), "초안 유지");
  };

  await compose.fill("초안 유지");
  await show("one", [share]);
  await choices.first().evaluate((n) => n.click());
  assert.equal(await choices.first().getAttribute("aria-pressed"), "false");
  await page.evaluate(() => {
    testGrid.holdAnswer = true;
  });
  await choices.nth(1).click();
  await page.waitForFunction(() => !!testGrid.releaseAnswer);
  assert.ok(await choices.nth(1).isDisabled());
  await page.keyboard.press("Enter");
  await page.evaluate(() => testGrid.releaseAnswer());
  await answered("one", [{ selected: [1] }]);
  assert.equal((await answers()).length, 1);
  console.log(
    "PASS interactive choices, synthetic click refusal, pending submit lock and scoped chat draft",
  );

  await show("group", [
    share,
    { ...share, title: "문서 형식", options: ["Markdown (Recommended)", "PDF"].map(option) },
  ]);
  await choices.nth(2).click();
  await card.getByText("문서 형식").waitFor();
  await card.getByText("추천", { exact: true }).waitFor();
  await card.getByRole("button", { name: "이전 질문" }).click();
  assert.equal(await choices.nth(2).getAttribute("aria-pressed"), "true");
  await card.press("ArrowRight");
  await card.press("1");
  await answered("group", [{ selected: [2] }, { selected: [0] }]);

  await show("text", [{ ...share, title: "문서 제목", options: [] }]);
  await field.fill("한글 답변");
  await field.dispatchEvent("compositionstart");
  await field.press("Enter");
  assert.equal((await answers()).length, 2);
  await field.dispatchEvent("compositionend");
  await field.fill("한글 답변");
  await field.press("Enter");
  await answered("text", [{ selected: [], other: "한글 답변" }]);
  console.log(
    "PASS multi-step answer, keyboard choice, recommendation label and IME-safe free text",
  );

  await show(
    "blocking",
    [{ ...share, title: "여러 항목 선택", multi: true, allowText: false }],
    "blocking",
  );
  assert.ok(await compose.isHidden());
  assert.ok(await field.isHidden());
  await choices.first().click();
  await choices.nth(2).click();
  await card.getByRole("button", { name: "제출" }).click();
  await answered("blocking", [{ selected: [0, 2] }]);
  await compose.waitFor();
  await show("old", [share]);
  await page.evaluate(() => {
    testGrid.holdAnswer = true;
    testGrid.releaseAnswer = null;
  });
  await choices.first().click();
  await page.waitForFunction(() => !!testGrid.releaseAnswer);
  await show("replacement", [{ ...share, title: "다음 질문" }]);
  await page.evaluate(() => testGrid.releaseAnswer());
  await card.getByRole("button", { name: "건너뛰기" }).click();
  await card.waitFor({ state: "hidden" });
  const sent = await answers();
  assert.equal(sent.length, 6);
  assert.deepEqual(sent.slice(-2), [
    { id, key: "old", action: "answer", answers: [{ selected: [0] }] },
    { id, key: "replacement", action: "skip" },
  ]);
  assert.equal(await compose.inputValue(), "초안 유지");
  assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
  console.log("PASS blocking multi-select, late reply isolation and skip without chat sends");
  await show("typed", [share]);
  const buttonRect = await choices.first().boundingBox(),
    fieldRect = await field.boundingBox();
  await page.mouse.click(buttonRect.x + 10, buttonRect.y + 10);
  await page.mouse.click(fieldRect.x + 10, fieldRect.y + 10);
  await page.waitForTimeout(280);
  assert.equal((await answers()).length, sent.length);
  await field.fill("직접 답변");
  await field.press("Enter");
  await answered("typed", [{ selected: [], other: "직접 답변" }]);
  console.log("PASS choosing the text field cancels a single-choice pending submit");
}

async function editableFiles(page) {
  // Use the actual Monaco and Tiptap bundles. Only the file bridge is simulated.
  await page.evaluate(() => {
    const state = window.testGrid;
    state.disk = {
      "file:///project/README.md": {
        relative: "README.md",
        text: "# Demo\n\nOriginal\n",
        revision: "a",
      },
      "src/index.ts:5": { relative: "src/index.ts", text: "const n = 1;\n", revision: "b" },
    };
    state.savedFiles = [];
    const request = orca.plugin.request;
    orca.plugin.request = async (method, a) => {
      const file = state.disk[a.href];
      if (method === "grid.openFile" && a.destination === "side" && file)
        return { kind: "text", path: "/project/" + file.relative, ...file };
      if (method !== "grid.saveFile") return request(method, a);
      if (!file || a.id !== "example-chat-2" || a.scope !== a.id || a.offset !== 0)
        throw Error("Wrong save target");
      const bytes = Uint8Array.from(atob(a.content), (c) => c.charCodeAt(0));
      if (a.size !== bytes.length) throw Error("Partial fixture save");
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (state.holdSave) {
        state.holdSave = false;
        await new Promise((resolve) => {
          state.resumeSave = resolve;
        });
      }
      if (file.revision !== a.revision)
        throw Object.assign(Error("conflict"), { code: "conflict" });
      file.text = text;
      file.revision += "1";
      state.savedFiles.push({ href: a.href, text });
      return { received: bytes.length, revision: file.revision };
    };
  });
  const pane = page.locator(".file-pane");
  const readme = "file:///project/README.md",
    code = "src/index.ts:5";
  const open = (href) =>
    page.locator('[data-slot="1"] [data-file-href="' + href + '"]').click({ modifiers: ["Meta"] });
  const disk = (href) => page.evaluate((key) => testGrid.disk[key].text, href);
  const dirty = pane.locator(".file-tab.active.dirty");
  const saved = pane.locator(".file-tab.active:not(.dirty):not(.saving)");
  const rich = pane.locator(".ProseMirror[contenteditable=true]");
  const source = pane.locator(".file-code-editor .monaco-editor");
  const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";
  const original = await disk(readme);
  await open(readme);
  await rich.waitFor();
  await page.keyboard.insertText("검토 ");
  await dirty.waitFor();
  await page.keyboard.press(undo);
  await saved.waitFor();
  assert.equal(await rich.locator("h1").textContent(), "Demo");
  await page.keyboard.insertText("검토 ");
  await dirty.waitFor();
  await open(code);
  await source.waitFor();
  await open(readme);
  await rich.waitFor();
  assert.equal(await rich.locator("h1").textContent(), "검토 Demo");
  assert.equal(await disk(readme), original);
  assert.equal(await pane.locator(".file-tab").count(), 2);
  const anotherChat = page.locator('[data-slot="0"] [data-file-href="file:///project/README.md"]');
  await anotherChat.click({ modifiers: ["Meta"] });
  await rich.waitFor();
  assert.equal(await pane.locator(".file-tab").count(), 2);
  assert.equal(await rich.locator("h1").textContent(), "검토 Demo");
  await open(readme);
  await rich.waitFor();
  await page.keyboard.press("Meta+s");
  await saved.waitFor();
  assert.equal(await disk(readme), original.replace("Demo", "검토 Demo"));
  console.log("PASS editable Markdown, undo, draft recovery across tabs and Cmd+S");

  await open(code);
  await source.waitFor();
  await page.keyboard.insertText("/*하나*/");
  await dirty.waitFor();
  await page.keyboard.press(undo);
  await saved.waitFor();
  await page.keyboard.insertText("/*하나*/");
  await dirty.waitFor();
  await page.evaluate(() => {
    testGrid.holdSave = true;
  });
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => !!testGrid.resumeSave);
  await page.keyboard.insertText("/*둘*/");
  await page.evaluate(() => testGrid.resumeSave());
  await pane.locator(".file-save:enabled").waitFor();
  assert.equal(await disk(code), "/*하나*/const n = 1;\n");
  await pane.locator(".file-save").click();
  await saved.waitFor();
  assert.equal(await disk(code), "/*하나*//*둘*/const n = 1;\n");
  console.log("PASS Monaco undo, Ctrl+S and edits made during a pending save");

  await open(code);
  await page.evaluate(() => {
    testGrid.resumeSave = null;
    testGrid.holdSave = true;
  });
  await page.keyboard.insertText("/*첫*/");
  await page.keyboard.press("Meta+s");
  await page.waitForFunction(() => !!testGrid.resumeSave);
  await page.keyboard.insertText("/*다음*/");
  await page.keyboard.press("Meta+s");
  await page.evaluate(() => testGrid.resumeSave());
  await saved.waitFor();
  const writes = await page.evaluate(() => testGrid.savedFiles.slice(-2));
  assert.equal(writes[0].text.includes("/*첫*/"), true);
  assert.equal(writes[0].text.includes("/*다음*/"), false);
  assert.equal(writes[1].text.includes("/*첫*//*다음*/"), true);
  assert.equal(await disk(code), writes[1].text);
  console.log("PASS repeated Cmd+S serializes a second snapshot after the active save");

  await open(code);
  await page.keyboard.insertText("/*셋*/");
  await dirty.waitFor();
  await page.evaluate((key) => {
    testGrid.disk[key].text = "const external = 2;\n";
    testGrid.disk[key].revision += "external";
  }, code);
  await pane.locator(".file-save").click();
  await pane.getByRole("button", { name: "비교", exact: true }).click();
  await pane.locator(".monaco-diff-editor").waitFor();
  assert.equal(await disk(code), "const external = 2;\n");
  const close = pane.getByRole("button", { name: "파일 창 닫기" });
  await close.click();
  await page.locator('.file-confirm [data-action="cancel"]').click();
  await dirty.waitFor();
  await close.click();
  await page.locator('.file-confirm [data-action="discard"]').click();
  await pane.waitFor({ state: "hidden" });
  assert.equal(await disk(code), "const external = 2;\n");
  assert.equal(await page.evaluate(() => testGrid.savedFiles.length), 5);
  assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
  console.log("PASS conflict comparison and cancel/discard preserve the external version");
}

async function run() {
  const bundle = await build({
    entryPoints: [join(__dirname, "../editor/main.ts")],
    platform: "browser",
    format: "esm",
    bundle: true,
    write: false,
  });
  const executablePath = [
    process.env.CHROME_PATH,
    chromium.executablePath(),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find((f) => f && existsSync(f));
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ["--disable-background-networking", "--disable-extensions", "--no-first-run"],
  });
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    const at = (selector) => page.locator(selector);
    const start = at(".stream-welcome[open]");
    const input = at('[data-slot="0"] .compose textarea');
    const mount = async (saved = {}, remembered = false, backups = {}) => {
      await page.goto("data:text/html,<!doctype html><html lang=ko><body></body></html>");
      await page.evaluate(mockOrca, { saved, remembered, backups });
      await page.evaluate(async (source) => {
        const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        try {
          await import(url);
        } finally {
          URL.revokeObjectURL(url);
        }
      }, bundle.outputFiles[0].text);
    };
    const opened = () => page.evaluate(() => [...new Set(testGrid.reads)]);
    const actions = () => page.evaluate(() => testGrid.actions);

    await mount();
    await start.waitFor();
    assert.deepEqual(await opened(), []);
    assert.deepEqual(await actions(), []);
    assert.equal(await at(".stream-remember input").isChecked(), false);
    await at(".stream-later").click();
    await start.waitFor({ state: "hidden" });
    assert.deepEqual(await actions(), []);
    await mount(await page.evaluate(() => testGrid.storage));
    assert.equal(await start.isVisible(), false);
    assert.deepEqual(await opened(), []);
    console.log("PASS optional live setup, no automatic pairing or chat reads, skip remembered");

    await olderHistory(page);
    await mount();
    await page.keyboard.press("Escape");
    await at('[data-slot="0"] .pick').click();
    await at(".picker .result").filter({ hasText: "Second" }).click();
    await input.waitFor();
    assert.deepEqual(await opened(), ["example-chat-1"]);
    await page.evaluate(() => {
      testGrid.liveId = "example-chat-1";
      testGrid.liveText = "첫 문장";
      testGrid.changed({ ids: [testGrid.liveId] });
    });
    await page.getByText("첫 문장", { exact: true }).first().waitFor();
    await page.evaluate(() => {
      const id = testGrid.liveId;
      testGrid.before = testGrid.reads.length;
      testGrid.delta = {
        id,
        itemId: "reply",
        from: "base",
        to: "next",
        offset: 4,
        role: "assistant",
        text: " 추가",
      };
      testGrid.changed({ ids: [id], appends: [testGrid.delta] });
    });
    await page.getByText("첫 문장 추가", { exact: true }).first().waitFor();
    assert.equal(await page.evaluate(() => testGrid.before === testGrid.reads.length), true);
    await page.evaluate(() => {
      testGrid.liveText = "누락 복구";
      testGrid.changed({
        ids: [testGrid.liveId],
        appends: [{ ...testGrid.delta, from: "missing", offset: 7 }],
      });
    });
    await page.getByText("누락 복구", { exact: true }).first().waitFor();
    console.log("PASS direct reply append without reread and recovery on a skipped revision");
    await mixedTimeline(page);
    await workerCounts(page);
    await imageRecovery(page);
    await changedFileOrigins(page);
    await mount();
    await at(".stream-later").click();
    await at(".recent:visible").first().click();
    await at(".compose textarea:visible:enabled").nth(2).waitFor();
    assert.deepEqual((await opened()).sort(), [
      "example-chat-0",
      "example-chat-1",
      "example-chat-2",
    ]);
    const saved = await page.evaluate(() => testGrid.storage["grid.layout.v2.default"]);
    assert.deepEqual(JSON.parse(saved).slots, [
      "example-chat-0",
      "example-chat-2",
      "example-chat-1",
    ]);
    console.log("PASS manual selection and recent chats across projects");

    const second = at('[data-slot="1"]');
    const refs = second.locator(".md-file");
    assert.equal(await refs.count(), 4);
    assert.equal(await second.locator("button.file-row").count(), 1);
    assert.equal(await second.locator(".md-block .md-file").count(), 0);
    await refs.first().evaluate((button) => button.click());
    assert.deepEqual(await page.evaluate(() => [testGrid.files, testGrid.previews]), [[], []]);
    await page.evaluate(() => {
      testGrid.holdInfo = true;
    });
    await refs.first().click();
    await page.waitForFunction(() => !!testGrid.resumeInfo);
    await page.evaluate(() => {
      testGrid.update = "업데이트됨 ";
      testGrid.changed({ ids: ["example-chat-2"] });
    });
    await second.getByText("업데이트됨", { exact: false }).first().waitFor();
    await page.evaluate(() => testGrid.resumeInfo());
    const pop = at("[data-link-action-popover]");
    await pop.waitFor();
    assert.equal(
      await pop.locator("[data-terminal-link-destination]").textContent(),
      "/project/README.md",
    );
    assert.deepEqual(await page.evaluate(() => testGrid.files), []);
    assert.deepEqual(
      await pop.locator(".file-action").evaluateAll((nodes) => nodes.map((n) => n.ariaLabel)),
      ["파일 열기", "기본 앱으로 열기", "Finder에서 보기"],
    );
    await page.keyboard.press("Escape");
    await pop.waitFor({ state: "hidden" });
    await input.fill("보관할 초안");
    const stage = at(".stage");
    const originalWidth = (await stage.boundingBox()).width;
    const pane = at(".file-pane");
    await page.evaluate(() => {
      testGrid.readFailure = "example-chat-2";
      testGrid.changed({ ids: ["example-chat-2"] });
    });
    const stale = second.locator(".note.error");
    await stale.waitFor();
    await refs.first().click({ modifiers: ["Meta"] });
    await pane.locator(".side-markdown h1").waitFor();
    await page.evaluate(() => {
      testGrid.readFailure = undefined;
      testGrid.update = undefined;
      testGrid.changed({ ids: ["example-chat-2"] });
    });
    await stale.waitFor({ state: "hidden" });
    console.log(
      "PASS file menu after streaming redraw and throttling, open during failed history refresh",
    );
    assert.equal(await pane.locator("h1").textContent(), "Demo");
    const left = await stage.boundingBox(),
      right = await pane.boundingBox();
    assert.ok(left.width > 0 && left.width < originalWidth && left.x + left.width <= right.x + 1);
    assert.equal(await at(".grid .pane:visible").count(), 3);
    assert.equal(await input.inputValue(), "보관할 초안");
    const grip = pane.locator(".file-divider");
    await grip.press("ArrowLeft");
    assert.ok((await pane.boundingBox()).width > right.width);
    await grip.dblclick();
    await pane.getByRole("button", { name: "소스 보기" }).click();
    assert.ok((await pane.locator(".side-source code").textContent()).startsWith("# Demo"));
    await pane.getByRole("button", { name: "미리보기" }).click();
    await refs.nth(1).press("Enter");
    await pop.waitFor();
    await page.keyboard.press("Enter");
    await pane.locator('.side-selected[data-line="3"][data-column="2"]').waitFor();
    await second.locator("button.file-row").click();
    await pane.locator(".file-tab.active").filter({ hasText: "new.md" }).waitFor();
    assert.deepEqual(
      await page.evaluate(() => testGrid.files),
      ["file:///project/README.md", "./문서%20(예시).md#L3C2", "docs/new.md"].map((href) => ({
        id: "example-chat-2",
        scope: "example-chat-2",
        destination: "side",
        href,
      })),
    );
    await refs.first().click({ modifiers: ["Shift", "Meta"] });
    await refs.first().click();
    await pop.locator('[data-destination="finder"]').click();
    assert.deepEqual(
      await page.evaluate(() => testGrid.files.slice(-2).map((x) => x.destination)),
      ["system", "finder"],
    );
    await second.locator("button.attachment-card").click();
    await pop.locator('[data-destination="editor"]').click();
    assert.equal(
      await pane.locator(".side-source code").textContent(),
      "<img src=x onerror=alert(1)>",
    );
    assert.equal(await pane.locator("img").count(), 0);
    await page.keyboard.press("Escape");
    await pane.locator(".file-tab.active").filter({ hasText: "new.md" }).waitFor();
    await pane.locator(".file-select").first().click();
    await pane.locator(".side-markdown .md-file").click();
    assert.equal((await page.evaluate(() => testGrid.files.at(-1))).href, "src/example.ts:3");
    await page.evaluate(() => {
      testGrid.slow = "file:///project/README.md";
    });
    await refs.first().click({ modifiers: ["Meta"] });
    await page.waitForFunction(() => !!testGrid.resumeFile);
    await input.focus();
    await page.evaluate(() => {
      testGrid.resumeFile();
      testGrid.resumeFile = undefined;
    });
    await pane.locator(".file-tab.active").filter({ hasText: "README.md" }).waitFor();
    assert.ok(await input.evaluate((node) => node === document.activeElement));
    await refs.first().click({ modifiers: ["Meta"] });
    await page.waitForFunction(() => !!testGrid.resumeFile);
    await pane.getByRole("button", { name: "파일 창 닫기" }).click();
    await page.evaluate(() => testGrid.resumeFile());
    await pane.waitFor({ state: "hidden" });
    assert.equal((await stage.boundingBox()).width, originalWidth);
    assert.equal(await input.inputValue(), "보관할 초안");
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    assert.equal(
      await page.evaluate(() => testGrid.files.some((x) => x.destination === "editor")),
      false,
    );
    assert.equal(await page.evaluate(() => testGrid.storage["grid.layout.v2.default"]), saved);
    console.log(
      "PASS docked file tabs, line jump, splitter resize, source toggle, close during load, chat drafts and layout",
    );
    assert.deepEqual(await page.evaluate(() => testGrid.previews), ["fixture"]);
    console.log(
      "PASS trusted file activation, keyboard, scoped pane, folded changes and inert text preview",
    );

    await input.fill("한글 초안");
    await input.dispatchEvent("compositionstart");
    await input.press("Enter");
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    await input.dispatchEvent("compositionend");
    await input.fill("한글 초안");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => testGrid.finish !== undefined);
    await page.keyboard.press("Enter");
    assert.deepEqual(await page.evaluate(() => testGrid.sends), [
      { method: "grid.sendFiles", id: "example-chat-0", text: "한글 초안" },
    ]);
    await page.evaluate(() => testGrid.finish());
    await page.waitForFunction(
      () => !document.querySelector('[data-slot="0"] .compose textarea').value,
    );
    console.log("PASS composition and single scoped send");

    await mount({ "grid.layout.v2.default": saved });
    assert.equal(await start.isVisible(), false);
    await input.waitFor();
    await interactiveQuestions(page);
    await editableFiles(page);
    await page.evaluate(() => {
      testGrid.working = true;
      testGrid.changed({ ids: ["example-chat-0"] });
    });
    await at('[data-slot="0"] .stop').waitFor();
    await input.fill("작업 중 초안");
    await input.press("Escape");
    await page.waitForFunction(() => testGrid.stops.length === 1);
    assert.equal(await input.inputValue(), "작업 중 초안");
    await input.press("Meta+Enter");
    await page.waitForFunction(() => !!testGrid.finish);
    assert.deepEqual(await page.evaluate(() => testGrid.sends), [
      { id: "example-chat-0", text: "작업 중 초안", method: "grid.sendFiles", steer: true },
    ]);
    assert.ok(await at('[data-slot="0"] .close').isDisabled());
    assert.ok(await at('[data-slot="1"] .choose').isEnabled());
    assert.ok(await at('[data-slot="1"] .close').isEnabled());
    await page.evaluate(() => testGrid.finish());
    await page.waitForFunction(
      () => !document.querySelector('[data-slot="0"] .compose textarea').value,
    );
    await input.fill("보존할 본문");
    await page.keyboard.insertText("가".repeat(39999) + "끝");
    await at('[data-slot="0"] .attachment-item').waitFor();
    assert.equal(await input.inputValue(), "보존할 본문");
    assert.equal(await page.evaluate(() => testGrid.sends.length), 1);
    console.log(
      "PASS Escape preserves draft, Cmd+Enter steers, other panes free, long text staged",
    );
    await page.waitForFunction(() =>
      Object.values(testGrid.backups).some((v) => v.kind === "chat" && v.content?.length > 120000),
    );
    const backups = await page.evaluate(() => testGrid.backups);
    const large = Object.values(backups).find(
      (v) => v.kind === "chat" && v.content.length > 120000,
    );
    assert.deepEqual(JSON.parse(Buffer.from(large.content, "base64").toString("utf8")).pasted, [
      "가".repeat(39999) + "끝",
    ]);
    await mount({ "grid.layout.v2.default": saved }, false, backups);
    await at('[data-slot="0"] .attachment-item').waitFor();
    assert.equal(await input.inputValue(), "보존할 본문");
    assert.equal(await at('[data-slot="1"] .compose textarea').inputValue(), "초안 유지");
    assert.equal(await at('[data-slot="2"] .compose textarea').inputValue(), "");
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    console.log("PASS chat drafts and 40,000 Korean characters restored to the correct panes");
    await mount({}, true);
    assert.equal(await start.isVisible(), false);
    await at(".layout-trigger").first().click();
    await at(".stream-connection").click();
    await at(".stream-remove").waitFor();
    assert.equal(await at(".stream-auto").isVisible(), false);
    await at(".stream-remove").click();
    await at(".stream-auto").waitFor();
    assert.deepEqual(await actions(), ["status", "disconnect"]);
    assert.deepEqual(errors, []);
    console.log("PASS saved layout, remembered connection and recovery without re-pairing");
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
