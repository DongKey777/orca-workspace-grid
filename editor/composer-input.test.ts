import { assert, test } from "orca/testing";
import { recallItems, shouldAttachText, TEXT_LIMIT } from "./composer-input";

test("pastes follow both Orca's UTF-8 threshold and the composer's remaining capacity", () => {
  assert.equal(shouldAttachText("", TEXT_LIMIT), false);
  assert.equal(shouldAttachText("a".repeat(TEXT_LIMIT), 0), false);
  assert.equal(shouldAttachText("a".repeat(TEXT_LIMIT), 1), true);
  assert.equal(shouldAttachText("가".repeat(10922) + "a", 0), false);
  assert.equal(shouldAttachText("가".repeat(10922) + "ab", 0), true);
  assert.equal(shouldAttachText("🙂".repeat(8000), 0), false);
  assert.equal(shouldAttachText("🙂".repeat(8001), 0), true);
  assert.equal(shouldAttachText("a".repeat(40000), 0), true);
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
