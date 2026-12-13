import { assert, test } from "orca/testing";
import { formatFile, splitFiles } from "./file-refs.mjs";
import { stripSentImagePromptMarkers } from "./image-markers.mjs";

const dir = "/app/agent-session-attachments/2af2b111-1a90-47d1-8623-75040d70c478/";
const first = "@" + dir + "report.csv";
const second = '@"/my path' + dir + '파일 테스트.txt"';

test("native quoting and exact original mentions survive an edit", () => {
  for (const [name, mention] of [
    ["report.csv", first],
    ["a@b.txt", '@"' + dir + 'a@b.txt"'],
    ['file "quoted".txt', "@'" + dir + 'file "quoted".txt' + "'"],
    ["a \"b\" and 'c'.txt", '@"' + dir + 'a \\"b\\" and \'c\'.txt"'],
  ]) {
    assert.equal(formatFile(dir + name), mention);
    assert.deepEqual(splitFiles(mention), { text: "", files: [{ name, mention }] });
  }
});

test("a trailing upload line keeps ordinary mentions and multiple file order", () => {
  const text = "메모 @someone\r\n두 번째 줄";
  const raw = text + "\r\n" + first + " [Image #1] " + second;
  assert.deepEqual(splitFiles(stripSentImagePromptMarkers(raw, 1)), {
    text,
    files: [
      { name: "report.csv", mention: first },
      { name: "파일 테스트.txt", mention: second },
    ],
  });
});

test("a leading image keeps files next to it discoverable without stripping code indentation", () => {
  const text = stripSentImagePromptMarkers("본문\n[Image #1] " + first, 1);
  assert.deepEqual(splitFiles(text, 1), {
    text: "본문",
    files: [{ name: "report.csv", mention: first }],
  });
  assert.deepEqual(splitFiles(text), { text, files: [] });
});

test("prose, code, uncommitted files and unknown syntax stay in the message", () => {
  for (const text of [
    "",
    "@teammate",
    "see " + first,
    first + " more",
    "@" + dir + ".upload.part",
    first + " @person",
    first + "\nmessage",
    "    " + first,
    "@" + dir + "a/b",
    "@" + dir + "..",
    "@" + dir + "../a",
    "@../" + dir + "name",
    "@" + dir + "name with spaces",
    first.replace("2af2", "zzzz"),
    second.slice(0, -1),
    '@"/path/outside.txt"',
    "```txt\n" + first,
    "~~~\n" + first,
    "`" + first + "`",
    "```\n" + first + "\n```",
  ])
    assert.deepEqual(splitFiles(text), { text, files: [] });
});
