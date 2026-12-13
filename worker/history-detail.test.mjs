import { assert, test } from "orca/testing";
import {
  agentRow,
  createHistoryDetails,
  embeddedRows,
  historyItem,
  rosterFor,
} from "./history-detail.mjs";
import { chatScope } from "./native-chat.mjs";

const user = "panel-a";
const id = "local_chat";
const target = { sessionId: "session_one", runtimeId: "local", worktreeId: "tree_one" };
const scope = chatScope(target, "epoch");
const itemId = "item";
const revision = 8;
const row = {
  itemId,
  sequence: 42,
  revision,
  body: {
    kind: "tool-call",
    name: "Read",
    input: { path: "main.ts" },
    state: "completed",
    output: { head: "안녕하세요", truncated: false },
  },
};
function fixture() {
  const calls = [];
  const state = { item: row, page: { sessionId: target.sessionId, epoch: "epoch" } };
  const api = createHistoryDetails(
    async (runtime, method, params) => {
      assert.equal(runtime, target.runtimeId);
      assert.equal(params.sessionId, target.sessionId);
      calls.push(method);
      if (method === "agentSession.history") return { ok: true, page: state.page };
      assert.equal(method, "agentSession.item");
      assert.equal(params.itemId, itemId);
      return { item: state.item };
    },
    async (request, _, fresh) => {
      assert.equal(fresh, true);
      assert.equal(request, id);
      return target;
    },
  );
  const read = (fields = {}, owner = user) =>
    api.read({ id, scope, itemId, revision, offset: 0, ...fields }, undefined, owner);
  const grant = (entry = {}, earlier = false) =>
    api.grant(
      user,
      { id, scope, entries: [{ kind: "tool", itemId, revision, shortened: true, ...entry }] },
      earlier,
    );
  return { api, calls, state, read, grant };
}
test("agent metadata follows native IDs without exposing host identities or mixing child prompts", () => {
  const member = { id: "child-abc", state: "working", label: "문서 검토", tokens: 17 };
  const item = {
    body: {
      kind: "message",
      role: "assistant",
      blocks: [{ type: "subagent-group", agents: [member] }],
    },
  };
  const roster = rosterFor({ items: [item] });
  const visible = embeddedRows(item);
  historyItem(visible, item, roster);
  const child = agentRow({ ...row, agentId: member.id }, roster);
  assert.equal(visible.kind, "subagent");
  assert.equal(child.agentKey, visible.roster[0].key);
  assert.equal(child.agentLabel, member.label);
  assert.equal(child.output, "안녕하세요");
  assert.equal(visible.roster[0].tokens, 17);
  assert.ok(!JSON.stringify(visible).includes(member.id));
  assert.equal(
    agentRow({ ...row, agentId: member.id, body: { kind: "approval", title: "restricted" } }),
    undefined,
  );
  assert.equal(
    agentRow({
      ...row,
      agentId: member.id,
      body: { kind: "status", presentation: "history-catch-up", text: "hidden" },
    }),
    undefined,
  );
  const previous = rosterFor({ items: [], subagentRoster: [{ entry: member }] });
  assert.equal(previous.get(member.id).label, member.label);
});
test("host truncation and embedded tool blocks remain distinct from interactive asks", () => {
  const entry = { kind: "tool" };
  historyItem(entry, { ...row, body: { kind: "diff", patch: { head: "patch", truncated: true } } });
  assert.equal(entry.shortened, true);
  assert.equal(entry.revision, revision);
  const block = (name) => ({ type: "tool-call", name, input: { cmd: "ls" } });
  const msg = (blocks) => ({ body: { kind: "message", role: "assistant", blocks } });
  assert.equal(embeddedRows(msg([block("request_user_input_async")])), undefined);
  assert.equal(embeddedRows(msg([block("shell")])).detail, "ls");
});
test("item detail access requires a published clipped row from the same panel and scope", async () => {
  const { grant, calls, read } = fixture();
  await assert.rejects(read());
  grant({ shortened: false });
  await assert.rejects(read());
  grant();
  await assert.rejects(read({}, "other-panel"));
  await assert.rejects(read({ itemId: "other" }));
  await assert.rejects(read({ revision: revision + 1 }));
  await assert.rejects(read({ scope: "wrong" }));
  await assert.rejects(read({ worktree: "forged" }));
  assert.equal(calls.length, 0);
  const response = await read();
  assert.deepEqual(calls, ["agentSession.item", "agentSession.history"]);
  assert.deepEqual(JSON.parse(response.content), {
    detail: '{"path":"main.ts"}',
    output: row.body.output.head,
    partial: false,
  });
});
test("stale revision, epoch or agent cannot release new history through an old grant", async () => {
  const { grant, state, read } = fixture();
  grant();
  state.item = { ...row, revision: 9 };
  await assert.rejects(read());
  state.item = { ...row, agentId: "hidden" };
  await assert.rejects(read());
  state.item = row;
  state.page.epoch = "cleared";
  await assert.rejects(read());
});
test("full detail chunks stay below the bridge cap and reject stale transfer digests", async () => {
  const { api, state, calls, read, grant } = fixture();
  const head = "a".repeat(179936) + "😀".repeat(138005);
  state.item = { ...row, body: { ...row.body, output: { head, truncated: true } } };
  api.grant(user, { id, scope, entries: [] });
  grant({}, true);
  api.grant(user, { id, scope, entries: [] });
  let part = await read(),
    raw = part.content;
  assert.ok(raw.length < part.total);
  await assert.rejects(read({ digest: "0".repeat(64), offset: raw.length }));
  while (raw.length < part.total) {
    part = await read({ digest: part.digest, offset: raw.length });
    assert.ok(Buffer.byteLength(JSON.stringify(part)) < 1024 * 1024);
    raw += part.content;
  }
  assert.equal(JSON.parse(raw).output, head);
  assert.equal(JSON.parse(raw).partial, true);
  assert.equal(calls.length, 2);
  api.grant(user, { id, scope: "new", entries: [] });
  await assert.rejects(read());
});

