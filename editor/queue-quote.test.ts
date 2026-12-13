import { assert, test } from "orca/testing";
import { queuedDraft } from "./queue";

test("queued edit shows only the response and retains its multiline quote exactly once", () => {
  const prefix = "> Replying to the earlier message from Codex:\n> 첫 줄\n>\n> 다음 줄\n\n";
  const draft = queuedDraft(prefix + "내 답장");
  assert.equal(draft.value, "내 답장");
  assert.equal(draft.quote?.excerpt, "첫 줄\n\n다음 줄");
  assert.equal(draft.serialize("새 답장"), prefix + "새 답장");
});

test("attachment-only edits preserve CRLF and untouched messages retain the original text", () => {
  const text = "> Replying to my earlier message:\r\n> 인용\r\n\r\n첫 줄\r\n다음 줄";
  const draft = queuedDraft(text);
  assert.equal(draft.value, "첫 줄\n다음 줄");
  assert.equal(draft.serialize(draft.value), text);
  const normal = queuedDraft("> 인용만 있는 일반 메시지");
  assert.equal(normal.quote, null);
  assert.equal(normal.serialize("한 줄"), "한 줄");
});
