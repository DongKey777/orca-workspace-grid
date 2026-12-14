"use strict";

const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { chromium } = require("playwright");
const { build } = require("esbuild");

function mockOrca({ saved = {}, backups = {}, histories = {}, disk = {}, hasSaveAs = true }) {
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
  const keys = Object.fromEntries(
    sessions.map(({ id }, i) => [
      id,
      { workspace: "abc"[i].repeat(64), scope: "def"[i].repeat(64) },
    ]),
  );
  const test = (window.testGrid = {
    storage,
    histories,
    disk,
    refresh: () => document.dispatchEvent(new Event("visibilitychange")),
    reads: [],
    reveals: [],
    sessionActions: [],
    unexpected: [],
    sends: [],
    waits: [],
    copies: [],
    files: [],
    previews: [],
    backups,
  });
  const disposable = () => ({ dispose() {} });
  const doc = { value: "", readOnly: false, onReplace: disposable, dispose() {} };
  window.orca = {
    document: { session: async () => doc },
    host: { has: () => false },
    files: {
      async saveAs(input) {
        test.copies.push(input);
        if (test.holdCopy) {
          test.holdCopy = false;
          await new Promise((resolve) => {
            test.resumeCopy = resolve;
          });
        }
        return { status: test.copyStatus ?? "saved" };
      },
    },
    storage: {
      get: async (key) => storage[key] ?? null,
      set: async (key, value) => {
        storage[key] = value;
      },
      onDidChange: disposable,
    },
    plugin: {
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
            if (a.action === "splice") {
              const bytes = atob(prev.content);
              test.backups[key] = {
                ...prev,
                revision,
                content: btoa(bytes.slice(0, a.start) + atob(a.content) + bytes.slice(a.end)),
                metadata: a.metadata,
              };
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
          case "grid.list":
            return { sessions: structuredClone(sessions) };
          case "grid.sessionAction": {
            test.sessionActions.push(a);
            const session = sessions.find((s) => s.id === a.id);
            if (a.action === "info")
              return { token: a.id + "-token", key: keys[a.id].workspace, agent: session.agent };
            if (a.action !== "rename" || a.token !== a.id + "-token")
              throw Error("Unexpected session action");
            session.title = a.name;
            return { renamed: true };
          }
          case "grid.reveal":
            test.reveals.push(a);
            if (test.revealFailure || a.key !== keys[a.id].workspace) throw { code: "conflict" };
            return { opened: true };
          case "grid.read": {
            test.reads.push(a);
            if (test.readFailure === a.id) throw { code: "conflict" };
            const { prefix = "", version = "1", ...history } = test.histories[a.id] ?? {};
            if (a.ifVersion === version) return { id: a.id, version, unchanged: true };
            return {
              id: a.id,
              version,
              state: "done",
              scope: keys[a.id].scope,
              draftKey: a.id + "-draft",
              queue: { key: keys[a.id].workspace, cards: [] },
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
                    prefix +
                    "**[README 초안](file:///project/README.md)** · [한글 경로](./문서%20(예시).md#L3C2)\n\n\x60src/index.ts:5\x60, docs/guide.md. [제외](javascript:bad)\n\n\x60\x60\x60txt\nexample.md\n\x60\x60\x60",
                },
              ],
              truncated: false,
              ...structuredClone(history),
            };
          }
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
            if (a.destination === "side" && test.disk[a.href]) {
              const file = test.disk[a.href];
              return { kind: "text", path: "/project/" + file.relative, ...file };
            }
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
          case "grid.send":
            test.sends.push(a);
            await new Promise((resolve) => {
              test.finish = () => {
                delete test.finish;
                resolve();
              };
            });
            return {
              id: a.id,
              requestId: "receipt-" + test.sends.length,
              accepted: true,
              delivery: "admitted_submitted",
            };
          case "grid.wait":
            test.waits.push(a);
            return { id: a.id, done: true, outcome: "success" };
          default:
            test.unexpected.push(method);
            throw Error("Unexpected mock call " + method);
        }
      },
    },
  };
  if (!hasSaveAs) delete window.orca.files;
}

