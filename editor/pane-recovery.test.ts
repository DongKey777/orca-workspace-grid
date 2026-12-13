import { assert, test } from "orca/testing";
import { matchesFile } from "./pane-document";
import { copyName } from "./pane-actions";
import { backupPaths, parseDraft, sameOriginal } from "./pane-recovery";

const board = "example-board";
const path = "/example/src/first.ts";
const source = { id: "original", scope: "s", href: "src/first.ts" };
const attachment = { key: "aaa", name: "first.ts" };
test("line references to one physical file share the editor across two sessions", () => {
  const elsewhere = { id: "second", scope: "other", href: "src/first.ts:3:2" };
  assert.ok(matchesFile(source, elsewhere, path, path));
  assert.ok(!matchesFile(source, source, path, "/other/src/first.ts"));
  assert.ok(!matchesFile(source, attachment, path, path));
  assert.ok(!matchesFile({ ...attachment, key: "bb" }, attachment, path, path));
  assert.ok(matchesFile(attachment, attachment, path, path));
});
test("recovery recognizes only paths that belong to the current board", () => {
  const key = JSON.stringify([board, path]);
  assert.deepEqual(
    backupPaths(board, [
      key,
      key,
      "invalid",
      "[]",
      JSON.stringify(["other", path]),
      JSON.stringify([board, "relative"]),
      JSON.stringify([board, "/bad\0file"]),
    ]),
    [path],
  );
});
test("a restored draft has no grant, and only matching known content can bypass comparison", () => {
  const original = "a".repeat(64);
  const serialized = JSON.stringify({ ...source, original, revision: "old" });
  const draft = parseDraft(serialized, "")!;
  assert.deepEqual(draft, { text: "", source: { ...source, scope: "" }, original });
  assert.equal(sameOriginal(draft, { text: "", revision: "new", contentHash: original }), true);
  assert.equal(
    sameOriginal(draft, { text: "", revision: "new", contentHash: "b".repeat(64) }),
    false,
  );
  assert.equal(sameOriginal(draft, { text: "", revision: "new" }), false);
  assert.equal(
    sameOriginal({ ...draft, original: undefined }, { text: "", revision: "new" }),
    false,
  );
  for (const bad of [undefined, "", "[]", "null", JSON.stringify({ ...source, original: "short" })])
    assert.equal(parseDraft(bad, "old"), undefined);
});
test("a script can be rescued as plain text without offering an executable name", () => {
  assert.equal(copyName("파일.ts"), "파일.ts");
  assert.equal(copyName("example.sh"), "example.sh.txt");
  assert.equal(copyName("script.js"), "script.js.txt");
  assert.equal(copyName("notes.md"), "notes.md");
});
