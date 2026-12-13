import { assert, test } from "orca/testing";
import { createHash, randomUUID } from "node:crypto";
import { createQuestions } from "./questions.mjs";
import { createGrid } from "./grid.mjs";
import { fingerprint } from "./queue-model.mjs";
import { mergeEvent } from "./stream.mjs";

const id = "visible_chat";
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
function fixture(storage) {
  const h = createHash("sha256").update(sessionId).digest("hex");
  const leaf = [
    h.slice(0, 8),
    h.slice(8, 12),
    "4" + h.slice(13, 16),
    "a" + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-");
  const agent = {
    kind: "chat",
    agent: "codex",
    hostId: "local",
    orcaSessionId: id,
    worktreeId: "project",
    paneKey: "structured-agent-session-" + sessionId + ":" + leaf,
  };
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
  const writes = [];
  const state = {};
  const grid = createGrid(
    async ([verb]) => {
      assert.equal(verb, "list");
      return { agents: [agent], runtimeId: "host" };
    },
    async (host, method, params) => {
      assert.equal(host, "host");
      if (method === "agentSession.history") return { ok: true, page };
      writes.push({ method, params });
      if (state.timeout) throw Error("timeout");
      if (method === "agentSession.send")
        return {
          ok: true,
          value: state.receipt ?? {
            clientMessageId: "accepted",
            submission: { dispatchState: "pending" },
          },
        };
      if (method === "agentSession.skipAsyncQuestions") return { ok: true };
      if (method === "agentSession.respondToQuestion")
        return {
          ok: true,
          value: {
            itemId: params.itemId,
            revision: params.expectedRevision + 1,
            resolution: { state: "resolved" },
          },
        };
      throw Error("unexpected write");
    },
    { watch: () => state.live, reconcile: () => {} },
    undefined,
    undefined,
    storage,
  );
  const read = (fields = {}) => grid.read({ id, ...fields }, undefined, "panel");
  const answer = (key, answers = [{ selected: [1] }], nonce = randomUUID(), panel = "panel") =>
    grid.answer({ id, key, action: "answer", nonce, answers }, undefined, panel);
  const skip = (key) =>
    grid.answer({ id, key, action: "skip", nonce: randomUUID() }, undefined, "panel");
  return { state, grid, agent, page, writes, read, answer, skip };
}
test("Codex assistant message keeps its prose and exposes an async pick without sending a default", async () => {
  const { read, writes, answer } = fixture();
  const { question: q, entries, version } = await read();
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
  assert.equal(entries[0].text, "질문과 선택지 원문");
  assert.equal((await read({ ifVersion: version })).unchanged, true);
  assert.equal(writes.length, 0);
  assert.deepEqual(await answer(q.key), { accepted: true });
  assert.equal(writes.length, 1);
  const { method, params } = writes[0];
  assert.equal(method, "agentSession.send");
  const { envelope, ...fields } = params;
  assert.deepEqual(fields, {
    body: message("user", "> 문서를 포함할까요? 공개 범위를 선택하세요.\n\n비공개"),
  });
  assert.equal(envelope.expectedRuntimeFence, 3);
  assert.equal(envelope.payloadFingerprint, fingerprint(method, sessionId, fields));
  assert.match(envelope.clientOperationId, /^\d{13}-[a-f0-9]{32}$/);
  assert.equal((await read({ ifVersion: version })).question, undefined);
});

test("completed tool calls aggregate by call ID and quote only answered questions", async () => {
  const { read, page, answer, writes } = fixture();
  page.items.push(
    item("duplicate", { kind: "tool-call", ...asyncCall() }),
    item("second", {
      kind: "tool-call",
      name: "request_user_input_async",
      state: "completed",
      input: JSON.stringify({ questions: [{ title: "설명" }, { title: "추가" }] }),
    }),
  );
  const q = (await read()).question;
  assert.equal(q.questions.length, 3);
  await answer(q.key, [
    { selected: [0], other: "  확인  " },
    { selected: [] },
    { selected: [], other: "자유 입력" },
  ]);
  assert.equal(
    writes[0].params.body.blocks[0].text,
    "> 문서를 포함할까요? 공개 범위를 선택하세요.\n\n공개, 확인\n\n> 추가\n\n자유 입력",
  );
});

test("queued answers suppress cards until withdrawn, only delivered human replies clear asks", async () => {
  const { read, page } = fixture();
  const q = (await read()).question;
  const reply = message("user", "> 문서를 포함할까요? 공개 범위를 선택하세요.\n\n공개");
  page.queuedMessages = [{ messageId: "waiting", body: reply, state: "waiting", position: 0 }];
  assert.equal((await read()).question, undefined);
  page.queuedMessages = [];
  page.items.push(item("mail", message("user", "status", { from: { kind: "agent" } })));
  assert.equal((await read()).question.key, q.key);
  page.items.push(item("orca:test", reply));
  page.submissions = [{ clientMessageId: "test", dispatchState: "pending" }];
  assert.equal((await read()).question, undefined);
  page.submissions[0].dispatchState = "rejected";
  assert.equal((await read()).question.key, q.key);
  page.submissions[0].dispatchState = "accepted";
  assert.equal((await read()).question, undefined);
});

test("host skip covers the newest shown row only, surviving live refresh and allowing subsequent questions", async () => {
  const { read, page, writes, skip, state } = fixture();
  const q = (await read()).question;
  assert.deepEqual(await skip(q.key), { accepted: true });
  assert.deepEqual(writes, [
    { method: "agentSession.skipAsyncQuestions", params: { sessionId, itemId: "asked" } },
  ]);
  assert.equal((await read()).question, undefined);
  const next = item("newer", { kind: "tool-call", ...asyncCall([{ title: "다음" }], "new") });
  page.items.push(next);
  state.live = mergeEvent(null, {
    type: "snapshot",
    page,
    sessionId,
    asyncQuestionsSkippedThrough: "asked",
  });
  const latest = await read();
  assert.equal(latest.live, true);
  assert.deepEqual(
    latest.question.questions.map((q) => q.title),
    ["다음"],
  );
  state.live = mergeEvent(null, {
    type: "snapshot",
    page,
    sessionId,
    asyncQuestionsSkippedThrough: "newer",
  });
  assert.equal((await read()).question, undefined);
});

test("blocking group answers map selected indices to host IDs with the original revision and fingerprint", async () => {
  const { read, page, writes, answer, skip } = fixture();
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
    { id: "notes", question: "이유", options: [], freeTextQuestionId: "notes", multiSelect: false },
  ];
  page.items.push(row);
  page.actionablePromptIds = [row.itemId];
  const q = (await read()).question;
  assert.equal(q.kind, "blocking");
  assert.equal(q.questions[0].header, "설정");
  assert.equal(q.questions[1].allowText, true);
  await assert.rejects(skip(q.key));
  await assert.rejects(answer(q.key, [{ selected: [] }, { selected: [], other: "설명" }]));
  await answer(q.key, [{ selected: [1, 0] }, { selected: [], other: "설명" }]);
  assert.equal(writes.length, 1);
  const {
    method,
    params: { envelope, ...fields },
  } = writes[0];
  assert.equal(method, "agentSession.respondToQuestion");
  assert.deepEqual(fields, {
    itemId: "blocking",
    expectedRevision: 1,
    answers: [
      { questionId: " first ", optionIds: ["apple", "pear"] },
      { questionId: "notes", optionIds: [], other: "설명" },
    ],
  });
  assert.equal(
    envelope.payloadFingerprint,
    fingerprint("agentSession.respondTo:question", sessionId, fields),
  );
});

