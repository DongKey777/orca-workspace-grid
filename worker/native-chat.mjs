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
import { createHash } from "node:crypto";
import { cardsFor } from "./queue-model.mjs";
import { toolImages } from "./images.mjs";
import { stripSentImagePromptMarkers } from "./image-markers.mjs";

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

export function queueKey(target, page) {
  if (
    page.sessionId !== target.sessionId ||
    !Number.isSafeInteger(page.fence) ||
    page.fence < 1 ||
    !page.epoch
  )
    refuse("unavailable");
  return hash([target.runtimeId, target.sessionId, page.epoch, page.fence]);
}

function queueView(target, page, imageRef) {
  const key = queueKey(target, page);
  const cards = cardsFor(page.queuedMessages, target.sessionId, {
    queuePaused: !!page.queuePause,
    submissions: page.submissions,
    agentWorking: page.working,
    imageRef,
  });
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

export async function nativeHistory(
  call,
  target,
  id,
  limit,
  images,
  suppliedPage,
  previews,
  questionCard,
) {
  const page = suppliedPage ?? (await tail(call, target, questionCard ? 200 : limit));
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
  const question = questionCard?.(target, page);
  const activeTurn = turn?.state === "running" ? owner(page.latestTurn.itemId) : undefined;
  const last = entries.at(-1);
  const command = last?.kind === "tool" && last.state === "running" && last.name === "shell";
  let queue;
  try {
    if (page.direction !== "before" && !page.hasNewer) {
      queue = queueView(target, page, imageRef);
      if (Buffer.byteLength(JSON.stringify(queue)) > 420000) queue = undefined;
    }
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
    ...(question ? { question } : {}),
    ...(activeTurn ? { activeTurn } : {}),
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
