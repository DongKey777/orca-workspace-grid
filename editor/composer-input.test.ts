import { assert, test } from "orca/testing";
import { recallItems, textWarning, TEXT_LIMIT } from "./composer-input";

test("text limits include the quoted prefix and never split the draft", () => {
  assert.equal(textWarning("가".repeat(TEXT_LIMIT)), "");
  assert.ok(textWarning("🙂".repeat(8000) + "끝").includes("16,000"));
  assert.ok(textWarning("> 인용문\n\n" + "가".repeat(TEXT_LIMIT)).includes("16,000"));
});

test("commands stay in Orca while ordinary paths and quoted commands remain messages", () => {
  for (const text of ["/clear", "/COMPACT  ", " /goal 새 목표", "/plan\n질문", "/permissions"])
    assert.ok(textWarning(text).includes("Orca"));
  for (const text of ["/tmp/file", "/new/path", "/clearer", "질문 /goal", "> /compact\n\n답장"])
    assert.equal(textWarning(text), "");
});

test("recall keeps the text of human prompts and skips adjacent repeats and unsafe fragments", () => {
  const user = { kind: "message", role: "user", text: "첫 문장" };
  assert.deepEqual(
    recallItems([
      user,
      { ...user, role: "assistant", text: "assistant" },
      { ...user, text: "첫 문장\n " },
      { ...user, text: "보이지 않는 나머지", shortened: true },
      { ...user, text: "자동화", recallable: false },
      { ...user, text: "질문", kind: "question" },
      { ...user, text: " ".repeat(TEXT_LIMIT + 5) },
      { ...user, text: "a".repeat(TEXT_LIMIT + 1) },
      { ...user, text: "> Replying to my earlier message:\n> 원본\n\n둘째\n문장" },
      { ...user, text: "사진 설명", images: [{ key: "photo", alt: "사진" }] },
      user,
    ]),
    ["첫 문장", "사진 설명", "둘째\n문장", "첫 문장"],
  );
});
