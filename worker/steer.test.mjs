import { assert, test } from "orca/testing";
import { cardsFor } from "./queue-model.mjs";
import { transcriptItems } from "./steer.mjs";

const body = { kind: "message", role: "user", blocks: [{ type: "text", text: "추가 요청" }] };
const steer = { state: "waiting", steers: true, messageId: "queued", position: 0, body };
function visible(fields = {}) {
  const page = { working: true, items: [], queuedMessages: [steer], submissions: [], ...fields };
  const { working: agentWorking, queuePause, queuedMessages, submissions } = page;
  return {
    rows: transcriptItems(page),
    cards: cardsFor(queuedMessages, "chat_id_01", {
      agentWorking,
      queuePaused: !!queuePause,
      submissions,
    }),
  };
}

test("a steer moves from the queue to the transcript and retains original message blocks", () => {
  const input = {
    ...steer,
    body: { ...body, blocks: [...body.blocks, { type: "image-ref", path: "/example/image.png" }] },
  };
  const before = visible({ queuedMessages: [{ ...input, steers: false }] });
  const mid = visible({ queuedMessages: [input] });
  assert.deepEqual([before.rows.length, before.cards.length], [0, 1]);
  assert.deepEqual([mid.rows.length, mid.cards.length], [1, 0]);
  assert.equal(mid.rows[0].steering, true);
  assert.deepEqual(mid.rows[0].body, input.body);
  assert.equal(mid.rows[0].itemId, visible({ queuedMessages: [input] }).rows[0].itemId);
  assert.equal(visible({ hasNewer: true }).rows.length, 0);
  assert.equal(visible({ direction: "before" }).rows.length, 0);
  assert.equal(visible({ queuedMessages: null }).rows.length, 0);
});

test("steers follow queue order; identical text with independent IDs remains distinct", () => {
  const { rows, cards } = visible({
    queuedMessages: [
      { ...steer, messageId: "later", position: 2 },
      { ...steer, messageId: "queued-not-steer", position: 1, steers: false },
      steer,
    ],
  });
  assert.deepEqual(
    cards.map((v) => v.id),
    ["queued-not-steer"],
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].itemId, visible().rows[0].itemId);
  assert.notEqual(rows[0].itemId, rows[1].itemId);
});

test("message ownership on handoff uses the queued reference, not arbitrary client ids", () => {
  const request = {
    clientMessageId: "sent:1",
    queuedMessageId: "queued",
    dispatchState: "pending",
  };
  const item = { itemId: "orca:sent%3A1", body };
  const mid = visible({ submissions: [request] });
  assert.equal(mid.rows[0].itemId, item.itemId);
  assert.equal(mid.rows[0].steering, true);
  assert.deepEqual(visible({ submissions: [request], items: [item] }), {
    rows: [{ ...item, steering: true }],
    cards: [],
  });
  assert.deepEqual(
    visible({ submissions: [{ ...request, dispatchState: "accepted" }], items: [item] }),
    { rows: [item], cards: [] },
  );
  const unrelated = visible({
    submissions: [{ clientMessageId: "queued", dispatchState: "accepted" }],
    items: [item],
  });
  assert.equal(unrelated.rows.length, 2);
});

test("a returned or paused message belongs to the queue, never a duplicate transcript echo", () => {
  const request = { clientMessageId: "sent", queuedMessageId: "queued", dispatchState: "rejected" };
  for (const fields of [
    { working: false },
    { queuePause: { reason: "stopped" } },
    { queuedMessages: [{ ...steer, paused: true }] },
    { queuedMessages: [{ ...steer, state: "returned" }] },
    { queuedMessages: [{ ...steer, body: { ...body, from: { kind: "agent" } } }] },
    {
      queuedMessages: [{ ...steer, state: "returned" }],
      items: [{ itemId: "orca:sent", body }],
      submissions: [request],
    },
    {
      queuedMessages: [{ ...steer, state: "returned" }],
      items: [{ itemId: "orca:sent", body }],
      submissions: [{ ...request, dispatchState: "pending" }],
    },
    {
      queuedMessages: [{ ...steer, state: "returned" }],
      items: [{ itemId: "orca:sent", body }],
      submissions: [{ ...request, keptAsQueuedMessageId: "queued", queuedMessageId: undefined }],
    },
  ]) {
    const { rows, cards } = visible(fields);
    assert.equal(rows.length, 0);
    assert.deepEqual(
      cards.map((c) => c.id),
      ["queued"],
    );
  }
});
