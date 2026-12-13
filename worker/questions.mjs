import { createHash } from "node:crypto";
import { fingerprint } from "./queue-model.mjs";

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const validText = (value) => typeof value === "string" && !!value.trim() && !value.includes("\0");
const validID = (id) => validText(id) && id.length <= 1024;
const quote = (title) => "> " + title.replace(/[\r\n]+/g, " ") + "\n\n";

function refuse(code = "invalid_params") {
  throw Object.assign(new Error(code), { code });
}

function remember(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 512) map.delete(map.keys().next().value);
}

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
    const input = q.freeTextQuestionId && q.freeTextInput;
    questions.push({
      title: q.question,
      ...(input?.allowEmpty === true ? { allowEmpty: true } : {}),
      ...(input?.multiline === true ? { multiline: true } : {}),
      ...(validText(input?.placeholder) ? { placeholder: input.placeholder } : {}),
      ...(validText(input?.initialValue) ? { initialValue: input.initialValue } : {}),
      ...(q.freeTextQuestionId && !input?.typedValue ? { allowFiles: true } : {}),
      options,
      multi: q.multiSelect === true,
      allowText: !!q.freeTextQuestionId,
      ...(q.skippable === true ? { skippable: true } : {}),
      ...(validText(q.header) ? { header: q.header } : {}),
    });
  }
  return { rows, questions };
}

function queuedText(body) {
  return (
    body?.blocks
      ?.filter((b) => b?.type === "text")
      .map((b) => b.text)
      .join("\n") ?? ""
  );
}