test("a lone structured question maps to q1 and forbids made-up answers", async () => {
  const { read, page, writes, answer } = fixture();
  const row = blocking();
  page.items = [row];
  page.actionablePromptIds = [row.itemId];
  const q = (await read()).question;
  assert.equal(q.questions[0].options[0].description, "이어갑니다");
  assert.equal(q.questions[0].options[0].preview, "선택 시 미리보기");
  for (const value of [
    { selected: [1] },
    { selected: [0, 0] },
    { selected: [], other: "yes" },
    { selected: [0], id: "hack" },
  ])
    await assert.rejects(answer(q.key, [value]));
  await answer(q.key, [{ selected: [0] }]);
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].params.answers, [{ questionId: "q1", optionIds: ["continue"] }]);
});

test("foreign, stale, revised, cancelled or superseded questions never receive a write", async () => {
  for (const mutate of [
    ({ page }) => page.fence++,
    ({ page }) => (page.epoch = "next"),
    ({ agent }) => (agent.worktreeId = "other"),
    ({ page }) => page.items[0].revision++,
    ({ page }) => (page.items[0].body.blocks[1].input = { questions: [{ title: "변경" }] }),
    ({ page }) => page.items.push(item("done", message("user", "답변"))),
    ({ page }) =>
      page.items.push(item("done", { kind: "status", text: "Conversation interrupted" })),
    ({ page }) => {
      page.items.push(
        item("request", { kind: "approval", title: "승인", resolution: { state: "pending" } }),
      );
      page.actionablePromptIds = ["request"];
    },
  ]) {
    const f = fixture(),
      q = (await f.read()).question;
    await assert.rejects(f.answer(q.key, undefined, randomUUID(), "other"));
    mutate(f);
    await assert.rejects(f.answer(q.key));
    assert.equal(f.writes.length, 0);
  }
});

