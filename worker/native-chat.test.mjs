import { assert, test } from "orca/testing";
import { createHash, randomUUID } from "node:crypto";
import { createGrid } from "./grid.mjs";
import { callNative } from "./local.mjs";

const id = "visible_chat";
function fixture() {
  let runtimeId = "runtime-a";
  const received = [];
  const text = (text) => ({ kind: "message", role: "user", blocks: [{ type: "text", text }] });
  const user = {
    messageId: "card_1234",
    body: text("원본"),
    state: "waiting",
    position: 0,
  };
  const page = {
    sessionId: "native_chat",
    fence: 1,
    epoch: "epoch-a",
    items: [
      { itemId: "a", body: text("안녕") },
      {
        itemId: "b",
        body: {
          kind: "tool-call",
          name: "shell",
          state: "running",
          input: { command: "echo example" },
          output: { head: "example" },
        },
      },
      { itemId: "c", agentId: "child", body: text("not in root") },
    ],
    queuedMessages: [user],
    working: true,
    actionablePromptIds: [],
    latestTurn: { turn: { startedAt: 800, state: "running" } },
  };
  const h = createHash("sha256").update(page.sessionId).digest("hex");
  const agent = {
    kind: "chat",
    agent: "codex",
    hostId: "local",
    orcaSessionId: id,
    paneKey:
      "structured-agent-session-" +
      page.sessionId +
      ":" +
      [
        h.slice(0, 8),
        h.slice(8, 12),
        "4" + h.slice(13, 16),
        "a" + h.slice(17, 20),
        h.slice(20, 32),
      ].join("-"),
  };
  const grid = createGrid(
    async ([verb]) => {
      if (verb === "list") return { agents: [agent], runtimeId };
      if (verb === "read") return { kind: "chat", orcaSessionId: id, entries: [] };
      throw Error("Unexpected CLI mutation");
    },
    async (owner, method, params) => {
      assert.equal(owner, runtimeId);
      if (method === "agentSession.history") {
        assert.equal(params.sessionId, page.sessionId);
        if (page.offline) throw Error("unavailable");
        return { ok: true, page };
      }
      received.push({ method, params });
      if (method === "files.readChatImage" || method === "agentSessionAttachment.read")
        return page.preview;
      throw Error("Unexpected native mutation");
    },
  );
  return {
    grid,
    agent,
    page,
    user,
    received,
    restart() {
      runtimeId = "runtime-b";
    },
  };
}

test("native chat history and queue match the local pane after /clear, without exposing routing fields", async () => {
  const { grid, page } = fixture();
  const r = await grid.read({ id });
  assert.equal(r.entries.length, 2);
  assert.equal(r.entries[1].detail, "echo example");
  assert.equal(r.entries[1].output, "example");
  assert.equal(r.queue.cards[0].text, "원본");
  assert.equal(r.startedAt, 800);
  assert.doesNotMatch(JSON.stringify(r), /runtime-a|native_chat|not in root/);
  assert.equal((await grid.read({ id, ifVersion: r.version })).unchanged, true);
  page.queuedMessages = [];
  assert.deepEqual((await grid.read({ id, ifVersion: r.version })).queue.cards, []);
});

test("the queue key tracks the runtime, conversation and fence", async () => {
  const { grid, page, agent, restart } = fixture();
  const first = await grid.read({ id });
  assert.match(first.queue.key, /^[a-f0-9]{64}$/);
  assert.equal((await grid.read({ id })).queue.key, first.queue.key);
  page.fence++;
  const second = await grid.read({ id });
  assert.notEqual(first.queue.key, second.queue.key);
  page.epoch = "epoch-b";
  const next = await grid.read({ id });
  assert.notEqual(second.queue.key, next.queue.key);
  restart();
  await grid.list({ fresh: true });
  const restarted = await grid.read({ id });
  assert.notEqual(restarted.queue.key, next.queue.key);
  page.fence = 0;
  const partial = await grid.read({ id });
  assert.equal(partial.queue, undefined);
  assert.equal(partial.entries[0].text, "안녕");
  page.fence = 2;
  agent.hostId = "other";
  await grid.list({ fresh: true });
  assert.equal((await grid.read({ id })).queue, undefined);
});

test("a read outage falls back to CLI and the next native read recovers the queue without replay", async () => {
  const { page, grid, received } = fixture();
  page.offline = true;
  const offline = await grid.read({ id });
  assert.equal(offline.queue, undefined);
  delete page.offline;
  const restored = await grid.read({ id, ifVersion: offline.version });
  assert.equal(restored.queue.cards.length, 1);
  assert.equal(received.length, 0);
});

