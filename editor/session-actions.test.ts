import { assert, test } from "orca/testing";
import { byPin, readPinned, workspaceGroup } from "./session-actions";

const row = {
  title: "작업",
  workspace: "main",
  project: "app",
  agent: "codex",
  state: "idle",
  updatedAt: 0,
};
const a = { ...row, id: "session_a", projectId: "one", workspaceId: "A" };
const b = { ...row, id: "session_b", projectId: "two", workspaceId: "B" };

test("same-named workspaces stay separate and pins do not rewrite recent order", () => {
  assert.ok(workspaceGroup(a) !== workspaceGroup(b));
  assert.equal(workspaceGroup(a), workspaceGroup({ ...a, title: "다른 제목" }));
  const source = [a, b];
  const pins = readPinned(JSON.stringify([b.id, b.id, "term_1234567", 42, ""]));
  assert.deepEqual([...pins], [b.id]);
  assert.deepEqual(byPin(source, pins), [b, a]);
  assert.deepEqual(source, [a, b]);
  for (const invalid of [null, "bad", "{}", "null"]) assert.equal(readPinned(invalid).size, 0);
});