test("nonce retry, simultaneous submissions and timeouts cannot duplicate a question answer", async () => {
  for (const timeout of [false, true]) {
    const { read, state, answer, writes } = fixture(),
      q = (await read()).question,
      nonce = randomUUID();
    state.timeout = timeout;
    const first = answer(q.key, undefined, nonce);
    const duplicate = answer(q.key, undefined, nonce);
    await assert.rejects(answer(q.key));
    const results = await Promise.allSettled([first, duplicate]);
    for (const result of results) assert.equal(result.status, timeout ? "rejected" : "fulfilled");
    await assert.rejects(answer(q.key));
    assert.equal((await read()).question?.key, timeout ? q.key : undefined);
    assert.equal(writes.length, 1);
  }
});

test("an outdated live frame cannot answer after another device responded, queued an answer, or changed the host fence", async () => {
  for (const mutate of [
    (page) => page.items.push(item("later", message("user", "답했습니다"))),
    (page) =>
      page.queuedMessages.push({
        body: message("user", "> 문서를 포함할까요? 공개 범위를 선택하세요.\n\n공개"),
      }),
    (page) => page.fence++,
    (page) => (page.actionablePromptIds = ["approval"]),
    (page) => (page.asyncQuestionsSkippedThrough = "asked"),
  ]) {
    const { page, state, read, answer, writes } = fixture();
    state.live = structuredClone(page);
    const live = await read();
    assert.equal(live.live, true);
    mutate(page);
    await assert.rejects(answer(live.question.key), { code: "conflict" });
    assert.equal(writes.length, 0);
  }
});

test("a streamed card can be displayed before durable history, but sends from a matching durable row only", async () => {
  const { page, state, read, answer, writes } = fixture();
  state.live = structuredClone(page);
  const [row] = page.items.splice(0);
  const q = (await read()).question;
  await assert.rejects(answer(q.key), { code: "conflict" });
  assert.equal(writes.length, 0);
  page.items.push(row);
  await answer(q.key);
  assert.equal(writes.length, 1);
});

test("dismissed async questions survive a worker restart without saving the text", async () => {
  let value;
  const storage = {
    async get() {
      return value;
    },
    async set(key, data) {
      value = data;
    },
  };
  const first = fixture(storage);
  const { question } = await first.read();
  await first.skip(question.key);
  assert.match(value, /^\["[a-f0-9]{64}"\]$/);
  const next = fixture(storage);
  assert.equal((await next.read()).question, undefined);
  next.page.epoch = "another";
  assert.equal((await next.read()).question.kind, "async");
});
test("resolved choices show the label and cannot be answered again", async () => {
  const { read, page } = fixture();
  const row = blocking();
  row.body.resolution = {
    state: "resolved",
    answers: [{ questionId: "q1", optionIds: ["continue"] }],
  };
  page.items = [row];
  const result = await read();
  assert.equal(result.question, undefined);
  assert.equal(result.entries[0].receipt, "계속");
});

test("only confirmed rejection or the end of an uncertain send restores the async answer", async () => {
  for (const state of ["rejected", "unknown"]) {
    const f = fixture();
    const q = (await f.read()).question;
    await f.answer(q.key);
    f.page.submissions = [{ clientMessageId: "accepted", dispatchState: "pending" }];
    assert.equal((await f.read()).question, undefined);
    f.page.submissions[0].dispatchState = state;
    if (state === "unknown") {
      assert.equal((await f.read()).question, undefined);
      f.page.working = false;
    }
    assert.equal((await f.read()).question.key, q.key);
    assert.equal(f.writes.length, 1);
    await f.answer(q.key);
    assert.equal(f.writes.length, 2);
  }
});

