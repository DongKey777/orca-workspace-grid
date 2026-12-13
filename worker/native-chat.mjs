import { historyBoundary } from "./older.mjs";
import { transcriptItems } from "./steer.mjs";
import { workerList } from "./worker-list.mjs";
import {
  agentRow,
  historyItem,
  rosterFor,
  embeddedRows,
  isAgentNotice,
} from "./history-detail.mjs";
import { questionReceipt } from "./questions.mjs";
import { createHash, randomUUID } from "node:crypto";
import { cardsFor, queueParams, fingerprint } from "./queue-model.mjs";
import { toolImages } from "./images.mjs";
import { stripSentImagePromptMarkers } from "./image-markers.mjs";
import { splitFiles, formatFile } from "./file-refs.mjs";

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function chatScope({ runtimeId, sessionId, worktreeId }, epoch) {
  return hash([runtimeId, sessionId, epoch, worktreeId]);
}
function refuse(code = "conflict") {
  throw Object.assign(new Error(code), { code });
}

// CLI session ids survive /clear. The pane key identifies the conversation presently in the tab.
export function localTargets(data) {
  const map = new Map();
  if (typeof data.runtimeId !== "string" || !data.runtimeId) return map;
  for (const row of data.agents) {
    if (row?.kind !== "chat" || row.hostId !== "local") continue;
    const match = /^structured-agent-session-([a-zA-Z0-9_-]{8,128}):([0-9a-f-]{36})$/.exec(
      row.paneKey,
    );
    if (!match) continue;
    const sessionId = match[1];
    const h = createHash("sha256").update(sessionId).digest("hex");
    const leaf = [
      h.slice(0, 8),
      h.slice(8, 12),
      "4" + h.slice(13, 16),
      "a" + h.slice(17, 20),
      h.slice(20, 32),
    ].join("-");
    if (leaf !== match[2]) continue;
    const id = row.orcaSessionId;
    const prior = map.get(id);
    if (map.has(id) && (prior?.sessionId !== sessionId || prior?.worktreeId !== row.worktreeId))
      map.set(id, null);
    else
      map.set(id, {
        runtimeId: data.runtimeId,
        sessionId,
        agent: row.agent,
        worktreeId: row.worktreeId,
      });
  }
  return map;
}

function filePath(path) {
  return (
    typeof path === "string" &&
    !!path.trim() &&
    path.length <= 4096 &&
    !/[\x00-\x1f\x7f]/.test(path) &&
    !/^\d+ files?$/.test(path)
  );
}

