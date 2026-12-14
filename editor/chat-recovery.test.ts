import { assert, test } from "orca/testing";
import { parseChatDraft } from "./chat-recovery";
import { canSendDraft } from "./drafts";

test("recovery only accepts a draft body, quote and cursor, never a saved owner", () => {
  const reply = { author: "assistant", text: "보낸 내용" };
  const draft = parseChatDraft(
    JSON.stringify({ text: "답장", reply, position: [1, 2], scope: "other", uncertain: true }),
  );
  assert.deepEqual(draft, { text: "답장", reply, position: [1, 2], uncertain: true });
  assert.equal(canSendDraft(draft), false);
});

test("old pasted files become visible text, guarded until the recovered draft is reviewed", () => {
  const pasted = ["앞부분\n", "가".repeat(40000) + "끝"];
  const draft = parseChatDraft(JSON.stringify({ text: "기존 초안", pasted }));
  assert.equal(draft.text, "기존 초안\n\n앞부분\n\n\n" + pasted[1]);
  assert.equal(canSendDraft(draft), false);
  assert.deepEqual(parseChatDraft(JSON.stringify(draft)), draft);
  const binary = parseChatDraft(JSON.stringify({ text: "첨부 확인", reattach: true }));
  assert.deepEqual(binary, { text: "첨부 확인", reviewAttachments: true });
  assert.equal(canSendDraft(binary), false);
});