test("a lost response stays guarded during the turn and recovers after it ends", async () => {
  const f = fixture();
  const q = (await f.read()).question;
  f.state.timeout = true;
  await assert.rejects(f.answer(q.key));
  f.state.timeout = false;
  assert.equal((await f.read()).question.pending, true);
  await assert.rejects(f.answer(q.key));
  assert.equal(f.writes.length, 1);
  f.page.working = false;
  assert.equal((await f.read()).question.pending, undefined);
  await f.answer(q.key);
  assert.equal(f.writes.length, 2);
});
test("a queued answer returns on withdrawal but stays held after a successful handoff", async () => {
  for (const handoff of [false, true]) {
    const f = fixture();
    const key = (await f.read()).question.key;
    f.state.receipt = {
      clientMessageId: "queued",
      queued: { messageId: "queued", state: "waiting" },
    };
    await f.answer(key);
    f.page.queuedMessages = [
      {
        messageId: "queued",
        state: "waiting",
        position: 0,
        body: message("user", "> 문서를 포함할까요? 공개 범위를 선택하세요.\n\n공개"),
      },
    ];
    assert.equal((await f.read()).question, undefined);
    f.page.queuedMessages = [];
    if (handoff)
      f.page.submissions = [
        { clientMessageId: "new", queuedMessageId: "queued", dispatchState: "accepted" },
      ];
    assert.equal((await f.read()).question?.key, handoff ? undefined : key);
    assert.equal(f.writes.length, 1);
  }
});
test("a pending ordinary human message disables a second answer until delivery settles", async () => {
  const f = fixture();
  f.page.items.push(item("orca:pending", message("user", "separate answer")));
  f.page.submissions = [{ clientMessageId: "pending", dispatchState: "pending" }];
  const q = (await f.read()).question;
  assert.equal(q.pending, true);
  await assert.rejects(f.answer(q.key));
  f.page.submissions[0].dispatchState = "rejected";
  assert.equal((await f.read()).question.pending, undefined);
  await f.answer(q.key);
  assert.equal(f.writes.length, 1);
});

test("a short live snapshot and a 200-row validation tail agree on the same unanswered set", async () => {
  const f = fixture();
  f.page.items.push(
    ...Array.from({ length: 100 }, (_, i) => item("tick" + i, { kind: "status", text: "tick" })),
    item("next", { kind: "tool-call", ...asyncCall([{ title: "두 번째", options }], "second") }),
  );
  f.state.live = { ...f.page, hasOlder: true, items: f.page.items.slice(-100) };
  const q = (await f.read()).question;
  assert.deepEqual(
    q.questions.map((v) => v.title),
    [title, "두 번째"],
  );
  await f.answer(q.key, [{ selected: [] }, { selected: [1] }]);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].params.body.blocks[0].text, "> 두 번째\n\n비공개");
});

test("blocking free-text rules preserve optional whitespace and reject a fabricated upload", async () => {
  for (const other of ["", "  leading\n  "]) {
    const f = fixture(),
      row = blocking();
    row.body.options = [];
    row.body.freeTextQuestionId = "notes";
    row.body.freeTextInput = {
      allowEmpty: true,
      multiline: true,
      initialValue: "기본",
      placeholder: "메모",
      typedValue: true,
    };
    f.page.items = [row];
    f.page.actionablePromptIds = [row.itemId];
    const q = (await f.read()).question;
    assert.equal(q.questions[0].allowEmpty, true);
    assert.equal(q.questions[0].multiline, true);
    assert.equal(q.questions[0].initialValue, "기본");
    assert.equal(q.questions[0].placeholder, "메모");
    assert.equal(q.questions[0].allowFiles, undefined);
    await assert.rejects(f.answer(q.key, [{ selected: [], attachments: ["fake"] }]));
    await f.answer(q.key, [{ selected: [], other }]);
    assert.deepEqual(f.writes[0].params.answers, [{ questionId: "notes", optionIds: [], other }]);
  }
});

test("a file answer uses only verified attachments from the current session and panel", async () => {
  const f = fixture(),
    row = blocking();
  row.body.freeTextQuestionId = "answer";
  f.page.items = [row];
  f.page.actionablePromptIds = [row.itemId];
  const target = { runtimeId: "host", sessionId, agent: "codex", worktreeId: "project" };
  const calls = [];
  const service = createQuestions(
    async (_runtime, _method, params) => {
      calls.push(params);
      return {
        ok: true,
        value: { itemId: row.itemId, revision: 2, resolution: { state: "resolved" } },
      };
    },
    async () => target,
    async () => f.page,
    undefined,
    (owner, host, panel, parts) => {
      assert.equal(owner, id);
      assert.equal(host, target);
      assert.equal(panel, "panel");
      assert.deepEqual(parts, ["token"]);
      return [{ path: "/example/upload.txt" }];
    },
  );
  const q = await service.view(target, f.page);
  service.grant("panel", { id, question: q });
  await service.answer(
    {
      id,
      key: q.key,
      action: "answer",
      nonce: randomUUID(),
      answers: [{ selected: [], attachments: ["token"] }],
    },
    undefined,
    "panel",
  );
  assert.deepEqual(calls[0].answers, [
    { questionId: "answer", optionIds: [], attachments: ["/example/upload.txt"] },
  ]);
});
