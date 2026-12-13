import { assert, test } from "orca/testing";
import {
  documentLink,
  fileName,
  isMarkdown,
  isPreviewable,
  delimitedRows,
  notebookCells,
} from "./side-file";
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
test("links and inline images never inherit the changed-file origin", () => {
  const parent = { ...source, href: "/other/면접 자료/초안.md", fromChange: true as const };
  for (const [href, resolved] of [
    ["sample.png", "/other/면접 자료/sample.png"],
    ["../guide.md", "/other/guide.md"],
    ["/other/면접 자료/초안.md", parent.href],
    ["file:///other/notes.md", "file:///other/notes.md"],
  ]) {
    assert.deepEqual(documentLink(parent, "면접 자료/초안.md", href), {
      id: parent.id,
      scope: parent.scope,
      href: resolved,
    });
  }
  assert.equal(documentLink(parent, "면접 자료/초안.md", "../../secret.md"), undefined);
});

test("preview titles keep names and strip navigation suffixes", () => {
  assert.equal(fileName({ ...source, href: "./example%20name.ts:7:4" }), "example name.ts");
  assert.equal(fileName({ ...source, href: "file:///example/한글.md#L3C2" }), "한글.md");
  assert.ok(isMarkdown("README.MD"));
  assert.equal(isMarkdown("example.ts"), false);
});

test("CSV and TSV previews preserve literal values, escaped quotes, quoted line breaks and trailing empty cells", () => {
  assert.deepEqual(delimitedRows('key,value,other\r\n"1,2","한글\r\n""A""",\r\n', ","), {
    rows: [
      ["key", "value", "other"],
      ["1,2", '한글\n"A"', ""],
    ],
    clipped: false,
  });
  assert.deepEqual(delimitedRows('a\tb\n\t"1\t2"', "\t")?.rows, [
    ["a", "b"],
    ["", "1\t2"],
  ]);
  assert.deepEqual(delimitedRows("=1+1,<script>test</script>", ",")?.rows, [
    ["=1+1", "<script>test</script>"],
  ]);
  assert.equal(delimitedRows('"unclosed', ","), null);
  assert.equal(delimitedRows('"invalid"text,2', ","), null);
});

test("side preview types and bounded table output", () => {
  for (const filename of ["x.md", "x.CSV", "docs/a.tsv", "images/a.svg", "notes.ipynb"])
    assert.equal(isPreviewable(filename), true);
  assert.equal(isPreviewable("x.ts"), false);
  assert.equal(delimitedRows("\n".repeat(1001), ",")?.rows.length, 1000);
  assert.equal(delimitedRows("\n".repeat(1001), ",")?.clipped, true);
  assert.equal(delimitedRows(",".repeat(100), ",")?.rows[0].length, 100);
  assert.equal(delimitedRows(",".repeat(100), ",")?.clipped, true);
});

test("notebook preview shows saved sources and plain text, omits active outputs", () => {
  const raw = {
    nbformat: 4,
    cells: [
      { cell_type: "markdown", source: ["# 제목\n", "글"] },
      {
        cell_type: "code",
        source: "print(2)",
        execution_count: 12,
        outputs: [
          { data: { "text/html": "<img src=x>", "text/plain": ["2\n"] } },
          { data: { "application/javascript": "alert(1)" } },
        ],
      },
    ],
  };
  const result = notebookCells(JSON.stringify(raw));
  assert.equal(result?.cells[0].source, "# 제목\n글");
  assert.equal(result?.cells[1].execution, "12");
  assert.equal(result?.cells[1].outputs[0], "2\n");
  assert.ok(!/alert|img/.test(JSON.stringify(result)));
  assert.equal(notebookCells("invalid"), undefined);
  assert.equal(notebookCells('{"nbformat":3,"cells":[]}'), undefined);
  const many = notebookCells(JSON.stringify({ nbformat: 4, cells: Array(201).fill(raw.cells[0]) }));
  assert.equal(many?.clipped, true);
  assert.equal(many?.cells.length, 200);
});
