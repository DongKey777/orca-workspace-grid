import { assert, test } from "orca/testing";
import { createDraftStore, hasDraft, canSendDraft } from "./drafts";

test("a new conversation in the same tab never inherits a draft, reply or reading position", () => {
  const select = createDraftStore();
  const first = select("tab", "before");
  first.text = "보내지 않은 질문";
  first.reply = { author: "assistant", text: "첫 번째 답변" };
  first.position = [2, 3];
  first.scroll = { top: 400, following: false };
  first.uncertain = true;
  const next = select("tab", "after");
  assert.deepEqual(next, { scope: "after", text: "" });
  assert.equal(select("tab"), next);
  assert.equal(hasDraft(select("other-tab", "before")), false);
  assert.equal(select("tab", "before"), first);
  assert.deepEqual(first.position, [2, 3]);
});

test("temporary fallback history cannot redirect a draft to a different conversation", () => {
  const select = createDraftStore();
  const original = select("tab", "local");
  original.text = "유지";
  assert.equal(canSendDraft(original, "local"), true);
  assert.equal(select("tab"), original);
  assert.equal(canSendDraft(select("tab")), false);
  assert.equal(canSendDraft(original, "new"), false);
  assert.equal(select("tab", "local").text, "유지");
  original.reply = { author: "user", text: "인용문" };
  assert.equal(canSendDraft(original, "local"), true);
  const cli = select("cli-only");
  cli.text = "질문";
  assert.equal(canSendDraft(cli), true);
});

test("a quote, an unconfirmed send or a restored attachment cannot submit on its own", () => {
  const draft = createDraftStore()("tab");
  draft.reply = { author: "user", text: "인용문" };
  for (const body of ["", "  ", "\n"]) {
    draft.text = body;
    assert.equal(canSendDraft(draft), false);
  }
  draft.text = "답장";
  assert.equal(canSendDraft(draft), true);
  assert.equal(canSendDraft({ ...draft, uncertain: true }), false);
  assert.equal(canSendDraft({ ...draft, reviewAttachments: true }), false);
});
