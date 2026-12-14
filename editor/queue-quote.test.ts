import { assert, test } from "orca/testing";
import { queueContent } from "./queue";

test("a queued reply separates the full quote from the visible response", () => {
  const text =
    "> Replying to the earlier message from Codex:\r\n> 첫 줄\r\n>\r\n> 다음 줄\r\n\r\n내 답장";
  const card = queueContent({ id: "reply", text });
  assert.equal(card.text, "내 답장");
  assert.equal(card.quote?.label, "Codex");
  assert.equal(card.quote?.excerpt, "첫 줄\n\n다음 줄");
  const plain = queueContent({ id: "plain", text: "> 일반 인용문" });
  assert.equal(plain.text, "> 일반 인용문");
  assert.equal(plain.quote, null);
});

test("queued attachments keep names, image counts and a readable paste label", () => {
  const card = queueContent({
    id: "attachments",
    text: "",
    files: ["메모.txt", "안내.pdf"],
    imageRefs: [
      { key: "one", alt: "설계.png" },
      { key: "two", alt: "orca-paste-123-0.jpg" },
    ],
  });
  assert.equal(card.attachments, "메모.txt · 안내.pdf · 이미지 2개 · 설계.png · 붙여넣은 이미지");
  assert.equal(card.text, "");
  assert.equal(queueContent({ id: "no-refs", text: "", images: 3 }).attachments, "이미지 3개");
  assert.equal(queueContent({ id: "plain", text: "대기 중" }).attachments, "");
});

test("a queued message without displayable blocks still has a readable row", () => {
  assert.equal(queueContent({ id: "empty", text: "" }).text, "원본 채팅에서 메시지를 확인하세요.");
});
