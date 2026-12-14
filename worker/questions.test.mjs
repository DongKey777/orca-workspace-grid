import { assert, test } from "orca/testing";
import { questionCard, questionReceipt } from "./questions.mjs";

const sessionId = "native_chat";
const title = "문서를 포함할까요?\n공개 범위를 선택하세요.";
const options = ["공개", "비공개"];
const choices = [{ title, options }];
const asyncCall = (questions = choices, callId = "ask-1") => ({
  type: "tool-call",
  name: "request_user_input_async",
  callId,
  input: { questions },
});
const item = (itemId, body) => ({ itemId, body, revision: 1 });
const message = (role, text, extra = {}) => ({
  kind: "message",
  role,
  blocks: [{ type: "text", text }],
  ...extra,
});
const blocking = () =>
  item("blocking", {
    kind: "question",
    question: "계속할까요?",
    options: [
      { id: "continue", label: "계속", description: "이어갑니다", preview: "선택 시 미리보기" },
    ],
    resolution: { state: "pending" },
  });
const target = { runtimeId: "host", sessionId, agent: "codex", worktreeId: "project" };

function fixture() {
  const body = message("assistant", "질문과 선택지 원문");
  body.blocks.push(asyncCall());
  const page = {
    sessionId,
    epoch: "first",
    fence: 3,
    queuedMessages: [],
    submissions: [],
    working: true,
    actionablePromptIds: [],
    items: [item("asked", body)],
  };
  return { page, read: () => questionCard(target, page) };
}

test("an assistant question exposes display labels and a stable key", () => {
  const { read } = fixture();
  const q = read();
  assert.deepEqual(q.questions, [
    {
      title,
      options: options.map((label) => ({ label })),
      multi: false,
      allowText: true,
      skippable: true,
    },
  ]);
  assert.equal(q.kind, "async");
  assert.match(q.key, /^[a-f0-9]{64}$/);
  assert.equal(read().key, q.key);
});

test("completed tool calls aggregate by call ID and ignore failed or external calls", () => {
  const { page, read } = fixture();
  page.items.push(
    item("failed", { kind: "tool-call", ...asyncCall(choices, "failed"), state: "failed" }),
    item("external", {
      kind: "tool-call",
      ...asyncCall(choices, "external"),
      mcpIdentity: { server: "test" },
    }),
    item("duplicate", { kind: "tool-call", ...asyncCall() }),
    item("second", {
      kind: "tool-call",
      name: "request_user_input_async",
      state: "completed",
      input: JSON.stringify({ questions: [{ title: "설명" }, { title: "추가" }] }),
    }),
  );
  assert.deepEqual(
    read().questions.map((row) => row.title),
    [title, "설명", "추가"],
  );
});

test("queued answers suppress cards until withdrawn, only delivered human replies clear asks", () => {
  const { read, page } = fixture();
  const q = read();
  const reply = message("user", "> 문서를 포함할까요? 공개 범위를 선택하세요.\n\n공개");
  page.queuedMessages = [{ messageId: "waiting", body: reply, state: "waiting", position: 0 }];
  assert.equal(read(), undefined);
  page.queuedMessages = [];
  page.items.push(item("mail", message("user", "status", { from: { kind: "agent" } })));
  assert.equal(read().key, q.key);
  page.items.push(item("orca:test", reply));
  page.submissions = [{ clientMessageId: "test", dispatchState: "pending" }];
  assert.equal(read(), undefined);
  page.submissions[0].dispatchState = "rejected";
  assert.equal(read().key, q.key);
  page.submissions[0].dispatchState = "accepted";
  assert.equal(read(), undefined);
});

test("an Orca dismissal hides that row and keeps subsequent questions", () => {
  const { page, read } = fixture();
  page.items.push({ body: { kind: "status", text: "Working" } });
  assert.equal(read().questions[0].title, title);
  page.items.push(item("newer", { kind: "tool-call", ...asyncCall([{ title: "다음" }], "new") }));
  page.asyncQuestionsSkippedThrough = "asked";
  assert.deepEqual(
    read().questions.map((q) => q.title),
    ["다음"],
  );
  page.asyncQuestionsSkippedThrough = "newer";
  assert.equal(read(), undefined);
});