test("the local reader rejects arbitrary methods before looking up a runtime", async () => {
  await assert.rejects(callNative("unused", "arbitrary.method", {}, AbortSignal.abort()), {
    code: "not_permitted",
  });
});

test("a paused queue shows ordered messages without offering queue controls", async () => {
  const { grid, page, user, received } = fixture();
  page.working = false;
  page.queuePause = { reason: "stopped" };
  page.queuedMessages.unshift({ ...user, messageId: "second", position: 1, paused: true });
  const { key, ...shown } = (await grid.read({ id })).queue;
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.deepEqual(shown, {
    pause: "stopped",
    cards: [
      { id: "card_1234", text: "원본" },
      { id: "second", text: "원본", status: "일시 중지됨" },
    ],
  });
  assert.deepEqual(received, []);
});

const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X1XcAAAAASUVORK5CYII=";
const inline = { type: "image-ref", url: "data:image/png;base64," + pixel };
const message = (role, ...blocks) => ({ body: { kind: "message", role, blocks } });
const words = (text) => ({ type: "text", text });

test("viewed, generated and pasted images keep their own blocks, not plaintext placeholders", async () => {
  const { grid, page } = fixture();
  page.items = [
    message("assistant", words("Viewed image"), inline),
    message("assistant", inline, inline),
    message("user", words("[Image #1] 설명과 `[Image #1]`"), inline),
    message("user", words("[Image #1]")),
  ];
  const result = await grid.read({ id }, undefined, "panel");
  assert.deepEqual(
    result.entries.map((r) => r.text),
    ["Viewed image", "", "설명과 `[Image #1]`", "[Image #1]"],
  );
  assert.deepEqual(
    result.entries.map((r) => r.images?.length ?? 0),
    [1, 2, 1, 0],
  );
  assert.ok(!JSON.stringify(result).includes(pixel));
  const { key } = result.entries[0].images[0];
  const picture = await grid.image({ key, offset: 0 }, undefined, "panel");
  assert.equal(picture.content, pixel);
  assert.equal(picture.type, "image/png");
  assert.equal(
    (await grid.read({ id, ifVersion: result.version }, undefined, "panel")).unchanged,
    true,
  );
});

test("chat image reads are bound to the editor, the displayed message and the local runtime", async () => {
  const { grid, page, restart } = fixture();
  page.items = [message("assistant", inline)];
  const r = await grid.read({ id }, undefined, "here");
  const { key } = r.entries[0].images[0];
  const req = { key, offset: 0 };
  await assert.rejects(grid.image(req, undefined, "elsewhere"), { code: "not_permitted" });
  assert.throws(() => grid.image({ ...req, path: "/unrelated.png" }, undefined, "here"), {
    code: "invalid_params",
  });
  restart();
  await grid.list({ fresh: true });
  await assert.rejects(grid.image(req, undefined, "here"), { code: "conflict" });
  page.items = [];
  await grid.read({ id }, undefined, "here");
  await assert.rejects(grid.image(req, undefined, "here"), { code: "not_permitted" });
});