export function changedFiles(paths, patch) {
  const deleted = new Set();
  if (typeof patch === "string") {
    for (const match of patch.matchAll(/^--- (.+)\r?\n\+\+\+ \/dev\/null\s*$/gm)) {
      deleted.add(match[1].trim().replace(/^a\//, ""));
    }
    if (paths.length === 1 && /^deleted file mode /m.test(patch)) deleted.add(paths[0]);
  }
  return paths
    .filter(filePath)
    .slice(0, 100)
    .map((path) => ({ path, deleted: deleted.has(path) }));
}

function toolFile(body) {
  if (body.mcpIdentity || body.state !== "completed" || body.endedAs) return;
  const input = body.input;
  const file = input?.file_path ?? input?.filePath ?? input?.path ?? input?.absolute_path;
  if (!filePath(file)) return;
  if (/^(read|read_file|view_file)$/i.test(body.name)) return { file };
  if (
    /^(write|edit|str_replace|write_to_file|write_file|edit_file|replace_file_content|multiedit)$/i.test(
      body.name,
    )
  )
    return { changed: changedFiles([file]) };
}

function projectItem(item, prompts, imageRef, attachments, roster) {
  if (item.agentId != null) return agentRow(item, roster);
  const b = item.body;
  if (isAgentNotice(b)) return { kind: "subagent" };
  if (b.kind === "message") {
    if (!["user", "assistant", "system", "reasoning"].includes(b.role)) return;
    const images = b.blocks.filter((block) => block.type === "image-ref").map(imageRef);
    const text = b.blocks
      .filter((block) => block.type === "text")
      .map((block) =>
        b.role === "user" && images.length
          ? stripSentImagePromptMarkers(block.text, images.length)
          : block.text,
      )
      .join("\n")
      .trim();
    if (text || images.length) {
      const body = b.role === "user" && attachments ? attachments(text, images.length) : { text };
      return {
        kind: "message",
        role: b.role,
        text: body.text,
        images,
        ...(body.files?.length ? { files: body.files } : {}),
      };
    }
    return embeddedRows(item);
  }
  if (b.kind === "diff") {
    const paths = Array.isArray(b.paths) && b.paths.length ? b.paths : [b.path];
    return {
      kind: "tool",
      name: "Diff",
      state: "completed",
      detail: b.path,
      output: b.patch?.head,
      changed: changedFiles(paths, b.patch?.head),
    };
  }
  if (b.kind === "tool-call") {
    const input = b.input;
    const command = input?.command ?? input?.cmd;
    const detail =
      typeof command === "string"
        ? command
        : typeof input === "string"
          ? input
          : input
            ? JSON.stringify(input)
            : "";
    return {
      kind: "tool",
      ...toolFile(b),
      images: toolImages(b).map(imageRef),
      name: b.name,
      state: b.endedAs ?? b.state,
      detail,
      output: b.output?.head,
    };
  }
  if (
    b.kind === "status" &&
    !b.turnLifecycle &&
    !["history-catch-up", "poisoned-session"].includes(b.presentation) &&
    typeof b.text === "string" &&
    b.text.trim()
  )
    return b.tone === "error"
      ? { kind: "error", text: b.text }
      : { kind: "message", role: "system", text: b.text };
  if (b.kind === "approval" || b.kind === "question") {
    const text =
      b.kind === "approval"
        ? b.title
        : b.questions?.map((q) => q.question).join("\n") || b.question;
    return {
      kind: b.kind,
      text,
      pending: b.resolution?.state === "pending" && prompts.has(item.itemId),
      receipt: questionReceipt(b),
    };
  }
}

function queueView(target, page, imageRef) {
  const cards = cardsFor(page.queuedMessages, target.sessionId, {
    queuePaused: !!page.queuePause,
    submissions: page.submissions,
    agentWorking: page.working,
  });
  if (!Number.isSafeInteger(page.fence) || page.fence < 1 || !page.epoch) refuse("unavailable");
  // Discard prior controls on an app restart, conversation replacement or host fence change.
  const key = hash([target.runtimeId, target.sessionId, page.epoch, page.fence]);
  const messages = page.queuedMessages;
  const blocked =
    typeof page.working !== "boolean" ||
    !Array.isArray(page.actionablePromptIds) ||
    page.actionablePromptIds.length > 0;
  const origins = new Map(messages?.map((item) => [item.messageId, item]));
  for (const card of cards) {
    const origin = origins.get(card.id);
    if (card.images && imageRef)
      card.imageRefs = origin.body.blocks
        .filter((b) => b.type === "image-ref")
        .map((block) => imageRef(block, { itemId: origin.messageId }));
    if (
      card.editable &&
      !blocked &&
      !origin.targetAgent &&
      (!page.working || target.agent === "codex")
    )
      card.sendable = true;
  }
  const head = messages?.[0];
  if (
    page.queuePause &&
    page.working === false &&
    !blocked &&
    cards.length &&
    cards.length === messages.length &&
    cards.every((card) => card.removable)
  )
    cards[0].pauseKey = hash([
      key,
      page.queuePause.reason,
      cards.map((card) => [card.id, card.fingerprint]),
    ]);
  if (
    cards.length >= 2 &&
    cards.length === messages.length &&
    typeof head?.batchRevision === "string" &&
    head.batchRevision
  ) {
    cards[0].batchKey = head.batchRevision;
    cards[0].batchReady =
      page.working === false &&
      !blocked &&
      !head.batchBlock &&
      cards.every((card) => card.sendable && !origins.get(card.id).paused);
  }
  return { key, cards, ...(page.queuePause ? { pause: page.queuePause.reason } : {}) };
}

export async function tail(call, target, limit, signal) {
  const { runtimeId, sessionId } = target;
  const result = await call(
    runtimeId,
    "agentSession.history",
    { sessionId, direction: "tail", limit },
    signal,
  );
  if (!result?.ok || result.page?.sessionId !== sessionId || !Array.isArray(result.page.items))
    refuse();
  return result.page;
}

const currentTurnKey = (target, page) => {
  const turn = page.latestTurn?.turn;
  return (
    turn?.state === "running" &&
    turn.turnId &&
    page.working &&
    page.fence > 0 &&
    hash([target.runtimeId, target.sessionId, page.epoch, page.fence, turn.turnId])
  );
};
export async function stopTurn(call, target, key, signal) {
  if (!target || !key || !call) refuse();
  const page = await tail(call, target, 1, signal);
  if (currentTurnKey(target, page) !== key) refuse();
  const method = "agentSession.cancel",
    fields = { turnId: page.latestTurn.turn.turnId };
  const result = await call(
    target.runtimeId,
    method,
    {
      envelope: {
        sessionId: target.sessionId,
        clientOperationId: Date.now() + "-" + randomUUID().replaceAll("-", ""),
        expectedRuntimeFence: page.fence,
        payloadFingerprint: fingerprint(method, target.sessionId, fields),
      },
      ...fields,
    },
    signal,
  );
  if (!result?.ok || !result.value?.cancelled || result.value.turnId !== fields.turnId) refuse();
  return { stopped: true };
}
// A stop can advance the host fence after the last streamed batch. Refresh the
// write context separately, leaving the uncheckpointed transcript intact.
export function liveContext(call) {
  const cache = new Map();
  return async (target, live, generation) => {
    const key = hash([
      generation,
      target.runtimeId,
      target.sessionId,
      live.epoch,
      live.fence,
      live.working,
      live.latestTurn?.turn?.turnId,
      live.queuePause?.reason,
    ]);
    const old = cache.get(target.sessionId);
    if (!old || key !== old.key || Date.now() - old.at > (live.queuePause ? 320 : 2500)) {
      if (cache.size >= 24) cache.delete(cache.keys().next().value);
      cache.set(target.sessionId, {
        key,
        at: Date.now(),
        pending: tail(call, target, 1)
          .then((page) => ({ epoch: page.epoch, fence: page.fence }))
          .catch(() => null),
      });
    }
    const current = await cache.get(target.sessionId).pending;
    if (!current || current.epoch !== live.epoch || !Number.isSafeInteger(current.fence))
      return null;
    return { ...live, fence: current.fence };
  };
}
export function readSuggestion(page) {
  const value = page?.promptSuggestion;
  if (
    !value ||
    typeof value.id !== "string" ||
    !value.id ||
    value.id.length > 512 ||
    typeof value.text !== "string" ||
    page.working !== false ||
    page.latestTurn?.turn?.state === "running" ||
    page.actionablePromptIds?.length ||
    page.queuedMessages?.length ||
    page.queuePause
  )
    return;
  const text = value.text.trim();
  if (!text || text.length > 1000 || text.includes("\0") || text === "NO_PREDICTION") return;
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      JSON.parse(text);
      return;
    } catch {}
  }
  return { id: hash([page.sessionId, page.epoch, value.id]), text };
}
export async function nativeHistory(
  call,
  target,
  id,
  limit,
  images,
  livePage,
  previews,
  questions,
) {
  const page = livePage ?? (await tail(call, target, questions ? 200 : limit));
  const imageRef = images.bind(target, id, page.epoch);
  const attachments = previews?.bind(target, id, page.epoch);
  const prompts = new Set(page.actionablePromptIds);
  const turns = new Map();
  const settled = new Map();
  function owner(itemId) {
    if (typeof itemId !== "string" || !itemId) return null;
    if (!turns.has(itemId)) turns.set(itemId, hash([target.sessionId, page.epoch, itemId]));
    return turns.get(itemId);
  }
  for (const item of page.items) {
    const turn = item.body;
    if (
      item.agentId != null ||
      !item.itemId ||
      turn?.kind !== "turn" ||
      turn.state === "running" ||
      !Number.isFinite(turn.startedAt) ||
      !Number.isFinite(turn.completedAt) ||
      turn.completedAt < turn.startedAt
    )
      continue;
    const outcome =
      turn.outcome === "failure"
        ? "failed"
        : turn.outcome === "cancellation" || turn.outcome === "superseded"
          ? "stopped"
          : "done";
    settled.set(owner(item.itemId), {
      seconds: Math.floor((turn.completedAt - turn.startedAt) / 1000),
      outcome,
    });
  }
  const roster = rosterFor(page);
  const entries = transcriptItems(page)
    .map((item) => {
      const entry = projectItem(
        item,
        prompts,
        (block) => imageRef(block, item),
        attachments,
        roster,
      );
      if (entry) {
        historyItem(entry, item, roster);
        if (item.steering) {
          entry.steering = true;
          entry.recallable = false;
        }
        if (item.body.from || item.body.asker || item.body.automationRun) entry.recallable = false;
      }
      if (entry && item.itemId) entry.itemId = item.itemId;
      if (entry && item.turnScope)
        entry.turn = item.turnScope.kind === "turn" ? owner(item.turnScope.turnItemId) : null;
      if (entry?.turn && settled.has(entry.turn)) {
        entry.settled = settled.get(entry.turn);
        settled.delete(entry.turn);
      }
      if (entry && entry.kind === "message" && Number.isFinite(item.observedAt))
        entry.timestamp = item.observedAt;
      if (entry && Number.isSafeInteger(item.sequence)) entry.sequence = item.sequence;
      if (entry && item.shortened) entry.shortened = true;
      return entry;
    })
    .filter(Boolean);
  const turn = page.latestTurn?.turn;
  const working = page.working === true;
  const question = await questions?.view(target, page);
  const promptSuggestion = !question && readSuggestion(livePage);
  const activeTurn = turn?.state === "running" ? owner(page.latestTurn.itemId) : undefined;
  const last = entries.at(-1);
  const command = last?.kind === "tool" && last.state === "running" && last.name === "shell";
  let queue;
  try {
    queue = queueView(target, page, imageRef);
    if (Buffer.byteLength(JSON.stringify(queue)) > 420000) queue = undefined;
  } catch {
    /* Partial history can still show the conversation. */
  }
  return {
    kind: "chat",
    orcaSessionId: id,
    scope: chatScope(target, page.epoch),
    ...(page.epoch
      ? { draftKey: hash(["draft-v1", target.sessionId, target.worktreeId, page.epoch]) }
      : {}),
    epoch: page.epoch,
    firstSequence: historyBoundary(page),
    live: !!livePage,
    ...(promptSuggestion ? { promptSuggestion } : {}),
    ...(question ? { question } : {}),
    ...(activeTurn ? { activeTurn } : {}),
    turnKey: currentTurnKey(target, page),
    entries,
    workers: workerList(page, roster),
    limited: page.hasOlder,
    state: prompts.size ? "waiting" : working ? "working" : "done",
    ...(working && turn?.state === "running" && Number.isFinite(turn.startedAt)
      ? { startedAt: turn.startedAt }
      : {}),
    ...(working && page.activity?.text
      ? { activity: String(page.activity.text).slice(0, 256) }
      : working && command
        ? { activity: "Running a command" }
        : {}),
    ...(queue ? { queue } : {}),
  };
}

