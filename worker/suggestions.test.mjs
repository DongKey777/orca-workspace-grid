import { assert, test } from "orca/testing";
import { createHash } from "node:crypto";
import { createGrid } from "./grid.mjs";
import { readSuggestion } from "./native-chat.mjs";
import { createLive, mergeEvent } from "./stream.mjs";

const sessionId = "sample_session";
const cursor = { epoch: "one", sequence: 3 };
const hint = { id: "private-response-id", text: "  변경한 부분도 테스트해 줘. " };
const snapshot = {
  type: "snapshot",
  sessionId,
  page: {
    sessionId,
    epoch: cursor.epoch,
    liveCursor: cursor,
    items: [],
    fence: 2,
    working: false,
    actionablePromptIds: [],
    queuedMessages: [],
  },
};
const batch = {
  type: "batch",
  sessionId,
  batch: { cursor, items: [], removedItemIds: [], submissions: [] },
};
const apply = (page, promptSuggestion) => mergeEvent(page, { ...batch, promptSuggestion });
const idle = () => mergeEvent(null, snapshot);

test("empty same-cursor frames replace and clear hints while omitted fields retain them", () => {
  const first = apply(idle(), hint);
  const next = apply(first, { id: "next", text: "결과를 정리해 줘." });
  assert.equal(readSuggestion(first).text, hint.text.trim());
  assert.equal(readSuggestion(next).text, "결과를 정리해 줘.");
  assert.deepEqual(readSuggestion(mergeEvent(next, batch)), readSuggestion(next));
  assert.deepEqual(readSuggestion(mergeEvent(next, snapshot)), readSuggestion(next));
  assert.equal(readSuggestion(apply(next, null)), undefined);
});

test("suggestions do not survive a new epoch, session, turn or stale batch", () => {
  const first = apply(idle(), hint);
  for (const change of [{ epoch: "two" }, { sessionId: "other_session" }]) {
    const page = { ...snapshot.page, ...change };
    const reset = mergeEvent(first, { type: "reset", sessionId: page.sessionId, page });
    assert.equal(readSuggestion(reset), undefined);
    assert.notEqual(
      readSuggestion({ ...page, promptSuggestion: hint }).id,
      readSuggestion(first).id,
    );
  }
  const active = mergeEvent(first, { ...batch, working: true });
  assert.equal(readSuggestion(mergeEvent(active, { ...batch, working: false })), undefined);
  assert.equal(
    readSuggestion(mergeEvent(first, { ...batch, latestTurn: { itemId: "new" } })),
    undefined,
  );
  assert.equal(mergeEvent(first, { ...batch, sessionId: "other_session" }), null);
  assert.equal(
    mergeEvent(first, { ...batch, batch: { ...batch.batch, cursor: { ...cursor, sequence: 2 } } }),
    null,
  );
});

test("only idle, unblocked sessions expose a short plain-text suggestion", () => {
  const first = apply(idle(), hint);
  for (const change of [
    { working: true },
    { latestTurn: { turn: { state: "running" } } },
    { actionablePromptIds: ["request"] },
    { queuedMessages: [{ messageId: "next" }] },
    { queuePause: { reason: "paused" } },
  ])
    assert.equal(readSuggestion({ ...first, ...change }), undefined);
  for (const text of [
    undefined,
    1,
    "",
    " ",
    "a\0b",
    "NO_PREDICTION",
    "[]",
    '{"suggestion":null}',
    "a".repeat(1001),
  ])
    assert.equal(readSuggestion(apply(idle(), { ...hint, text })), undefined);
  assert.equal(readSuggestion(apply(idle(), { id: "", text: hint.text })), undefined);
  assert.equal(
    readSuggestion(apply(idle(), { ...hint, text: "a".repeat(1000) })).text.length,
    1000,
  );
});

const id = "grid_session";
function fixture(live) {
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
    orcaSessionId: id,
    paneKey: "structured-agent-session-" + sessionId + ":" + leaf,
  };
  return createGrid(
    async ([verb]) => {
      assert.equal(verb, "list");
      return { runtimeId: "mock", agents: [agent] };
    },
    async (_, method) => {
      assert.equal(method, "agentSession.history");
      return { ok: true, page: { ...snapshot.page, promptSuggestion: hint } };
    },
    live,
  );
}

test("live hints update the grid version even without new entries and never become history", async () => {
  let frame = idle();
  const grid = fixture({ reconcile() {}, watch: () => frame });
  const read = (ifVersion) => grid.read({ id, ifVersion }, undefined, "panel");
  const before = await read();
  assert.equal(before.promptSuggestion, undefined);
  frame = apply(frame, hint);
  const next = await read(before.version);
  assert.equal(next.promptSuggestion.text, hint.text.trim());
  assert.doesNotMatch(JSON.stringify(next), /private-response-id/);
  assert.equal((await read(next.version)).unchanged, true);
  frame = apply(frame, null);
  const removed = await read(next.version);
  assert.notEqual(removed.version, next.version);
  assert.equal(removed.promptSuggestion, undefined);
  assert.deepEqual(removed.entries, []);
});

test("without credentials the ordinary history path stays usable and ignores any suggestion field", async () => {
  const live = createLive({});
  try {
    live.show({ ids: [id] }, "panel");
    const page = await fixture(live).read({ id }, undefined, "panel");
    assert.equal(page.live, undefined);
    assert.equal(page.promptSuggestion, undefined);
    assert.deepEqual(page.entries, []);
  } finally {
    live.dispose();
  }
});