test("external URL, SVG, broken bytes and prose cannot load files or make web requests", async () => {
  const { grid, page, received } = fixture();
  page.items = [
    message(
      "assistant",
      words("![example](https://invalid.example/file.png)"),
      ...[
        "https://invalid.example/p.png",
        "data:image/svg+xml;base64,PHN2Zy8+",
        "data:image/png;base64,bm90IGFuIGltYWdl",
      ].map((url) => ({ type: "image-ref", url })),
    ),
  ];
  const r = await grid.read({ id }, undefined, "panel");
  for (const ref of r.entries[0].images)
    await assert.rejects(grid.image({ key: ref.key, offset: 0 }, undefined, "panel"));
  assert.equal(received.length, 0);
});
test("host chooses attachment versus workspace routing and large images travel in bounded snapshots", async () => {
  const { grid, page, agent, received } = fixture();
  agent.worktreeId = "project::/example";
  const stored = "/profile/agent-session-attachments/one/pasted.png";
  page.items = [
    message("user", { type: "image-ref", path: stored }),
    {
      body: {
        kind: "tool-call",
        name: "Read",
        state: "completed",
        input: { file_path: "/example/a.png" },
      },
    },
    {
      body: {
        kind: "tool-call",
        name: "Read",
        state: "failed",
        input: { file_path: "/example/failed.png" },
      },
    },
    {
      body: {
        kind: "tool-call",
        name: "external",
        state: "completed",
        outputImagePaths: ["/example/out.png"],
      },
    },
  ];
  page.preview = {
    isImage: true,
    isBinary: true,
    mimeType: "image/png",
    content: Buffer.concat([Buffer.from(pixel, "base64"), Buffer.alloc(810000)]).toString("base64"),
  };
  const r = await grid.read({ id }, undefined, "test");
  assert.ok(!JSON.stringify(r).includes(stored));
  assert.deepEqual(
    r.entries.map((e) => e.images?.length ?? 0),
    [1, 1, 0, 1],
  );
  const { key } = r.entries[0].images[0];
  const start = await grid.image({ key, offset: 0 }, undefined, "test");
  assert.ok(start.content.length < 1024 * 1024);
  assert.deepEqual(received[0], {
    method: "agentSessionAttachment.read",
    params: { path: stored },
  });
  await assert.rejects(
    grid.image({ key, offset: start.content.length, digest: "obsolete" }, undefined, "test"),
    { code: "conflict" },
  );
  let data = start.content;
  while (data.length < start.total) {
    const part = await grid.image(
      { key, offset: data.length, digest: start.digest },
      undefined,
      "test",
    );
    assert.equal(part.digest, start.digest);
    data += part.content;
  }
  assert.equal(data, page.preview.content);
  assert.equal(received.length, 1);
  await grid.image({ key: r.entries[1].images[0].key, offset: 0 }, undefined, "test");
  assert.deepEqual(received[1], {
    method: "files.readChatImage",
    params: { worktree: "id:project::/example", path: "/example/a.png" },
  });
});

test("queued images use opaque references bound to the editor displaying the card", async () => {
  const { grid, user, page } = fixture();
  user.body.blocks.push(inline);
  const { queue } = await grid.read({ id }, undefined, "panel");
  const [card] = queue.cards;
  assert.equal(card.images, 1);
  assert.ok(!JSON.stringify(queue).includes(pixel));
  const request = { key: card.imageRefs[0].key, offset: 0 };
  assert.equal((await grid.image(request, undefined, "panel")).content, pixel);
  await assert.rejects(grid.image(request, undefined, "other"), { code: "not_permitted" });
  page.queuedMessages = [];
  await grid.read({ id }, undefined, "panel");
  await assert.rejects(grid.image(request, undefined, "panel"), { code: "not_permitted" });
});

test("history keeps assistant prose, pending questions and completed answers", async () => {
  const { grid, page, received } = fixture();
  page.items = [
    {
      itemId: "asked",
      revision: 1,
      ...message("assistant", words("먼저 확인할게요."), {
        type: "tool-call",
        name: "request_user_input_async",
        input: { questions: [{ title: "언제 시작할까요?" }] },
      }),
    },
  ];
  const first = await grid.read({ id });
  assert.equal(first.entries[0].text, "먼저 확인할게요.");
  assert.equal(first.question.questions[0].title, "언제 시작할까요?");
  assert.equal(first.state, "working");
  const body = {
    kind: "question",
    question: "진행할까요?",
    options: [{ id: "yes", label: "진행" }],
    resolution: { state: "pending" },
  };
  page.items = [{ itemId: "ask", revision: 1, body }];
  page.actionablePromptIds = ["ask"];
  const pending = await grid.read({ id });
  assert.equal(pending.state, "waiting");
  assert.equal(pending.question.kind, "blocking");
  assert.equal(pending.entries[0].pending, true);
  body.resolution = { state: "resolved", answers: [{ questionId: "q1", optionIds: ["yes"] }] };
  page.actionablePromptIds = [];
  page.working = false;
  const done = await grid.read({ id });
  assert.equal(done.state, "done");
  assert.equal(done.question, undefined);
  assert.equal(done.entries[0].receipt, "진행");
  assert.equal(done.entries[0].pending, false);
  assert.deepEqual(received, []);
});

