import { test, assert } from "orca/testing";
import { createHash } from "node:crypto";
import { createGrid } from "./grid.mjs";
import { rosterFor } from "./history-detail.mjs";
import { workerList } from "./worker-list.mjs";
import { mergeEvent } from "./stream.mjs";

const sessionId = "host_session1";
const id = "test_chat";
const member = {
  type: "subagent",
  id: "private-agent-id",
  label: "review",
  groupId: "private-group",
  state: "working",
  background: true,
};
const child = {
  id: "private-task-id",
  providerId: member.id,
  membership: "live",
  kind: "agent",
  state: "working",
};
const message = (sequence, body) => ({
  itemId: "item-" + sequence,
  sequence,
  revision: 1,
  body,
  turnScope: { kind: "turn", turnItemId: "turn" },
});
const tool = (i) =>
  message(i, {
    kind: "tool-call",
    name: "shell",
    callId: "call-" + i,
    input: { command: "echo " + i },
    state: "completed",
  });
const notice = message(2, {
  kind: "message",
  role: "system",
  blocks: [{ type: "text", text: "Ran subagent review" }, member],
});
const backgroundTasks = { state: "monitoring", children: [child], tasks: [child] };
const page = {
  sessionId,
  epoch: "epoch",
  fence: 1,
  actionablePromptIds: [],
  queuedMessages: [],
  working: true,
  backgroundTasks,
  items: [
    tool(1),
    notice,
    ...Array.from({ length: 110 }, (_, i) => ({ ...tool(i + 3), agentId: member.id })),
    tool(113),
  ],
};
function setup(live) {
  const h = createHash("sha256").update(sessionId).digest("hex");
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
    worktreeId: "project",
    orcaSessionId: id,
    paneKey: "structured-agent-session-" + sessionId + ":" + leaf,
  };
  return createGrid(
    async () => ({ runtimeId: "local", agents: [agent] }),
    async () => ({ ok: true, page }),
    live ? { watch: () => page, reconcile() {} } : undefined,
  );
}
test("system announcements map child activity to one named agent without splitting parent history", async () => {
  for (const live of [false, true]) {
    const view = await setup(live).read({ id, limit: 100 }, undefined, "panel");
    assert.deepEqual(view, JSON.parse(JSON.stringify(view)));
    assert.equal(view.entries.filter((e) => e.kind === "tool").length, 2);
    const notices = view.entries.filter((e) => e.roster);
    assert.equal(notices.length, 1);
    const info = notices[0].roster[0];
    assert.equal(info.label, "review");
    assert.equal(info.state, "working");
    assert.ok(info.groupKey);
    assert.equal(view.workers.length, 1);
    assert.equal(view.workers[0].key, info.key);
    assert.equal(
      view.entries.filter((e) => e.agentKey === info.key && e.agentLabel === "review").length,
      110,
    );
    assert.doesNotMatch(
      JSON.stringify(view),
      /Ran subagent|private-agent-id|private-task-id|private-group/,
    );
  }
});
test("a plain message that looks like a fallback is preserved", async () => {
  const grid = setup(false);
  const row = message(114, {
    kind: "message",
    role: "system",
    blocks: [{ type: "text", text: "Ran subagent review" }],
  });
  page.items.push(row);
  try {
    const view = await grid.read({ id }, undefined, "panel");
    assert.equal(view.entries.at(-1).text, "Ran subagent review");
  } finally {
    page.items.pop();
  }
});
test("host children supersede tasks, primary commands and stale dock rows are not counted", () => {
  const roster = rosterFor(page);
  const list = (bg) => workerList({ ...page, backgroundTasks: bg }, roster);
  assert.deepEqual(list({ ...backgroundTasks, children: [] }), []);
  assert.deepEqual(list(null), []);
  assert.equal(list(undefined).length, 1);
  assert.equal(list({ ...backgroundTasks, children: undefined }).length, 1);
  const p = {
    ...page,
    latestTurn: { itemId: "turn" },
    backgroundTasks: {
      state: "monitoring",
      children: [
        {
          id: "cmd",
          kind: "command",
          providerId: "codex-command:primary:call-1",
          state: "working",
        },
        { ...child, membership: "settled", outcome: "failed" },
      ],
    },
  };
  const workers = workerList(p, roster);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].state, "failed");
});
test("live roster survives eviction, explicit removal and reset retire old data", () => {
  const prior = { ...page, items: [notice, ...Array.from({ length: 199 }, (_, i) => tool(i + 3))] };
  const batch = {
    type: "batch",
    sessionId,
    batch: {
      cursor: { epoch: "epoch", sequence: 202 },
      items: [tool(202)],
      submissions: [],
      removedItemIds: [],
    },
  };
  const merged = mergeEvent(prior, batch);
  assert.equal(merged.items.length, 200);
  assert.equal(rosterFor(merged).get(member.id).label, "review");
  assert.deepEqual(merged.backgroundTasks, backgroundTasks);
  const removed = mergeEvent(merged, {
    ...batch,
    backgroundTasks: null,
    batch: { ...batch.batch, removedItemIds: [notice.itemId] },
  });
  assert.equal(removed.backgroundTasks, null);
  assert.equal(rosterFor(removed).size, 0);
  const reset = mergeEvent(merged, {
    type: "reset",
    sessionId,
    page: { sessionId, epoch: "next", items: [] },
  });
  assert.equal(rosterFor(reset).size, 0);
});

test("an idle child is not a success and settled cancellations stay distinct from failures", () => {
  const children = [
    { id: "idle", kind: "agent", state: "done", membership: "live" },
    { id: "uncertain", kind: "agent", state: "done", membership: "settled", outcome: "unknown" },
    ...["failed", "cancelled", "succeeded"].map((outcome) => ({
      id: outcome,
      kind: "agent",
      state: "done",
      membership: "settled",
      outcome,
      settledAt: 15,
    })),
    {
      id: "busy",
      kind: "agent",
      state: "working",
      membership: "live",
      firstObservedAt: 3,
      observedAt: 7,
    },
  ];
  const result = workerList(
    { ...page, backgroundTasks: { state: "monitoring", children } },
    new Map(),
  );
  assert.deepEqual(
    result.map((row) => row.state),
    ["idle", "idle", "failed", "stopped", "completed", "working"],
  );
  assert.equal(result[3].changedAt, 15);
  assert.equal(result[5].changedAt, 7);
  assert.deepEqual(result, JSON.parse(JSON.stringify(result)));
});

test("the dock preserves native tie ordering without forwarding host identifiers", () => {
  const children = ["private-z", "private-a"].map((id) => ({
    id,
    kind: "agent",
    state: "working",
    observedAt: 2,
  }));
  const rows = workerList(
    { ...page, backgroundTasks: { state: "monitoring", children } },
    new Map(),
  );
  assert.deepEqual(
    rows.map((row) => row.order),
    [1, 0],
  );
  assert.doesNotMatch(JSON.stringify(rows), /private-/);
});
