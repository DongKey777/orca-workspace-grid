import { assert, test } from "orca/testing";
import { documentLink, fileName, isMarkdown } from "./side-file";
const source = { id: "test_chat", scope: "example", href: "docs/files.md" };
test("resolve links from the open document within the original worktree", () => {
  assert.deepEqual(documentLink(source, "docs/files.md", "../README.md#L3"), {
    ...source,
    href: "README.md#L3",
  });
  assert.deepEqual(documentLink(source, "한글 문서/files.md", "pic.png"), {
    ...source,
    href: encodeURIComponent("한글 문서") + "/pic.png",
  });
  assert.deepEqual(documentLink(source, "docs/files.md", "src/example.ts:3"), {
    ...source,
    href: "docs/src/example.ts:3",
  });
  for (const bad of [
    "../../other.md",
    "../%2e%2e/unsafe.txt",
    "../file:///other.txt",
    "../https://site.test",
    ".././/server/a.md",
  ])
    assert.equal(documentLink(source, "docs/files.md", bad), undefined);
  assert.equal(documentLink({ key: "stored", name: "docs.md" }, "docs.md", "other.txt"), undefined);
});
test("preview titles keep names and strip navigation suffixes", () => {
  assert.equal(fileName({ ...source, href: "./example%20name.ts:7:4" }), "example name.ts");
  assert.equal(fileName({ ...source, href: "file:///example/한글.md#L3C2" }), "한글.md");
  assert.ok(isMarkdown("README.MD"));
  assert.equal(isMarkdown("example.ts"), false);
});
