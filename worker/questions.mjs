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
    questions.push({
      title: q.question,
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
  for (const item of page.items) {
    if (item.agentId != null) continue;
    const b = item.body;
    if (b.kind === "message" && b.role === "user" && b.from?.kind !== "agent" && !b.command) {
      const send = submissions.get(item.itemId);
      if (send?.dispatchState === "rejected" || send?.notAnswered) continue;
      if (send?.dispatchState === "pending" || send?.dispatchState === "unknown") {
        queued.push(queuedText(b));
        continue;
      }
      contributions = [];
      calls.clear();
    }
    if (
      (b.kind === "status" && b.text === "Conversation interrupted") ||
      (b.kind === "message" && b.role === "system" && queuedText(b) === "Conversation interrupted")
    ) {
      contributions = [];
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
    }
    if (
      item.itemId === page.asyncQuestionsSkippedThrough ||
      (skipped.size &&
        contributions.length &&
        skipped.has(hash([page.sessionId, page.epoch, item.itemId])))
    )
      contributions = [];
  }
  return contributions.filter(
    ({ questions }) =>
      !questions.some((q) => {
        const prefix = quote(q.title);
        return queued.some((text) => text.startsWith(prefix) || text.includes("\n\n" + prefix));
      }),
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
  let contributions, rows;
  if (first !== undefined) {
    // An approval is never an answerable question, even if its title looks like one.
    const item = page.items.find((row) => row.itemId === first && row.agentId == null);
    const prompt = item && blocking(item);
    if (!prompt) return;
    rows = prompt.rows;
    contributions = [{ item, questions: prompt.questions }];
  } else contributions = waitingAsync(page, skipped);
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
  const key = hash([scope, page.fence, kind, stamps, rows ?? questions]);
  return { scope, card: { key, kind, questions }, rows, item: contributions.at(-1).item };
}

function answerFields(prompt, answers) {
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
      Object.keys(value).some((k) => !["selected", "other"].includes(k)) ||
      (!q.multi && picks.length > 1) ||
      picks.some((n) => !Number.isInteger(n) || n < 0 || n >= q.options.length) ||
      new Set(picks).size !== picks.length ||
      (value.other !== undefined && (typeof value.other !== "string" || value.other.includes("\0")))
    )
      refuse();
    const selected = [...picks].sort((a, b) => a - b);
    const other = value.other?.trim();
    if (other && (!q.allowText || (rows && !q.multi && selected.length))) refuse();
    if (!other && !selected.length && !q.skippable) refuse();
    if (other || selected.length) answered = true;
    if (rows) {
      const row = rows[i];
      return {
        questionId: row.id,
        optionIds: selected.map((index) => row.options[index].id),
        ...(other ? { other } : {}),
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

export function createQuestions(call, targetFor, tail, storage) {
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
  async function view(target, page) {
    await ready;
    const prompt = current(target, page, skipped);
    if (prompt && settled.get(prompt.card.key) !== "accepted") return prompt.card;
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
      settled.has(key)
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
      const fields = answerFields(prompt, input.answers);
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
      // A timeout can follow host acceptance. Never replay an unconfirmed write.
      remember(settled, key, "uncertain");
      const result = await call(runtimeId, method, { envelope, ...fields }, signal);
      if (result?.ok === false) {
        settled.delete(key);
        refuse("conflict");
      }
      const val = result?.value;
      if (
        !result?.ok ||
        (sync
          ? val?.itemId !== prompt.item.itemId ||
            !Number.isSafeInteger(val.revision) ||
            val.revision <= prompt.item.revision ||
            val.resolution?.state !== "resolved"
          : !validText(val?.clientMessageId) ||
            !["pending", "accepted"].includes(val.submission?.dispatchState))
      )
        refuse("action_failed");
    }
    remember(settled, key, "accepted");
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
    if (settled.get(key) === "uncertain") refuse("action_failed");
    if (pending.has(id) || settled.has(key) || grants.get(slot(caller, id)) !== key)
      refuse("conflict");
    pending.add(id);
    const promise = dispatch(input, signal, caller).finally(() => pending.delete(id));
    remember(attempts, nonce, { digest, promise });
    return promise;
  }
  return { view, grant, answer };
}