test("mixed text blocks preserve per-call input and result without duplicating choice cards", () => {
  const value = { kind: "message", role: "assistant", text: "설명" };
  historyItem(value, {
    ...row,
    body: {
      kind: "message",
      role: "assistant",
      blocks: [
        { type: "text", text: "설명" },
        { type: "tool-call", callId: "a", name: "Read", input: { path: "README.md" } },
        {
          type: "tool-call",
          callId: "b",
          name: "request_user_input_async",
          input: { questions: [] },
        },
        { type: "tool-result", callId: "a", output: "내용" },
      ],
    },
  });
  assert.deepEqual(value.embeddedCalls, [
    {
      kind: "tool",
      name: "Read",
      state: "completed",
      detail: '{"path":"README.md"}',
      output: "내용",
    },
  ]);
});

test("Grid grants complete tool payloads for published truncated rows and keeps child actions separate", async () => {
  const { createGrid } = await import("./grid.mjs");
  const { createHash } = await import("node:crypto");
  const h = createHash("sha256").update(target.sessionId).digest("hex");
  const leaf = [
    h.slice(0, 8),
    h.slice(8, 12),
    "4" + h.slice(13, 16),
    "a" + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-");
  const agent = {
    kind: "chat",
    agent: "codex",
    hostId: "local",
    orcaSessionId: id,
    worktreeId: target.worktreeId,
    paneKey: "structured-agent-session-" + target.sessionId + ":" + leaf,
  };
  const item = { ...row, body: { ...row.body, output: { head: "Z".repeat(12001) } } };
  const page = {
    sessionId: target.sessionId,
    fence: 1,
    epoch: "epoch",
    working: false,
    actionablePromptIds: [],
    queuedMessages: [],
    items: [
      item,
      { ...row, agentId: "child-id", itemId: "child-row", sequence: 43 },
      {
        itemId: "named",
        sequence: 44,
        revision: 1,
        body: {
          kind: "message",
          role: "assistant",
          blocks: [
            { type: "text", text: "위임" },
            { type: "subagent", id: "child-id", label: "점검", state: "completed" },
            { type: "tool-call", name: "Run", input: { cmd: "example" } },
          ],
        },
      },
    ],
  };
  const grid = createGrid(
    async () => ({ agents: [agent], runtimeId: target.runtimeId }),
    async (_, method) => (method === "agentSession.item" ? { item } : { ok: true, page }),
  );
  const result = await grid.read({ id }, undefined, user);
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)));
  assert.equal(result.entries.length, 3);
  assert.equal(result.entries[0].shortened, true);
  assert.equal(result.entries[1].agentLabel, "점검");
  assert.equal(result.entries[2].roster[0].state, "completed");
  assert.equal(result.entries[2].embeddedCalls[0].detail, "example");
  assert.ok(!JSON.stringify(result).includes("child-id"));
  const detail = await grid.historyDetail(
    { id, scope, itemId, revision, offset: 0 },
    undefined,
    user,
  );
  assert.equal(JSON.parse(detail.content).output.length, 12001);
});

test("child rows without roster or tool status survive the Orca JSON boundary", () => {
  const anonymous = agentRow({ ...row, agentId: "not-announced" }, new Map());
  assert.equal(anonymous.kind, "subagent");
  assert.equal(anonymous.output, "안녕하세요");
  assert.ok(!Object.hasOwn(anonymous, "agentState"));
  for (const member of [
    { type: "subagent", id: "agent", label: "검토" },
    { type: "subagent", id: "agent", label: "검토", state: "unknown" },
  ]) {
    const body = {
      kind: "message",
      role: "assistant",
      blocks: [member, { type: "tool-call", name: "Read", callId: "pending" }],
    };
    const roster = rosterFor({ items: [{ body }] });
    const parent = { kind: "message", role: "assistant", text: "진행 중" };
    historyItem(parent, { ...row, body }, roster);
    const child = agentRow({ ...row, agentId: member.id }, roster);
    assert.equal(child.agentLabel, "검토");
    assert.equal(parent.embeddedCalls[0].name, "Read");
    assert.ok(!Object.hasOwn(parent.roster[0], "state"));
    assert.ok(!Object.hasOwn(parent.embeddedCalls[0], "state"));
    const visible = { entries: [anonymous, parent, child] };
    assert.deepEqual(visible, JSON.parse(JSON.stringify(visible)));
  }
});
