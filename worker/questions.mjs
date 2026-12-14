import { createHash } from "node:crypto";

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validText = (value) => typeof value === "string" && !!value.trim() && !value.includes("\0");
const validID = (id) => validText(id) && id.length <= 1024;
const quote = (title) => "> " + title.replace(/[\r\n]+/g, " ") + "\n\n";

// Codex nonblocking asks are structured tool blocks inside assistant messages.
// A completed tool means the question was posted, not that somebody answered.
function asyncInput(block) {
  if (block.name !== "request_user_input_async" || block.state === "failed" || block.mcpIdentity)
    return;
  let input = block.input;
  if (typeof input === "string") {
    try {
      input = JSON.parse(input);
    } catch {
      return;
    }
  }
  if (!Array.isArray(input?.questions) || !input.questions.length) return;
  const questions = [];
  for (const q of input.questions) {
    const options = q?.options ?? [];
    if (
      !validText(q?.title) ||
      !Array.isArray(options) ||
      options.length > 64 ||
      !options.every(validText)
    )
      return;
    questions.push({
      title: q.title,
      options: options.map((label) => ({ label })),
      multi: false,
      allowText: true,
      skippable: true,
    });
  }
  return questions;
}

export function questionReceipt(body) {
  if (body.kind !== "question" || body.resolution?.state !== "resolved") return;
  const rows = body.questions ?? [{ ...body, id: body.freeTextQuestionId ?? "q1" }];
  return (body.resolution.answers ?? [])
    .flatMap((answer) => {
      const row = rows.find((q) => q.id === answer.questionId);
      if (!row) return [];
      return [
        ...(answer.optionIds ?? []).map(
          (id) => row.options?.find((option) => option.id === id)?.label,
        ),
        answer.other,
      ].filter(validText);
    })
    .join("\n");
}

function blocking(item) {
  const b = item.body;
  if (b.kind !== "question" || b.resolution?.state !== "pending") return;
  const rows = b.questions ?? [{ ...b, id: b.freeTextQuestionId ?? "q1", multiSelect: false }];
  if (!Array.isArray(rows) || !rows.length || rows.length > 4) return;
  const questions = [];
  const ids = new Set();
  for (const q of rows) {
    if (
      !validID(q?.id) ||
      ids.has(q.id) ||
      !validText(q.question) ||
      !Array.isArray(q.options) ||
      q.options.length > 64 ||
      (!q.options.length && !q.freeTextQuestionId)
    )
      return;
    ids.add(q.id);
    const options = [];
    const seen = new Set();
    for (const option of q.options) {
      if (!validID(option?.id) || seen.has(option.id) || !validText(option.label)) return;
      seen.add(option.id);
      options.push({
        label: option.label,
        ...(validText(option.description) ? { description: option.description } : {}),
        ...(validText(option.preview) ? { preview: option.preview } : {}),
      });
    }
    questions.push({
      title: q.question,
      options,
      multi: q.multiSelect === true,
      allowText: !!q.freeTextQuestionId,
      ...(q.skippable === true ? { skippable: true } : {}),
      ...(validText(q.header) ? { header: q.header } : {}),
    });
  }
  return questions;
}

function queuedText(body) {
  return (
    body?.blocks
      ?.filter((b) => b?.type === "text")
      .map((b) => b.text)
      .join("\n") ?? ""
  );
}

function waitingAsync(page) {
  const queued = (page.queuedMessages ?? []).map((row) => queuedText(row.body));
  const submissions = new Map(
    (page.submissions ?? []).map((s) => ["orca:" + encodeURIComponent(s.clientMessageId), s]),
  );
  const calls = new Set();
  let contributions = [];
  let answerPending = false;
  for (const item of page.items.slice(-200)) {
    if (item.agentId != null) continue;
    const b = item.body;
    if (b.kind === "message" && b.role === "user" && b.from?.kind !== "agent" && !b.command) {
      const send = submissions.get(item.itemId);
      if (returned(send, page.working)) continue;
      if (send?.dispatchState === "pending" || send?.dispatchState === "unknown") {
        queued.push(queuedText(b));
        if (contributions.length && !send.queuedMessageId) answerPending = true;
        continue;
      }
      contributions = [];
      answerPending = false;
      calls.clear();
    }
    if (
      (b.kind === "status" && b.text === "Conversation interrupted") ||
      (b.kind === "message" && b.role === "system" && queuedText(b) === "Conversation interrupted")
    ) {
      contributions = [];
      answerPending = false;
      calls.clear();
    }
    const blocks =
      b.kind === "tool-call" ? [b] : b.kind === "message" && b.role === "assistant" ? b.blocks : [];
    for (const block of blocks) {
      if ((block.type ?? block.kind) !== "tool-call") continue;
      const questions = asyncInput(block);
      if (!questions || (block.callId && calls.has(block.callId))) continue;
      if (block.callId) calls.add(block.callId);
      contributions.push({ item, questions, callId: block.callId });
      answerPending = false;
    }
    if (page.asyncQuestionsSkippedThrough && item.itemId === page.asyncQuestionsSkippedThrough)
      contributions = [];
  }
  return {
    answerPending,
    contributions: contributions.filter(
      ({ questions }) =>
        !questions.some((q) => {
          const prefix = quote(q.title);
          return queued.some((text) => text.startsWith(prefix) || text.includes("\n\n" + prefix));
        }),
    ),
  };
}

function returned(row, working) {
  return (
    row?.dispatchState === "rejected" ||
    !!row?.notAnswered ||
    (row?.dispatchState === "unknown" && working === false)
  );
}

export function questionCard(target, page) {
  if (
    !page?.epoch ||
    page.sessionId !== target.sessionId ||
    !Number.isSafeInteger(page.fence) ||
    page.fence < 1 ||
    !Array.isArray(page.actionablePromptIds) ||
    !Array.isArray(page.items)
  )
    return;
  const first = page.actionablePromptIds[0];
  const kind = first !== undefined ? "blocking" : "async";
  let contributions, answerPending;
  if (kind === "blocking") {
    const item = page.items.find((row) => row.itemId === first && row.agentId == null);
    const questions = item && blocking(item);
    if (!questions) return;
    contributions = [{ item, questions }];
  } else ({ contributions, answerPending } = waitingAsync(page));
  if (
    !contributions.length ||
    contributions.some(
      ({ item }) =>
        item.shortened ||
        !validText(item.itemId) ||
        !Number.isSafeInteger(item.revision) ||
        item.revision < 1,
    )
  )
    return;
  const questions = contributions.flatMap((c) => c.questions);
  if (questions.length > 32 || Buffer.byteLength(JSON.stringify(questions)) > 128 * 1024) return;
  const stamps = contributions.map(({ item, callId }) => [item.itemId, item.revision, callId]);
  const key = hash([
    target.runtimeId,
    target.sessionId,
    target.worktreeId,
    target.agent,
    page.epoch,
    page.fence,
    kind,
    stamps,
    questions,
  ]);
  return { key, kind, questions, ...(answerPending ? { pending: true } : {}) };
}
