import { assert, test } from "orca/testing";
import { choiceLabel, questionHint } from "./questions";

test("a recommendation badge replaces only a trailing recommendation marker", () => {
  assert.deepEqual(choiceLabel("문서 (Recommended)"), { shown: "문서", recommended: true });
  assert.deepEqual(choiceLabel("PC (recommended) only"), {
    shown: "PC (recommended) only",
    recommended: false,
  });
  assert.deepEqual(choiceLabel("(Recommended)"), { shown: "(Recommended)", recommended: false });
});

test("a question describes the choices available in the original chat", () => {
  const question = {
    title: "어느 문서를 공유할까요?",
    header: "공유 범위",
    options: [{ label: "기획서" }, { label: "검토 기록" }],
    multi: true,
    allowText: true,
    skippable: true,
  };
  assert.equal(questionHint(question), "공유 범위 · 복수 선택 · 직접 입력 가능 · 건너뛰기 가능");
  assert.equal(
    questionHint({ title: "제목을 적어 주세요.", options: [], multi: false, allowText: true }),
    "직접 입력",
  );
  assert.equal(
    questionHint({ title: "보낼까요?", options: [{ label: "예" }], multi: false, allowText: false }),
    "",
  );
});
