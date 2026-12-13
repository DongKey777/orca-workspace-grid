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
