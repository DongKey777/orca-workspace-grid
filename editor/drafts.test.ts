import { assert, test } from "orca/testing";
import { createDraftStore, hasDraft, sendRoute } from "./drafts";

test("a new conversation in the same tab never inherits a draft, attachment or reading position", () => {
  const select = createDraftStore();
  const first = select("tab", "before");
  first.text = "보내지 않은 질문";
  first.files = [{ kind: "stored", index: 0, name: "example.txt" }];
  first.reply = { author: "assistant", text: "첫 번째 답변" };
  first.position = [2, 3];
  first.scroll = { top: 400, following: false };
  first.uncertain = true;
  const next = select("tab", "after");
  assert.deepEqual(next, { scope: "after", text: "", files: [] });
  assert.equal(select("tab"), next);
  assert.equal(hasDraft(select("other-tab", "before")), false);
  assert.equal(select("tab", "before"), first);
  assert.equal(first.files[0].kind, "stored");
  assert.deepEqual(first.position, [2, 3]);
});

test("a temporary CLI fallback keeps the native draft but cannot redirect it through the CLI", () => {
  const select = createDraftStore();
  const original = select("tab", "local");
  original.text = "유지";
  assert.equal(sendRoute(original, "checked"), "native");
  assert.equal(select("tab"), original);
  assert.equal(sendRoute(select("tab")), "blocked");
  assert.equal(select("tab", "local").text, "유지");
  assert.equal(sendRoute(select("tab", "local"), "refreshed"), "native");
  assert.equal(sendRoute(select("cli-only")), "cli");
});

test("only a standalone /compact without quotes or files keeps command semantics", () => {
  const draft = createDraftStore()("tab", "scope");
  for (const text of ["/compact", "/COMPACT  ", "/Compact\n"]) {
    draft.text = text;
    assert.equal(sendRoute(draft, "key"), "cli");
  }
  for (const text of ["/compact 설명", " /compact", "질문", "/compact\n질문"]) {
    draft.text = text;
    assert.equal(sendRoute(draft, "key"), "native");
  }
  draft.text = "/compact";
  draft.reply = { author: "user", text: "인용문" };
  assert.equal(sendRoute(draft, "key"), "native");
  assert.equal(sendRoute(draft), "blocked");
  draft.reply = undefined;
  draft.files = [{ kind: "stored", index: 0, name: "file.txt" }];
  assert.equal(sendRoute(draft, "key"), "native");
  assert.equal(sendRoute(draft), "blocked");
});
