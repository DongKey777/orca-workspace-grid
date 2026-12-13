import { assert, test } from "orca/testing";
import { neighbor, firstNew } from "./interaction";

test("keyboard navigation accounts for uneven rows and wrapping", () => {
  assert.equal(neighbor(1, 5, "ArrowDown"), 4);
  assert.equal(neighbor(3, 5, "ArrowUp"), 0);
  assert.equal(neighbor(2, 6, "ArrowRight"), 0);
  assert.equal(neighbor(3, 4, "ArrowLeft"), 2);
  assert.equal(neighbor(0, 1, "ArrowDown"), 0);
});
test("the unread marker follows a sliding history window and ignores tool completion", () => {
  const examples = ["one", "two", "three"].map((text) => ({ kind: "message", text }));
  assert.equal(firstNew(examples.slice(0, 2), examples.slice(1)), 1);
  assert.equal(firstNew(examples, examples), undefined);
  assert.equal(
    firstNew([{ kind: "tool", state: "running" }], [{ kind: "tool", state: "completed" }]),
    undefined,
  );
  assert.equal(firstNew(examples, examples.concat({ kind: "message", text: "four" })), 3);
});

test("growing streamed replies mark the same item, but the reader's own messages do not", () => {
  const reply = {
    kind: "message",
    role: "assistant",
    itemId: "assistant",
    sequence: 12,
    text: "첫",
  };
  const mine = { kind: "message", role: "user", itemId: "user", sequence: 13, text: "질문" };
  assert.equal(firstNew([reply], [reply, mine]), undefined);
  assert.equal(firstNew([reply, mine], [{ ...reply, text: "첫 문장" }, mine]), 0);
  assert.equal(firstNew([reply], [{ ...reply, timestamp: 42 }]), undefined);
  assert.equal(
    firstNew(
      [{ ...reply, kind: "tool", state: "running" }],
      [{ ...reply, kind: "tool", state: "done" }],
    ),
    undefined,
  );
});
test("unread follows a journal id across the 100-row boundary and clamps to the oldest surviving reply", () => {
  const rows = Array.from({ length: 130 }, (_, sequence) => ({
    sequence,
    kind: "message",
    role: "assistant",
    itemId: "i" + sequence,
    text: "entry " + sequence,
  }));
  assert.equal(firstNew(rows.slice(0, 100), rows.slice(5, 105), 94), 89);
  assert.equal(firstNew(rows.slice(0, 100), rows.slice(20, 120), 0), 0);
  assert.equal(firstNew(rows.slice(20, 120), rows.slice(10, 120)), undefined);
  assert.equal(
    firstNew(rows.slice(0, 100), [{ ...rows[20], role: "user" }, ...rows.slice(21, 121)], 2),
    1,
  );
});
