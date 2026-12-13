import { assert, test } from "orca/testing";
import { mergeEvent } from "./stream.mjs";
import { createAgentSessionTextAppendReader } from "./stream-text.mjs";
import { connectLocal } from "./stream-client.mjs";

const sessionId = "fake_session",
  cursor = { epoch: "one", sequence: 4 };
const item = (text, revision = 3) => ({
  itemId: "reply",
  revision,
  sequence: 4,
  body: { kind: "message", role: "assistant", blocks: [{ type: "text", text }] },
});
const snapshot = {
  type: "snapshot",
  sessionId,
  fence: 5,
  queuedMessages: [{ messageId: "pending" }],
  page: { sessionId, epoch: "one", items: [item("첫")], working: true, liveCursor: cursor },
};
const batch = (items) => ({
  type: "batch",
  sessionId,
  batch: { items, cursor, removedItemIds: [], submissions: [] },
});

test("stream appends update the same row without waiting for a new journal cursor", () => {
  const decode = createAgentSessionTextAppendReader({});
  let view = mergeEvent(null, decode(snapshot));
  for (const [from, text] of [
    [1, " 번"],
    [3, "째"],
  ]) {
    view = mergeEvent(view, decode(batch([{ ...item(""), textAppend: { from, text } }])));
  }
  assert.equal(view.items.length, 1);
  assert.equal(view.items[0].body.blocks[0].text, "첫 번째");
  assert.equal(view.queuedMessages[0].messageId, "pending");
  assert.equal(decode(batch([{ ...item(""), textAppend: { from: 0, text: "stale" } }])), null);
});
test("an old revision cannot overwrite fresh text, removal and queue replacement converge", () => {
  const start = mergeEvent(null, snapshot);
  const view = mergeEvent(start, { ...batch([item("old", 2)]), queuedMessages: [] });
  assert.deepEqual(view.items, start.items);
  assert.deepEqual(view.queuedMessages, []);
  const update = batch([]);
  update.batch.removedItemIds = ["reply"];
  assert.deepEqual(mergeEvent(view, update).items, []);
  assert.equal(mergeEvent(null, batch([])), null);
  assert.equal(mergeEvent(start, { ...update, sessionId: "wrong_chat" }), null);
  update.batch.cursor = { epoch: "other", sequence: 5 };
  assert.equal(mergeEvent(view, update), null);
});
test("pairing rejects arbitrary URLs before attempting any connection", async () => {
  for (const input of ["https://example.invalid", "ws://127.0.0.1:1", "orca://pair?invalid"]) {
    await assert.rejects(connectLocal(input, { runtimeId: "test", port: 9 }));
  }
});