function waitingAsync(page, skipped) {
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
    if (
      item.itemId === page.asyncQuestionsSkippedThrough ||
      (skipped.size &&
        contributions.length &&
        skipped.has(hash([page.sessionId, page.epoch, item.itemId])))
    )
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

function current(target, page, skipped) {
  if (
    !page?.epoch ||
    page.sessionId !== target.sessionId ||
    !Number.isSafeInteger(page.fence) ||
    page.fence < 1 ||
    !Array.isArray(page.actionablePromptIds) ||
    !Array.isArray(page.items)
  )
    return;
  const scope = hash([
    target.runtimeId,
    target.sessionId,
    target.worktreeId,
    target.agent,
    page.epoch,
  ]);
  const first = page.actionablePromptIds[0];
  let contributions, rows, answerPending;
  if (first !== undefined) {
    // An approval is never an answerable question, even if its title looks like one.
    const item = page.items.find((row) => row.itemId === first && row.agentId == null);
    const prompt = item && blocking(item);
    if (!prompt) return;
    rows = prompt.rows;
    contributions = [{ item, questions: prompt.questions }];
  } else ({ contributions, answerPending } = waitingAsync(page, skipped));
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
  const kind = rows ? "blocking" : "async";
  const questions = contributions.flatMap((c) => c.questions);
  if (questions.length > 32 || Buffer.byteLength(JSON.stringify(questions)) > 128 * 1024) return;
  const stamps = contributions.map(({ item, callId }) => [item.itemId, item.revision, callId]);
  // Fencing invalidates a stale write, but a reconnect cannot authorize a second delivery.
  const occurrence = hash([scope, kind, stamps, rows ?? questions]);
  const key = hash([occurrence, page.fence]);
  return {
    occurrence,
    card: { key, kind, questions, ...(answerPending ? { pending: true } : {}) },
    rows,
    item: contributions.at(-1).item,
  };
}

function answerFields(prompt, answers, resolveFiles) {
  const {
    item,
    rows,
    card: { questions },
  } = prompt;
  if (!Array.isArray(answers) || answers.length !== questions.length) refuse();
  let answered = false;
  const result = questions.map((q, i) => {
    const value = answers[i],
      picks = value?.selected;
    if (
      !Array.isArray(picks) ||
      Object.keys(value).some((k) => !["selected", "other", "attachments"].includes(k)) ||
      (!q.multi && picks.length > 1) ||
      picks.some((n) => !Number.isInteger(n) || n < 0 || n >= q.options.length) ||
      new Set(picks).size !== picks.length ||
      (value.other !== undefined && (typeof value.other !== "string" || value.other.includes("\0")))
    )
      refuse();
    const selected = [...picks].sort((a, b) => a - b);
    const other = q.allowEmpty ? value.other : value.other?.trim();
    const typed = other !== undefined && (!!other || q.allowEmpty);
    if (typed && (!q.allowText || (rows && !q.multi && selected.length))) refuse();
    let attachments;
    if (value.attachments !== undefined) {
      const tokens = value.attachments;
      if (
        !q.allowFiles ||
        !Array.isArray(tokens) ||
        !tokens.length ||
        tokens.length > 10 ||
        !tokens.every(validID) ||
        new Set(tokens).size !== tokens.length ||
        !resolveFiles
      )
        refuse();
      attachments = resolveFiles(tokens).map((file) => file.path);
    }
    if (!typed && !selected.length && !attachments && !q.skippable) refuse();
    if (typed || selected.length || attachments) answered = true;
    if (rows) {
      const row = rows[i];
      return {
        questionId: row.id,
        optionIds: selected.map((index) => row.options[index].id),
        ...(typed ? { other } : {}),
        ...(attachments ? { attachments } : {}),
      };
    }
    const labels = selected.map((index) => q.options[index].label);
    if (other) labels.push(other);
    return labels.length ? quote(q.title) + labels.join(", ") : "";
  });
  if (!answered) refuse();
  if (rows) return { itemId: item.itemId, expectedRevision: item.revision, answers: result };
  const text = result.filter(Boolean).join("\n\n");
  if (Buffer.byteLength(text) > 128 * 1024) refuse("too_large");
  // Omitting queue-if-active steers a Codex answer into the running turn.
  return { body: { kind: "message", role: "user", blocks: [{ type: "text", text }] } };
}

export function createQuestions(call, targetFor, tail, storage, resolveUploads) {
  const storageKey = "grid.questions.dismissed.v1";
  const skipped = new Map(),
    settled = new Map(),
    grants = new Map(),
    attempts = new Map(),
    pending = new Set();
  // Only opaque row digests survive a restart. Never persist question or answer text.
  const ready = storage
    ?.get(storageKey)
    .then((saved) => {
      if (typeof saved !== "string") return;
      const values = JSON.parse(saved);
      if (Array.isArray(values))
        for (const value of values.slice(-128))
          if (typeof value === "string" && /^[a-f0-9]{64}$/.test(value)) skipped.set(value, true);
    })
    .catch(() => {});
  let persisting = Promise.resolve();
  const slot = (caller, id) => JSON.stringify([caller, id]);
  // The host may return a queued answer under a new ID when it hands it over.
  // A late rejection restores the form; an unconfirmed write never auto-replays.
  function release(prompt, page) {
    const previous = settled.get(prompt.occurrence);
    if (!previous) return true;
    if (previous.permanent || previous.inFlight) return false;
    const id = previous.clientMessageId;
    const submission = page.submissions?.findLast(
      (s) => s.clientMessageId === id || s.queuedMessageId === id,
    );
    const queued = page.queuedMessages?.some((q) => q.messageId === id);
    if (queued) previous.queued = true;
    const removed = previous.queued && !queued && page.queuedMessages !== undefined;
    const retry = submission
      ? returned(submission, page.working)
      : removed || (previous.unconfirmed && (page.working === false || prompt.rows));
    return !!retry && !queued;
  }

  const prefixes = new Map();
  // A subscription may start with a shorter snapshot than a dispatch check.
  // Keep only older, still relevant question blocks, never tool outputs or chat text.
  async function complete(target, page) {
    if (
      !page.hasOlder ||
      page.items.length >= 200 ||
      page.actionablePromptIds?.length ||
      !page.items[0]?.itemId ||
      page.items.some(
        (row) =>
          row.agentId == null &&
          row.body?.kind === "message" &&
          row.body.role === "user" &&
          !row.body.command &&
          row.body.from?.kind !== "agent",
      )
    )
      return page;
    const start = page.items[0].itemId;
    const key = hash([target.runtimeId, page.sessionId, page.epoch, page.fence, start]);
    if (!prefixes.has(key)) {
      const read = tail(call, target, 200)
        .then((earlier) => {
          if (earlier.epoch !== page.epoch || earlier.fence !== page.fence) return [];
          const at = earlier.items.findIndex((row) => row.itemId === start);
          if (at < 1) return [];
          const { contributions } = waitingAsync(
            { ...earlier, items: earlier.items.slice(0, at), queuedMessages: [] },
            skipped,
          );
          if (Buffer.byteLength(JSON.stringify(contributions.map((c) => c.questions))) > 128 * 1024)
            return [];
          return contributions.map(({ item, questions, callId }) => ({
            itemId: item.itemId,
            revision: item.revision,
            shortened: item.shortened,
            distance: at - earlier.items.indexOf(item),
            body: {
              kind: "tool-call",
              name: "request_user_input_async",
              callId,
              input: {
                questions: questions.map((q) => ({
                  title: q.title,
                  options: q.options.map((o) => o.label),
                })),
              },
            },
          }));
        })
        .catch(() => {
          prefixes.delete(key);
          return [];
        });
      if (prefixes.size >= 16) prefixes.delete(prefixes.keys().next().value);
      prefixes.set(key, read);
    }
    const older = (await prefixes.get(key)).filter(
      (row) => row.distance + page.items.length <= 200,
    );
    return older.length ? { ...page, items: [...older, ...page.items] } : page;
  }
  async function view(target, page) {
    await ready;
    if (page.queuedMessages?.length) {
      const queued = new Set(page.queuedMessages.map((q) => q.messageId));
      for (const operation of settled.values()) {
        if (operation.sessionId === target.sessionId && queued.has(operation.clientMessageId))
          operation.queued = true;
      }
    }
    const prompt = current(target, await complete(target, page), skipped);
    if (!prompt) return;
    if (release(prompt, page)) return prompt.card;
    if (settled.get(prompt.occurrence)?.unconfirmed) return { ...prompt.card, pending: true };
  }
  function grant(caller, data) {
    if (!caller) return;
    const owner = slot(caller, data.id);
    if (data.question) remember(grants, owner, data.question.key);
    else grants.delete(owner);
  }
  async function dispatch(input, signal, caller) {
    const { id, key, action, nonce } = input;
    const target = await targetFor(id, signal, true);
    if (!target || !call) refuse("not_permitted");
    const page = await tail(call, target, 200, signal);
    const prompt = current(target, page, skipped);
    if (
      !prompt ||
      prompt.card.key !== key ||
      grants.get(slot(caller, id)) !== key ||
      prompt.card.pending ||
      !release(prompt, page)
    )
      refuse("conflict");
    if (signal?.aborted) refuse("cancelled");
    const { runtimeId, sessionId } = target;
    const sync = prompt.card.kind === "blocking";
    if (action === "skip") {
      if (sync || input.answers !== undefined) refuse();
      const itemId = prompt.item.itemId;
      const result = await call(
        runtimeId,
        "agentSession.skipAsyncQuestions",
        { sessionId, itemId },
        signal,
      );
      if (result?.ok !== true) refuse("action_failed");
      remember(skipped, hash([page.sessionId, page.epoch, itemId]), true);
      if (storage) {
        persisting = persisting
          .then(() => storage.set(storageKey, JSON.stringify([...skipped.keys()].slice(-128))))
          .catch(() => {});
        await persisting;
      }
    } else {
      const fields = answerFields(
        prompt,
        input.answers,
        resolveUploads && ((tokens) => resolveUploads(id, target, caller, tokens)),
      );
      const method = sync ? "agentSession.respondToQuestion" : "agentSession.send";
      const envelope = {
        sessionId,
        clientOperationId: Date.now() + "-" + nonce.replaceAll("-", "").toLowerCase(),
        expectedRuntimeFence: page.fence,
        payloadFingerprint: fingerprint(
          sync ? "agentSession.respondTo:question" : method,
          sessionId,
          fields,
        ),
      };
      const operation = {
        sessionId,
        clientMessageId: envelope.clientOperationId,
        inFlight: true,
        unconfirmed: true,
      };
      remember(settled, prompt.occurrence, operation);
      try {
        const result = await call(runtimeId, method, { envelope, ...fields }, signal);
        if (result?.ok === false) {
          settled.delete(prompt.occurrence);
          refuse("conflict");
        }
        const val = result?.value;
        if (!result?.ok) refuse("action_failed");
        if (sync) {
          if (
            val?.itemId !== prompt.item.itemId ||
            !Number.isSafeInteger(val.revision) ||
            val.revision <= prompt.item.revision ||
            val.resolution?.state !== "resolved"
          )
            refuse("action_failed");
          operation.permanent = true;
        } else {
          if (!validText(val?.clientMessageId)) refuse("action_failed");
          operation.clientMessageId = val.clientMessageId;
          if (returned(val.submission, page.working)) {
            settled.delete(prompt.occurrence);
            refuse("action_failed");
          }
          if (val.queued?.state === "waiting" && validText(val.queued.messageId)) {
            operation.clientMessageId = val.queued.messageId;
            operation.queued = true;
          } else if (!["pending", "accepted"].includes(val.submission?.dispatchState))
            refuse("action_failed");
        }
        operation.unconfirmed = false;
      } finally {
        operation.inFlight = false;
      }
    }
    return { accepted: true };
  }
  function answer(input, signal, caller) {
    const { key, id, nonce, action } = input;
    if (
      typeof key !== "string" ||
      !/^[a-f0-9]{64}$/.test(key) ||
      typeof nonce !== "string" ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(nonce) ||
      !["answer", "skip"].includes(action)
    )
      refuse();
    if (!caller) refuse("not_permitted");
    const digest = hash([caller, input]);
    const prior = attempts.get(nonce);
    if (prior) {
      if (prior.digest !== digest) refuse("conflict");
      return prior.promise;
    }
    if (pending.has(id) || grants.get(slot(caller, id)) !== key) refuse("conflict");
    pending.add(id);
    const promise = dispatch(input, signal, caller).finally(() => pending.delete(id));
    remember(attempts, nonce, { digest, promise });
    return promise;
  }
  return { view, grant, answer };
}