async function olderHistory(page) {
  await page.evaluate(() => {
    const grid = window.testGrid;
    const request = orca.plugin.request;
    const message = (text) => ({ itemId: text, kind: "message", role: "assistant", text });
    grid.histories["example-chat-0"] = {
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
      const page = { id, scope: "d".repeat(64), entries: [] };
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
  const previous = await anchor.boundingBox();
  await page.evaluate(() => {
    const history = testGrid.histories["example-chat-0"];
    history.version = "new-tail";
    history.entries.push({
      itemId: "next",
      kind: "message",
      role: "assistant",
      text: "Follow-up message",
    });
    testGrid.refresh();
  });
  await stream.getByText("Follow-up message", { exact: true }).waitFor();
  await frames();
  assert.ok(Math.abs((await anchor.boundingBox()).y - previous.y) < 2);
  await pane.locator(".latest").click();
  await page.waitForFunction(() => {
    const s = document.querySelector('[data-slot="0"] .transcript');
    return s.scrollHeight - s.clientHeight - s.scrollTop < 2;
  });
  console.log("PASS upward wheel on short history, empty page, retry at top, anchor and latest");
}

async function sessionMenu(page) {
  const rail = page.locator(".session-rail");
  const menu = page.locator(".session-menu");
  await page.locator(".grid-toggle").click();
  await rail.getByRole("textbox").fill("Third");
  const openMenu = async () => {
    await rail.locator(".rail-row").hover();
    await rail.locator(".rail-more").click();
  };
  await openMenu();
  assert.deepEqual(await menu.getByRole("button").allTextContents(), [
    "원본 작업 공간 열기",
    "채팅 이름 변경",
    "Grid에 고정",
  ]);
  await menu.getByText("Grid에 고정").click();
  await rail.locator(".rail-pin").waitFor();
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(testGrid.storage["grid.sessions.pinned.v1"])),
    ["example-chat-2"],
  );
  await openMenu();
  await menu.getByText("원본 작업 공간 열기").click();
  assert.deepEqual(await page.evaluate(() => testGrid.reveals), [
    { id: "example-chat-2", key: "c".repeat(64) },
  ]);
  await openMenu();
  await menu.getByText("채팅 이름 변경").click();
  const name = menu.getByRole("textbox");
  await name.fill("   ");
  assert.ok(await menu.getByRole("button", { name: "변경", exact: true }).isDisabled());
  await name.fill("  Third 검토  ");
  await name.press("Enter");
  await rail.locator(".rail-session").filter({ hasText: "Third 검토" }).waitFor();
  assert.deepEqual(await page.evaluate(() => testGrid.sessionActions), [
    { action: "info", id: "example-chat-2" },
    { action: "info", id: "example-chat-2" },
    { action: "rename", id: "example-chat-2", token: "example-chat-2-token", name: "Third 검토" },
  ]);
  await rail.getByRole("button", { name: "세션 목록 접기" }).click();
  console.log(
    "PASS session filter, pin, workspace handoff and confirmed rename without opening chat",
  );
}

async function findTranscript(page) {
  const id = "example-chat-1";
  await page.evaluate((id) => {
    const request = orca.plugin.request;
    testGrid.searches = [];
    orca.plugin.request = async (method, input) => {
      if (method !== "grid.find") return request(method, input);
      testGrid.searches.push(input);
      if (input.index === undefined) return { count: 1 };
      return {
        count: 1,
        window: {
          entries: [{ itemId: "archive", role: "assistant", text: "예전 검색어" }],
          itemId: "archive",
          occurrence: 0,
        },
      };
    };
    testGrid.histories[id] = {
      version: "search",
      older: "earlier",
      entries: [
        { itemId: "recent", sequence: 24, kind: "message", role: "assistant", text: "최근 검색어" },
      ],
    };
    testGrid.refresh();
  }, id);
  const pane = page.locator('[data-slot="0"]');
  await pane.getByText("최근 검색어", { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => testGrid.reads.some((a) => a.ifVersion === "1")));
  await pane.locator(".compose textarea").press("Control+f");
  const field = pane.getByRole("textbox", { name: "대화 찾기" });
  await field.fill("검색어");
  const count = pane.locator(".find-count");
  await count.filter({ hasText: "2 / 2" }).waitFor();
  await field.press("Shift+Enter");
  const archive = pane.locator(".find-archive");
  await archive.getByText("예전 검색어", { exact: true }).waitFor();
  assert.equal(await count.textContent(), "1 / 2");
  const search = { id, scope: "e".repeat(64), query: "검색어", before: 24 };
  assert.deepEqual(await page.evaluate(() => testGrid.searches), [search, { ...search, index: 0 }]);
  await field.press("Enter");
  await archive.waitFor({ state: "hidden" });
  assert.equal(await count.textContent(), "2 / 2");
  await field.press("Escape");
  await field.waitFor({ state: "hidden" });
  assert.ok(await pane.getByText("최근 검색어", { exact: true }).isVisible());
  console.log("PASS versioned refresh and session-scoped search across recent and older history");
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
    testGrid.histories["example-chat-1"] = {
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
    testGrid.refresh();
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
      testGrid.histories["example-chat-1"] = {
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
      testGrid.refresh();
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
      testGrid.histories["example-chat-1"] = {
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
      testGrid.refresh();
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
  console.log("PASS ten agents, active dock subset, mixed outcomes and final totals");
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
    testGrid.histories["example-chat-1"] = {
      version: "mixed",
      state: "working",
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
    testGrid.refresh();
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
    const timeline = testGrid.histories["example-chat-1"];
    timeline.version = "done";
    timeline.state = "done";
    timeline.workers = [];
    delete timeline.activeTurn;
    for (const entry of timeline.entries) {
      if (entry.kind === "tool") entry.state = "completed";
      if (entry.roster) entry.roster[0].state = "completed";
    }
    testGrid.refresh();
  });
  await pill.waitFor({ state: "hidden" });
  assert.equal(await pane.locator(".tool-title").innerText(), "명령 6개 실행함");
  console.log("PASS six interleaved commands, one agent disclosure and active worker count");
}

async function readOnlyCards(page) {
  const id = "example-chat-2";
  const target = { id, key: "c".repeat(64) };
  const panel = page.locator('[data-slot="1"]');
  const card = panel.locator(".ask-card[data-native-chat-question-card]");
  const queue = panel.locator(".queue[data-native-chat-queue]");
  const compose = panel.locator(".compose textarea");
  const workspace = panel.locator(".meta .context-workspace");
  const handoff = (section) => section.getByRole("button", { name: "원본 작업 공간 열기" });
  const reveals = () => page.evaluate(() => testGrid.reveals);
  const show = (history) =>
    page.evaluate(
      ({ id, history }) => {
        testGrid.histories[id] = history;
        testGrid.refresh();
      },
      { id, history },
    );
  const share = {
    title: "공유 범위",
    options: [{ label: "전체" }, { label: "팀만" }],
    multi: false,
    allowText: true,
  };
  const question = {
    key: "ask",
    kind: "async",
    questions: [
      share,
      {
        ...share,
        title: "문서 형식",
        options: [{ label: "Markdown (Recommended)", description: "본문 포함" }, { label: "PDF" }],
      },
    ],
  };
  await compose.fill("초안 유지");
  assert.equal(await workspace.getAttribute("aria-label"), "원본 작업 공간 열기");
  assert.match(await workspace.textContent(), /Library|main/);
  await workspace.click();
  assert.deepEqual(await reveals(), [target]);
  await show({ version: "async", question });
  await card.getByText("공유 범위", { exact: true }).waitFor();
  await card.getByText("문서 형식", { exact: true }).waitFor();
  assert.equal(await page.locator(".ask-card:visible").count(), 1);
  assert.equal(await card.locator(".ask-choice").count(), 4);
  assert.equal(await card.locator(".ask-recommended").innerText(), "추천");
  assert.equal(await card.locator(".ask-description").innerText(), "본문 포함");
  assert.equal(await card.locator("input, textarea, [contenteditable=true]").count(), 0);
  assert.equal(await card.getByRole("button").count(), 1);
  assert.ok(await compose.isVisible());
  await card.locator(".ask-choice").first().click();
  await handoff(card).evaluate((button) => button.click());
  assert.deepEqual(await reveals(), [target]);
  await handoff(card).click();
  assert.deepEqual(await reveals(), [target, target]);
  assert.equal(await compose.inputValue(), "초안 유지");
  await show({
    version: "blocking",
    question: {
      key: "block",
      kind: "blocking",
      questions: [{ ...share, title: "여러 항목 선택", multi: true, allowText: false }],
    },
  });
  await card.getByText("여러 항목 선택", { exact: true }).waitFor();
  assert.ok(await compose.isHidden());
  assert.ok(await handoff(card).isEnabled());
  await page.evaluate(() => {
    testGrid.revealFailure = true;
  });
  await handoff(card).click();
  await card.getByText("원본 작업 공간을 열지 못했어요.").waitFor();
  assert.deepEqual(await reveals(), [target, target, target]);
  await page.evaluate(() => {
    testGrid.revealFailure = false;
  });
  await show({ version: "ownerless", question, queue: undefined });
  await card.getByText("공유 범위", { exact: true }).waitFor();
  assert.ok(await handoff(card).isDisabled());
  assert.ok(await workspace.isDisabled());
  assert.equal(await compose.inputValue(), "초안 유지");
  console.log(
    "PASS read-only questions, recommendation, blocking state and scoped workspace handoff",
  );

  const queued = {
    key: target.key,
    cards: [
      {
        id: "first",
        text: "> Replying to my earlier message:\n> 인용 원문\n\n첫 번째",
        files: ["report.txt"],
        images: 1,
      },
      { id: "second", text: "두 번째" },
    ],
  };
  await show({ version: "queue", queue: queued });
  await card.waitFor({ state: "hidden" });
  await queue.waitFor();
  const rows = queue.locator(".queue-row[data-queued-message-id]");
  assert.deepEqual(await rows.locator(".queue-text").allTextContents(), ["첫 번째", "두 번째"]);
  assert.match(await rows.first().locator(".reply-chip").textContent(), /인용 원문/);
  assert.match(await rows.first().innerText(), /report\.txt.*이미지 1개/);
  assert.equal(await rows.locator("button, input, textarea, [contenteditable=true]").count(), 0);
  await queue.locator(".queue-fold").click();
  assert.ok(await rows.first().isHidden());
  await queue.locator(".queue-fold").click();
  assert.ok(await rows.first().isVisible());
  await handoff(queue).click();
  assert.deepEqual(await reveals(), [target, target, target, target]);
  await show({ version: "pause", queue: { key: target.key, cards: [], pause: "paused" } });
  await queue.getByText("대기열 일시 중지됨", { exact: true }).waitFor();
  assert.equal(await rows.count(), 0);
  assert.ok(await handoff(queue).isEnabled());
  assert.equal(await queue.getByRole("button").count(), 2);
  await show({ version: "stale-check", queue: queued, question });
  await card.waitFor();
  await page.evaluate((id) => {
    testGrid.readFailure = id;
    testGrid.refresh();
  }, id);
  const stale = panel.locator(".note.error");
  await stale.waitFor();
  assert.ok(await handoff(queue).isDisabled());
  assert.ok(await handoff(card).isDisabled());
  assert.ok(await workspace.isDisabled());
  assert.ok(await panel.locator(".send").isDisabled());
  await page.evaluate(() => {
    delete testGrid.readFailure;
  });
  await show({ version: "cleared" });
  await stale.waitFor({ state: "hidden" });
  await queue.waitFor({ state: "hidden" });
  await card.waitFor({ state: "hidden" });
  assert.equal(await compose.inputValue(), "초안 유지");
  assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
  console.log(
    "PASS read-only queue, quotes, attachments, stale handoff lock and draft preservation",
  );
}

function sourceFiles() {
  return {
    "file:///project/README.md": {
      relative: "README.md",
      text: "# Demo\n\nOriginal\n",
      contentHash: "a".repeat(64),
    },
    "src/index.ts:5": {
      relative: "src/index.ts",
      text: "const n = 1;\n",
      contentHash: "b".repeat(64),
    },
  };
}

async function editableFiles(page) {
  // Use the actual Monaco and Tiptap bundles. Only the file bridge is simulated.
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
  const copyRequest = (suggestedName, data) => ({
    suggestedName,
    data,
    mimeType: "text/plain;charset=utf-8",
  });
  const copies = () => page.evaluate(() => testGrid.copies);
  const copy = pane.locator(".file-save");
  const markdown = copyRequest("README.md", original.replace("Demo", "검토 Demo"));
  assert.deepEqual(await copies(), []);
  await page.evaluate(() => {
    testGrid.copyStatus = "cancelled";
  });
  await page.keyboard.press("Meta+s");
  await page.waitForFunction(() => testGrid.copies.length === 1);
  await copy.waitFor();
  assert.ok(await dirty.isVisible());
  assert.equal(await rich.locator("h1").textContent(), "검토 Demo");
  assert.deepEqual(await copies(), [markdown]);
  await page.evaluate(() => {
    delete testGrid.copyStatus;
  });
  await page.keyboard.press("Meta+Shift+s");
  await saved.waitFor();
  assert.deepEqual(await copies(), [markdown, markdown]);
  assert.equal(await disk(readme), original);
  await pane.locator(".pane-external").click();
  await page.locator('.file-confirm [data-action="cancel"]').click();
  assert.deepEqual(await page.evaluate(() => testGrid.files), []);
  await pane.locator(".pane-external").click();
  await page.locator('.file-confirm [data-action="ok"]').click();
  await page.waitForFunction(() => testGrid.files.length === 1);
  assert.deepEqual(await page.evaluate(() => testGrid.files), [
    { id: "example-chat-2", scope: "f".repeat(64), href: readme, destination: "editor" },
  ]);
  assert.equal(await rich.locator("h1").textContent(), "검토 Demo");
  console.log(
    "PASS Markdown undo, draft recovery, cancelled and saved copies, original editor handoff",
  );

  const originalCode = await disk(code);
  await open(code);
  await source.waitFor();
  await page.keyboard.insertText("/*하나*/");
  await dirty.waitFor();
  await page.keyboard.press(undo);
  await saved.waitFor();
  await page.keyboard.insertText("/*하나*/");
  await dirty.waitFor();
  await page.evaluate(() => {
    testGrid.holdCopy = true;
  });
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => !!testGrid.resumeCopy);
  await page.keyboard.insertText("/*둘*/");
  await page.keyboard.press("Meta+s");
  assert.ok(await copy.isDisabled());
  await page.evaluate(() => testGrid.resumeCopy());
  await pane.locator(".file-save:enabled").waitFor();
  assert.ok(await dirty.isVisible());
  assert.equal((await copies()).length, 3);
  assert.deepEqual((await copies()).at(-1), copyRequest("index.ts", "/*하나*/" + originalCode));
  await copy.click();
  await saved.waitFor();
  assert.deepEqual(
    (await copies()).at(-1),
    copyRequest("index.ts", "/*하나*//*둘*/" + originalCode),
  );
  assert.equal(await disk(code), originalCode);
  console.log("PASS Monaco undo, one save dialog at a time and edits during pending Save a Copy");

  await open(code);
  await page.keyboard.insertText("/*셋*/");
  await dirty.waitFor();
  await page.evaluate((key) => {
    testGrid.disk[key].text = "const external = 2;\n";
    testGrid.disk[key].contentHash = "c".repeat(64);
  }, code);
  await open(code);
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
  assert.equal((await copies()).length, 4);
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
    const input = at('[data-slot="0"] .compose textarea');
    const checkRequests = async () => {
      assert.deepEqual(await page.evaluate(() => window.testGrid?.unexpected ?? []), []);
      assert.deepEqual(errors, []);
    };
    const mount = async (fixture = {}) => {
      await checkRequests();
      await page.goto("data:text/html,<!doctype html><html lang=ko><body></body></html>");
      await page.evaluate(mockOrca, fixture);
      await page.evaluate(async (source) => {
        const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        try {
          await import(url);
        } finally {
          URL.revokeObjectURL(url);
        }
      }, bundle.outputFiles[0].text);
    };
    const opened = () => page.evaluate(() => [...new Set(testGrid.reads.map((a) => a.id))]);

    await mount();
    await at(".recent:visible").first().waitFor();
    assert.equal(await at("dialog[open]").count(), 0);
    assert.deepEqual(await opened(), []);
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    await sessionMenu(page);
    assert.deepEqual(await opened(), []);
    await olderHistory(page);
    await mount();
    await at('[data-slot="0"] .pick').click();
    await at(".picker .result").filter({ hasText: "Second" }).click();
    await at('[data-slot="0"] .compose textarea:enabled').waitFor();
    assert.deepEqual(await opened(), ["example-chat-1"]);
    await findTranscript(page);
    await mixedTimeline(page);
    await workerCounts(page);
    await imageRecovery(page);
    await changedFileOrigins(page);
    await mount();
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
      testGrid.histories["example-chat-2"] = { version: "working", state: "working" };
      testGrid.refresh();
    });
    await second.locator(".state").filter({ hasText: "작업 중" }).waitFor();
    await refs.first().click();
    await page.waitForFunction(() => !!testGrid.resumeInfo);
    await page.evaluate(() => {
      testGrid.histories["example-chat-2"] = { version: "redraw", prefix: "업데이트됨 " };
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
      testGrid.refresh();
    });
    const stale = second.locator(".note.error");
    await stale.waitFor();
    await refs.first().click({ modifiers: ["Meta"] });
    await pane.locator(".side-markdown h1").waitFor();
    await page.evaluate(() => {
      testGrid.readFailure = undefined;
      delete testGrid.histories["example-chat-2"];
      testGrid.refresh();
    });
    await stale.waitFor({ state: "hidden" });
    console.log(
      "PASS file menu after history redraw and throttling, open during failed history refresh",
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
        scope: "f".repeat(64),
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

    const first = at('[data-slot="0"]');
    const send = first.locator(".send");
    const target = { id: "example-chat-0", scope: "d".repeat(64) };
    async function confirmSend(number, expected, pane = first) {
      await page.waitForFunction(() => !!testGrid.finish);
      await page.keyboard.press("Enter");
      const sends = await page.evaluate(() => testGrid.sends);
      assert.equal(sends.length, number);
      const { nonce, ...payload } = sends.at(-1);
      assert.ok(nonce);
      assert.equal(new Set(sends.map((a) => a.nonce)).size, number);
      assert.deepEqual(payload, expected);
      assert.ok(await pane.locator(".close").isDisabled());
      assert.ok(await second.locator(".choose").isEnabled());
      assert.ok(await second.locator(".close").isEnabled());
      await page.evaluate(() => testGrid.finish());
      await pane.locator(".compose textarea:enabled").waitFor();
      assert.equal(await pane.locator(".compose textarea").inputValue(), "");
      assert.deepEqual(await page.evaluate(() => testGrid.waits.at(-1)), {
        id: expected.id,
        requestId: "receipt-" + number,
      });
    }

    await input.fill("/clear");
    assert.ok(await send.isDisabled());
    await input.press("Enter");
    assert.equal(await input.inputValue(), "/clear");
    await input.fill("한글 초안");
    await input.dispatchEvent("compositionstart");
    await input.press("Enter");
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    await input.dispatchEvent("compositionend");
    await input.fill("한글 초안");
    await send.evaluate((node) => node.click());
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    await input.press("Enter");
    await confirmSend(1, { ...target, text: "한글 초안" });
    await input.press("ArrowUp");
    assert.equal(await input.inputValue(), "문서 확인");
    await input.press("ArrowDown");
    assert.equal(await input.inputValue(), "");
    const prompt = first.locator(".prompt").first();
    await prompt.hover();
    await prompt.getByRole("button", { name: "답장", exact: true }).click();
    await input.fill("인용 답장");
    await send.click();
    await confirmSend(2, {
      ...target,
      text: "> Replying to my earlier message:\n> 문서 확인\n\n인용 답장",
    });
    console.log(
      "PASS IME, command and synthetic send refusal, recall, text, quoted reply and receipts",
    );

    const layout = { "grid.layout.v2.default": saved };
    await mount({ saved: layout, disk: sourceFiles() });
    await at(".compose textarea:visible:enabled").nth(2).waitFor();
    await readOnlyCards(page);
    await editableFiles(page);
    await page.evaluate(() => {
      testGrid.histories["example-chat-0"] = {
        version: "working",
        state: "working",
        queue: { key: "a".repeat(64), cards: [{ id: "queued", text: "대기 중인 요청" }] },
      };
      testGrid.refresh();
    });
    await first.locator(".state").filter({ hasText: "작업 중" }).waitFor();
    await input.press("Control+Enter");
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    await input.fill("작업 중 초안");
    await input.press("Escape");
    assert.equal(await input.inputValue(), "작업 중 초안");
    await input.press("Meta+Enter");
    await confirmSend(1, { ...target, text: "작업 중 초안", steer: true });
    console.log(
      "PASS empty steer ignored, Escape preserves draft, active send locks only its own pane",
    );

    await input.fill("보존할 본문");
    await page.evaluate(() => {
      testGrid.histories["example-chat-0"] = {
        version: "unscoped",
        scope: undefined,
        draftKey: undefined,
        queue: undefined,
      };
      testGrid.refresh();
    });
    await first.locator(".meta .context-workspace").waitFor({ state: "hidden" });
    assert.equal(await input.inputValue(), "보존할 본문");
    assert.ok(await send.isDisabled());
    await input.press("Enter");
    assert.equal(await page.evaluate(() => testGrid.sends.length), 1);
    await page.evaluate(() => {
      delete testGrid.histories["example-chat-0"];
      testGrid.refresh();
    });
    await first.locator(".send:enabled").waitFor();
    const long = "가".repeat(39999) + "끝";
    const draft = "보존할 본문" + long;
    await input.press("End");
    await page.keyboard.insertText(long);
    assert.equal(await input.inputValue(), draft);
    assert.ok(await send.isDisabled());
    await first.locator(".note").filter({ hasText: "16,000" }).waitFor();
    await input.press("Enter");
    assert.equal(await page.evaluate(() => testGrid.sends.length), 1);
    await page.waitForFunction(() =>
      Object.values(testGrid.backups).some((v) => v.kind === "chat" && v.content?.length > 120000),
    );
    const backups = await page.evaluate(() => testGrid.backups);
    const large = Object.values(backups).find(
      (v) => v.kind === "chat" && v.content?.length > 120000,
    );
    assert.equal(JSON.parse(Buffer.from(large.content, "base64").toString("utf8")).text, draft);
    assert.equal(await page.evaluate(() => testGrid.storage["grid.layout.v2.default"]), saved);
    await mount({ saved: layout, backups });
    await at(".compose textarea:visible:enabled").nth(2).waitFor();
    assert.equal(await input.inputValue(), draft);
    assert.ok(await send.isDisabled());
    assert.equal(await second.locator(".compose textarea").inputValue(), "초안 유지");
    assert.equal(await at('[data-slot="2"] .compose textarea').inputValue(), "");
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    console.log(
      "PASS scoped drafts, unavailable ownership, 40,000-character recovery and saved layout",
    );

    large.content = Buffer.from(
      JSON.stringify({ text: "이전 초안", pasted: ["붙여넣은 내용"] }),
    ).toString("base64");
    await mount({
      saved: layout,
      backups,
      disk: sourceFiles(),
      hasSaveAs: false,
      histories: { "example-chat-1": { scope: undefined, queue: undefined, draftKey: undefined } },
    });
    await at(".compose textarea:visible:enabled").nth(2).waitFor();
    assert.equal(await input.inputValue(), "이전 초안\n\n붙여넣은 내용");
    assert.ok(await send.isDisabled());
    await input.press("Enter");
    await first.getByRole("button", { name: "내용 확인함" }).click();
    assert.ok(await send.isEnabled());
    assert.deepEqual(await page.evaluate(() => testGrid.sends), []);
    console.log("PASS migrated paste requires review and acknowledgment never sends");

    await first
      .locator('[data-file-href="file:///project/README.md"]')
      .click({ modifiers: ["Meta"] });
    await pane.locator(".ProseMirror[contenteditable=true]").waitFor();
    assert.equal(await pane.locator(".file-save").count(), 0);
    await page.keyboard.insertText("로컬 ");
    await page.keyboard.press("Meta+s");
    await pane.getByText(/이 환경에서는 사본을 저장할 수 없어요/).waitFor();
    assert.ok(await pane.locator(".file-tab.active.dirty").isVisible());
    assert.deepEqual(await page.evaluate(() => testGrid.copies), []);
    await pane.getByRole("button", { name: "파일 창 닫기" }).click();
    await page.locator('.file-confirm [data-action="ok"]').click();
    await pane.waitFor({ state: "hidden" });
    console.log("PASS missing host picker hides Save a Copy and preserves edits until discard");

    const third = at('[data-slot="2"]');
    assert.ok(await third.locator(".context-workspace").isHidden());
    const cli = third.locator(".compose textarea");
    await cli.fill("일반 메시지");
    await cli.press("Enter");
    await confirmSend(1, { id: "example-chat-1", text: "일반 메시지" }, third);
    assert.equal(await input.inputValue(), "이전 초안\n\n붙여넣은 내용");
    await checkRequests();
    console.log(
      "PASS fresh CLI-only chat accepts explicit text without borrowing another pane's scope",
    );
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
