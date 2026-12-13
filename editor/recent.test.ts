import { assert, test } from "orca/testing";
import { recent, type Session } from "./protocol";

function chat(id: string, project?: string): Session {
  return { id, project, workspace: "main", title: id, state: "done", agent: "codex", updatedAt: 0 };
}
const sessions = [
  chat("A1", "a"),
  chat("A2", "a"),
  chat("B1", "b"),
  chat("C1", "c"),
  chat("B2", "b"),
];
test("recent chats prefer different projects and then use remaining sessions in recency order", () => {
  assert.deepEqual(
    recent(sessions, [null, null, null, null]).map((s) => s.id),
    ["A1", "B1", "C1", "A2"],
  );
  assert.deepEqual(
    recent(sessions, ["A1", null, null]).map((s) => s.id),
    ["B1", "C1"],
  );
});
test("a single project or duplicate main label still fills blanks without reusing an open chat", () => {
  const incoming = [chat("1"), chat("2"), chat("2"), chat("3")];
  assert.deepEqual(
    recent(incoming, ["2", null, null]).map((s) => s.id),
    ["1", "3"],
  );
  assert.deepEqual(recent(incoming, ["2", "1"]), []);
  assert.deepEqual(recent([], [null]), []);
});