test("display turns use the journal owner and omit cancellation keys", async () => {
  const { grid, page } = fixture();
  const turnItemId = "journal-owner";
  page.latestTurn = {
    itemId: turnItemId,
    turn: { turnId: "real-turn", state: "running", startedAt: 100 },
  };
  page.items[0].observedAt = 8000;
  page.items[0].turnScope = { kind: "thread" };
  page.items[1].turnScope = { kind: "turn", turnItemId };
  const working = await grid.read({ id });
  assert.equal(working.entries[0].timestamp, 8000);
  assert.equal(working.entries[0].turn, null);
  assert.match(working.activeTurn, /^[a-f0-9]{64}$/);
  assert.equal(working.activeTurn, working.entries[1].turn);
  assert.equal(working.turnKey, undefined);
  assert.doesNotMatch(JSON.stringify(working), /journal-owner|real-turn/);
  page.latestTurn.turn.state = "completed";
  page.working = false;
  const done = await grid.read({ id, ifVersion: working.version });
  assert.equal(done.activeTurn, undefined);
  assert.equal(done.entries[1].turn, working.entries[1].turn);
});

test("completed turn timing belongs to its first displayed item without adding journal rows", async () => {
  const { grid, page } = fixture();
  page.working = false;
  const turnItemId = "turn1";
  page.latestTurn = null;
  page.items[1].turnScope = { kind: "turn", turnItemId };
  page.items.splice(1, 0, {
    itemId: turnItemId,
    body: {
      kind: "turn",
      state: "completed",
      outcome: "success",
      startedAt: 2000,
      completedAt: 23995,
    },
  });
  const r = await grid.read({ id });
  assert.equal(r.entries.length, 2);
  assert.deepEqual(r.entries[1].settled, { seconds: 21, outcome: "done" });
  assert.equal(r.entries[0].settled, undefined);
});

test("file actions come from structured edits and reads, not shell or integration inputs", async () => {
  const { grid, page } = fixture();
  const tool = { kind: "tool-call", state: "completed", input: { file_path: "docs/main.md" } };
  page.items = [
    { body: { ...tool, name: "Read" } },
    { body: { ...tool, name: "Edit" } },
    { body: { ...tool, name: "Edit", mcpIdentity: { server: "other" } } },
    { body: { ...tool, name: "shell" } },
    { body: { ...tool, name: "Edit", state: "failed" } },
    {
      body: {
        kind: "diff",
        path: "2 files",
        paths: ["old.txt", "new.txt"],
        patch: { head: "--- a/old.txt\n+++ /dev/null\n--- a/new.txt\n+++ b/new.txt" },
      },
    },
  ];
  const { entries } = await grid.read({ id });
  assert.equal(entries[0].file, "docs/main.md");
  assert.deepEqual(entries[1].changed, [{ path: "docs/main.md", deleted: false }]);
  for (const row of entries.slice(2, 5)) assert.ok(!row.file && !row.changed);
  assert.deepEqual(entries[5].changed, [
    { path: "old.txt", deleted: true },
    { path: "new.txt", deleted: false },
  ]);
});

test("stored text attachment cards do not expose raw upload paths or read contents on render", async () => {
  const { grid, page, received } = fixture();
  const path = "/example/agent-session-attachments/" + randomUUID() + "/demo.txt";
  page.items[0].body.blocks[0].text = "확인\n@" + path;
  const { entries } = await grid.read({ id }, undefined, "panel-one");
  assert.equal(entries[0].text, "확인");
  assert.equal(entries[0].files[0].name, "demo.txt");
  assert.ok(!JSON.stringify(entries).includes(path));
  assert.equal(received.length, 0);
  await assert.rejects(grid.preview({ key: entries[0].files[0].key }, undefined, "panel-two"));
});

test("an empty history page with only a nextCursor keeps the previous conversation reachable", async () => {
  const { grid, page } = fixture();
  const panel = "older-panel";
  const item = (sequence) => ({
    itemId: "message-" + sequence,
    sequence,
    body: {
      kind: "message",
      role: "assistant",
      blocks: [{ type: "text", text: "row " + sequence }],
    },
  });
  page.items = [item(8)];
  page.hasOlder = true;
  const latest = await grid.read({ id }, undefined, panel);
  assert.ok(latest.older);
  page.direction = "before";
  page.items = [];
  page.window = { nextCursor: { epoch: page.epoch, sequence: 6 } };
  const gap = await grid.older({ id, token: latest.older }, undefined, panel);
  assert.deepEqual(gap.entries, []);
  assert.ok(gap.older && gap.older !== latest.older);
  page.items = [item(5)];
  page.hasOlder = false;
  const previous = await grid.older({ id, token: gap.older }, undefined, panel);
  assert.equal(previous.entries[0].text, "row 5");
  assert.equal(previous.older, undefined);
});