// Leases belong to a single open editor, session and message. Keep no message text here.
export function queueActions(call, targetFor, resolveFiles) {
  const leases = new Map();
  const active = new Set();
  return async (input, signal, caller) => {
    const { id, action, messageId, editId, key, fingerprint } = input;
    let text = input.text;
    if (
      !caller ||
      typeof editId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(editId) ||
      typeof messageId !== "string" ||
      !messageId ||
      messageId.length > 512 ||
      !/^[0-9a-f]{64}$/.test(key) ||
      !/^[0-9a-f]{64}$/.test(fingerprint) ||
      ![
        "acquire",
        "renew",
        "release",
        "update",
        "delete",
        "send",
        "sendAll",
        "move",
        "resume",
      ].includes(action)
    )
      refuse("invalid_params");
    const lock = hash([caller, id, messageId, editId]);
    const actionLock = action === "send" || action === "sendAll" ? "send:" + id : lock;
    const current = leases.get(lock);
    const now = Date.now();
    for (const [k, v] of leases) if (v.expires <= now) leases.delete(k);
    if (action === "release" && !current) return {};
    if (active.has(actionLock)) refuse();
    active.add(actionLock);
    try {
      if (
        ["release", "renew", "update"].includes(action) &&
        (!current || current.key !== key || current.fingerprint !== fingerprint)
      )
        refuse();
      if (action === "acquire" && (current || leases.size >= 64)) refuse();
      const target = action === "release" ? current.target : await targetFor(id, signal);
      if (!target || !call || signal?.aborted) refuse("unavailable");
      let card = { id: messageId };
      let runtimeFence;
      let batch;
      let images, skills;
      if (action !== "release") {
        if (current && current.expires <= Date.now()) refuse();
        const page = await tail(call, target, 1, signal);
        const view = queueView(target, page);
        if (key !== view.key) refuse();
        card = view.cards.find((c) => c.id === messageId);
        if (!card || card.fingerprint !== fingerprint) refuse();
        if (
          action === "resume" &&
          (card !== view.cards[0] || !card.pauseKey || card.pauseKey !== input.batchKey)
        )
          refuse();
        if (action === "move") {
          const anchor = view.cards.find((c) => c.id === input.move?.anchorId);
          if (
            !card.removable ||
            !anchor?.removable ||
            anchor.fingerprint !== input.move.anchorFingerprint
          )
            refuse();
        }
        if (action === "update") {
          const original = page.queuedMessages.find((m) => m.messageId === messageId).body;
          skills = original.skills;
          if (typeof text !== "string") refuse("invalid_params");
          const raw = original.blocks
            .filter((b) => b.type === "text")
            .map((b) => b.text)
            .join("\n");
          const files = splitFiles(
            card.images ? stripSentImagePromptMarkers(raw, card.images).trimEnd() : raw,
            card.images,
          ).files;
          let mentions = files.map((f) => f.mention);
          if (input.attachments !== undefined) {
            const parts = input.attachments;
            if (!Array.isArray(parts) || parts.length > 64 || new Set(parts).size !== parts.length)
              refuse("invalid_params");
            const kept = original.blocks.filter((b) => b.type === "image-ref");
            const uploaded = resolveFiles(
              id,
              target,
              caller,
              parts.filter((p) => typeof p === "string" && !p.startsWith("file:")),
            );
            let i = 0;
            images = [];
            mentions = [];
            for (const p of parts) {
              if (Number.isSafeInteger(p) && p >= 0 && p < kept.length) {
                images.push(kept[p]);
                continue;
              }
              if (typeof p !== "string") refuse("invalid_params");
              if (p.startsWith("file:")) {
                const f = files[Number(p.slice(5))];
                if (!f || !/^file:(0|[1-9][0-9]*)$/.test(p)) refuse("invalid_params");
                mentions.push(f.mention);
              } else {
                const file = uploaded[i++];
                if (file.image) images.push({ type: "image-ref", path: file.path });
                else mentions.push(formatFile(file.path));
              }
            }
            if (images.length > 20) refuse("too_large");
            if (images.length === kept.length && images.every((item, k) => item === kept[k]))
              images = undefined;
          }
          if (mentions.length)
            text = [text.trimEnd(), mentions.join(" ")].filter(Boolean).join("\n");
        }
        if (action === "sendAll") {
          if (
            !card.batchReady ||
            !card.batchKey ||
            card.batchKey !== input.batchKey ||
            card !== view.cards[0]
          )
            refuse();
          batch = { revision: card.batchKey, messageIds: view.cards.map((c) => c.id) };
        }
        runtimeFence = page.fence;
      }
      const { method, params } = queueParams({
        action,
        sessionId: target.sessionId,
        card,
        editId,
        text,
        runtimeFence,
        batch,
        move: input.move,
        images,
        skills,
      });
      const result = await call(target.runtimeId, method, params, signal);
      if (action === "release") {
        leases.delete(lock);
        return {};
      }
      if (action === "acquire" || action === "renew") {
        if (
          result.status !== "held" ||
          result.fingerprint !== fingerprint ||
          !Number.isFinite(result.remainingMs) ||
          result.remainingMs < 500
        )
          refuse();
        leases.set(lock, { target, key, fingerprint, expires: Date.now() + result.remainingMs });
        return { leaseMs: result.remainingMs };
      }
      if (result.ok !== true) refuse();
      if (action === "resume") {
        if (result.value?.resumed !== true) refuse();
        return {};
      }
      if (action === "send" || action === "sendAll") {
        if (typeof result.value?.clientMessageId !== "string") refuse();
        return {};
      }
      if (result.value?.messageId !== messageId) refuse();
      if (action === "move") {
        if (!["moved", "unchanged"].includes(result.value.status)) refuse();
        return {};
      }
      if (
        action === "delete"
          ? result.value.deleted !== true
          : !["updated", "unchanged"].includes(result.value.status)
      )
        refuse();
      return {};
    } finally {
      active.delete(actionLock);
    }
  };
}
