import { test, assert } from "orca/testing";
import { fileHref, openFileError } from "./file-links";

test("markdown, code and prose keep local references with line positions", () => {
  for (const raw of [
    "file:///project/한글%20문서.md#L2C3",
    "file:///src/%ED%95%9C%23.ts#L12C4",
    "docs/a%3Fb.md",
    "./src/main.ts:8:4",
    "~/notes.md",
    "src/(main)/app.tsx",
    "README.md:3",
    "Dockerfile:7",
    "LICENSE",
    "docs/a.md#L1-L2",
  ]) {
    for (const kind of ["code", "link", "prose"] as const) assert.equal(fileHref(raw, kind), raw);
  }
  assert.equal(fileHref("docs/how to use.md", "link"), "docs/how to use.md");
  assert.equal(fileHref("docs/special", "tool"), "docs/special");
  for (const raw of ["v1.2.3", "console.log", "npm run test", "github.com", "foo.bar"])
    assert.equal(fileHref(raw, "code"), undefined);
});

test("unsafe and ambiguous links stay inert in the editor", () => {
  for (const raw of [
    "file://host/test.txt",
    "//host/x.ts",
    "http://site.test/a.md",
    "data:text/plain,README.md",
    "javascript:alert(1)",
    "orca://pair",
    "x/../a.ts",
    "src/%2e%2e/secret.txt",
    "a%00.md",
    "bad\\a.md",
    "path/file.ts:0",
    "a.md#L0",
    "a.md?query",
    "a.md#section",
    "/agent-session-attachments/example/doc.md",
    "/a/",
    "docs/./../a.md",
  ]) {
    for (const kind of ["code", "link", "prose", "tool"] as const)
      assert.equal(fileHref(raw, kind), undefined, raw);
  }
  assert.match(openFileError({ code: "not_permitted", message: "file_outside" }), /작업 공간/);
  assert.match(
    openFileError({ code: "not_permitted", message: "file_unregistered" }),
    /작업 공간에 추가/,
  );
  assert.match(openFileError({ code: "action_failed", message: "file_missing" }), /찾을 수/);
});

test("file errors distinguish a busy or disconnected host from an unsupported path", () => {
  assert.match(openFileError({ code: "rate_limited" }), /요청/);
  assert.match(openFileError({ code: "timeout" }), /시간/);
  assert.match(openFileError({ code: "unavailable" }), /연결/);
});