test("a blocking group takes priority and leaves private input settings out of display data", () => {
  const { read, page } = fixture();
  const row = blocking();
  row.body.questions = [
    {
      id: " first ",
      header: "설정",
      question: "항목",
      options: [
        { label: "사과", id: "apple" },
        { label: "배", id: "pear" },
      ],
      multiSelect: true,
    },
    {
      id: "notes",
      question: "이유",
      options: [],
      freeTextQuestionId: "notes",
      freeTextInput: { initialValue: "private", placeholder: "memo" },
      skippable: true,
    },
  ];
  page.items.push(row);
  page.actionablePromptIds = [row.itemId];
  const q = read();
  assert.equal(q.kind, "blocking");
  assert.deepEqual(q.questions, [
    {
      header: "설정",
      title: "항목",
      options: [{ label: "사과" }, { label: "배" }],
      multi: true,
      allowText: false,
    },
    { title: "이유", options: [], multi: false, allowText: true, skippable: true },
  ]);
});

test("a single question shows option details and resolved labels in the transcript", () => {
  const { read, page } = fixture();
  const row = blocking();
  page.items = [row];
  page.actionablePromptIds = [row.itemId];
  const q = read();
  assert.deepEqual(q.questions[0].options, [
    { label: "계속", description: "이어갑니다", preview: "선택 시 미리보기" },
  ]);
  row.body.resolution = {
    state: "resolved",
    answers: [{ questionId: "q1", optionIds: ["continue"] }],
  };
  assert.equal(read(), undefined);
  assert.equal(questionReceipt(row.body), "계속");
});

test("a question key changes with the conversation, fence, revision or content", () => {
  const { page, read } = fixture();
  const { key } = read();
  assert.notEqual(questionCard({ ...target, worktreeId: "other" }, page).key, key);
  assert.notEqual(questionCard(target, { ...page, epoch: "next" }).key, key);
  assert.notEqual(questionCard(target, { ...page, fence: 4 }).key, key);
  page.items[0].revision++;
  const revised = read().key;
  assert.notEqual(revised, key);
  page.items[0].body.blocks[1].input = { questions: [{ title: "변경" }] };
  assert.notEqual(read().key, revised);
});

test("incomplete, interrupted, foreign and superseded questions stay hidden", () => {
  for (const change of [
    (page) => (page.sessionId = "foreign"),
    (page) => (page.fence = 0),
    (page) => (page.items[0].shortened = true),
    (page) => (page.items[0].agentId = "child"),
    (page) => page.items.push(item("done", message("user", "답변"))),
    (page) => page.items.push(item("done", { kind: "status", text: "Conversation interrupted" })),
    (page) => {
      page.items.push(
        item("request", { kind: "approval", title: "승인", resolution: { state: "pending" } }),
      );
      page.actionablePromptIds = ["request"];
    },
  ]) {
    const { page, read } = fixture();
    change(page);
    assert.equal(read(), undefined);
  }
});

test("a pending human reply is reflected while delivery is uncertain", () => {
  const { page, read } = fixture();
  page.items.push(item("orca:pending", message("user", "separate answer")));
  page.submissions = [{ clientMessageId: "pending", dispatchState: "pending" }];
  assert.equal(read().pending, true);
  page.submissions[0].dispatchState = "unknown";
  assert.equal(read().pending, true);
  page.working = false;
  assert.equal(read().pending, undefined);
  page.submissions[0].dispatchState = "accepted";
  assert.equal(read(), undefined);
});

test("invalid, truncated and oversized tool input cannot produce a partial question set", () => {
  const { page, read } = fixture();
  for (const input of [
    "{",
    { questions: [{ title: "ok" }, { title: " " }] },
    { questions: [{ title: "옵션", options: Array(65).fill("a") }] },
    { questions: Array(33).fill({ title: "제목" }) },
    { questions: [{ title: "한".repeat(45000) }] },
  ]) {
    page.items[0].body.blocks[1].input = input;
    assert.equal(read(), undefined);
  }
});
