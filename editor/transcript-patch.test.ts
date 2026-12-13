import { assert, test } from "orca/testing";
import { patchFor } from "./transcript-patch";

const files = (...paths: string[]) => paths.map((path) => ({ path, deleted: false }));
const fixture = (output: string, ...paths: string[]) => ({
  name: "Diff",
  changed: files(...paths),
  output,
});

test("single-file hunks preserve content beginning with repeated signs and omit file headers", () => {
  const input = fixture(
    "--- a/a.ts\r\n+++ b/a.ts\r\n@@ -1,2 +1,3 @@\r\n--- literal\r\n+++ literal\r\n+한글\r\n keep\r\n\\ No newline at end of file\r\n",
    "a.ts",
  );
  assert.deepEqual(patchFor(input, "a.ts"), {
    text: "@@ -1,2 +1,3 @@\n--- literal\n+++ literal\n+한글\n keep\n\\ No newline at end of file",
    added: 2,
    removed: 1,
    partial: false,
  });
  assert.equal(patchFor(input, "not-a.ts"), undefined);
});
test("multi-file patches never count lines from another file, even on deletion and rename", () => {
  const edit = fixture(
    [
      "diff --git a/old.md b/new.md",
      "--- a/old.md",
      "+++ b/new.md",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "diff --git a/sub/two words b/sub/two words",
      "--- a/sub/two words",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-one",
      "-two",
      "diff --git a/a.ts b/a.ts",
      "--- /dev/null",
      "+++ b/a.ts",
      "@@ -0,0 +1 @@",
      "+start",
    ].join("\n"),
    "old.md",
    "sub/two words",
    "a.ts",
  );
  assert.deepEqual(patchFor(edit, "old.md"), {
    text: "@@ -1 +1 @@\n-old\n+new",
    added: 1,
    removed: 1,
    partial: false,
  });
  assert.deepEqual(patchFor(edit, "sub/two words"), {
    text: "@@ -1,2 +0,0 @@\n-one\n-two",
    added: 0,
    removed: 2,
    partial: false,
  });
  assert.deepEqual(patchFor(edit, "a.ts"), {
    text: "@@ -0,0 +1 @@\n+start",
    added: 1,
    removed: 0,
    partial: false,
  });
});
test("headerless multiple changes and arbitrary tool output do not imply a file mapping", () => {
  const noPath = fixture("@@\n-a\n+b\n@@\n-c\n+d", "x", "y");
  assert.equal(patchFor(noPath, "x"), undefined);
  assert.equal(patchFor(fixture("file contents\n+not a patch", "x"), "x"), undefined);
  assert.equal(patchFor({ ...fixture("@@\n+a", "x"), name: "shell" }, "x"), undefined);
  assert.equal(patchFor(fixture("--- a/y\n+++ b/y\n@@\n+a", "x"), "x"), undefined);
});
test("a partial tool result cannot look like complete line counts", () => {
  const input = fixture("@@\n-a\n+b\n", "x");
  assert.equal(patchFor({ ...input, hostTruncated: true }, "x")?.partial, true);
  assert.equal(patchFor({ ...input, shortened: true }, "x")?.partial, true);
  assert.equal(patchFor(fixture("@@\n" + "+a\n".repeat(2500), "x"), "x")?.partial, true);
});
test("Edit and MultiEdit compare old and new snippets without counting shared context", () => {
  const edit = {
    name: "Edit",
    detail: JSON.stringify({
      file_path: "file",
      old_string: "same\nx\nkeep\ny\nend",
      new_string: "same\na\nkeep\nb\nend",
    }),
  };
  assert.deepEqual(patchFor(edit, "file"), {
    text: " same\n-x\n+a\n keep\n-y\n+b\n end",
    added: 2,
    removed: 2,
    partial: false,
  });
  assert.equal(patchFor(edit, "other"), undefined);
  const multi = {
    name: "MultiEdit",
    detail: JSON.stringify({
      path: "a",
      edits: [
        { oldString: "one", newString: "" },
        { old_string: "", new_string: "two\nthree" },
      ],
    }),
  };
  assert.deepEqual(patchFor(multi, "a"), {
    text: "-one\n@@\n+two\n+three",
    added: 2,
    removed: 1,
    partial: false,
  });
});
test("Write covers actual whole-file content and ignores invalid or incomplete tool JSON", () => {
  const entry = {
    name: "Write",
    detail: JSON.stringify({ file_path: "a", content: "한글\n다음\n" }),
  };
  assert.deepEqual(patchFor(entry, "a"), {
    text: "+한글\n+다음",
    added: 2,
    removed: 0,
    partial: false,
  });
  assert.equal(patchFor({ ...entry, detail: entry.detail.slice(0, -1) }, "a"), undefined);
  assert.equal(
    patchFor({ name: "Edit", detail: JSON.stringify({ file_path: "a", old_string: "a" }) }, "a"),
    undefined,
  );
});
