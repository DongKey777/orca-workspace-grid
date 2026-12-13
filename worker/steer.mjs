import { createHash } from "node:crypto";

// The alternate delivery is meaningful only mid-turn. A command already
// waiting for the next turn must remain ahead of later input.
export function canSteerInput(page) {
  return (
    page.working === true &&
    Array.isArray(page.actionablePromptIds) &&
    page.actionablePromptIds.length === 0 &&
    (page.queuedMessages === null ||
      (Array.isArray(page.queuedMessages) &&
        !page.queuedMessages.some(
          (row) => row.state === "waiting" && !row.paused && row.body?.command !== undefined,
        )))
  );
}

// Queue projection and transcript projection must agree on who owns a steer.
export function isSteeringMessage(row, agentWorking, queuePaused) {
  return (
    agentWorking === true &&
    !queuePaused &&
    row?.steers === true &&
    row.state === "waiting" &&
    !row.paused &&
    row.body?.kind === "message" &&
    row.body.role === "user" &&
    !row.body.from &&
    !row.body.origin &&
    !row.body.command &&
    Array.isArray(row.body.blocks) &&
    row.body.blocks.every(
      (b) => b?.type === "image-ref" || (b?.type === "text" && typeof b.text === "string"),
    )
  );
}

function submissionKey(id) {
  return typeof id === "string" && id ? "orca:" + encodeURIComponent(id.toWellFormed()) : undefined;
}

// A queued message and its eventual submission have different identities.
// Join only through queuedMessageId, never body text or coincident client ids.
export function transcriptItems(page) {
  const rows = page.items;
  const queue = Array.isArray(page.queuedMessages) ? page.queuedMessages : [];
  const submissions = Array.isArray(page.submissions) ? page.submissions : [];
  if (!queue.length && !submissions.length) return rows;
  const returned = new Set(
    queue.filter((row) => row?.state === "returned").map((row) => row.messageId),
  );
  const suppressed = new Set();
  const handedOff = new Set();
  const pending = new Map();
  const pendingRows = new Set();
  for (const submission of submissions) {
    const draft = submission?.queuedMessageId;
    const key = submissionKey(submission?.clientMessageId);
    if (submission?.dispatchState === "rejected") {
      if (key && (draft || submission.keptAsQueuedMessageId)) suppressed.add(key);
      continue;
    }
    if (!draft) continue;
    if (key && returned.has(draft) && submission.dispatchState === "pending") {
      suppressed.add(key);
    } else if (key && submission.dispatchState === "pending") {
      pending.set(draft, key);
      pendingRows.add(key);
    } else {
      handedOff.add(draft);
    }
  }
  let visible = suppressed.size
    ? rows.filter((row) => !(row.body?.role === "user" && suppressed.has(row.itemId)))
    : rows;
  if (pendingRows.size)
    visible = visible.map((row) =>
      row.body?.role === "user" && pendingRows.has(row.itemId) ? { ...row, steering: true } : row,
    );
  if (
    page.direction === "before" ||
    page.hasNewer ||
    !page.working ||
    page.queuePause ||
    !queue.length
  )
    return visible;
  const journalled = new Set(visible.map((row) => row.itemId));
  const echoes = [];
  const seen = new Set();
  for (const row of queue
    .filter((row) => isSteeringMessage(row, page.working, page.queuePause))
    .sort((a, b) => a.position - b.position)) {
    const id = row.messageId;
    if (
      typeof id !== "string" ||
      !id ||
      id.length > 512 ||
      seen.has(id) ||
      handedOff.has(id) ||
      !Number.isSafeInteger(row.position)
    )
      continue;
    seen.add(id);
    const itemId = pending.get(id) ?? "steer:" + createHash("sha256").update(id).digest("hex");
    if (journalled.has(itemId)) continue;
    echoes.push({ itemId, body: row.body, steering: true, turnScope: { kind: "thread" } });
  }
  return echoes.length ? visible.concat(echoes) : visible;
}
