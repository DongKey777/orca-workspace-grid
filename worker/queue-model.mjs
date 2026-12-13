import { isSteeringMessage } from "./steer.mjs";
import { createHash, randomUUID } from "node:crypto";
import { stripSentImagePromptMarkers } from "./image-markers.mjs";
import { splitFiles } from "./file-refs.mjs";

const MAX_TEXT_BYTES = 256 * 1024;
const SESSION = /^[A-Za-z0-9_-]{8,128}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const OPERATION = /^\d{13}-[0-9a-f]{32}$/;

// agentSessionMessagePayload excludes these host stamps, even on deliveries originally typed elsewhere.
const stamps = new Set([
  "from",
  "typedBy",
  "origin",
  "asker",
  "connectorConversation",
  "leaveEligible",
  "connectorDelivery",
  "connectorClaim",
  "carriedCards",
  "carriedAskers",
  "memorySource",
  "triggeredBy",
  "automationRun",
  "itemOwner",
]);

function refuse(code) {
  throw Object.assign(new Error(code), { code });
}

function validId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value.trim() === value &&
    !value.includes("\0")
  );
}

function checkSession(sessionId) {
  if (typeof sessionId !== "string" || !SESSION.test(sessionId) || sessionId.startsWith("term_"))
    refuse("invalid_params");
}

// Same canonical JSON as structuredAgentSessionPayloadFingerprint, including nested field order.
function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(value[key]))
      .join(",") +
    "}"
  );
}

export function fingerprint(method, sessionId, fields) {
  return createHash("sha256").update(canonical({ method, sessionId, fields })).digest("hex");
}

function project(message, sessionId) {
  const { messageId: id, body, state } = message;
  if (body?.kind !== "message" || body.role !== "user" || !Array.isArray(body.blocks))
    refuse("unavailable");
  const words = body.blocks.filter((b) => b?.type === "text");
  if (words.some((b) => typeof b.text !== "string")) refuse("unavailable");
  const images = body.blocks.filter((b) => b?.type === "image-ref").length;
  const payload = Object.fromEntries(Object.entries(body).filter(([key]) => !stamps.has(key)));
  const personal =
    body.origin === undefined && body.from === undefined && !message.itemOwner && !body.itemOwner;
  const supported =
    body.blocks.length > 0 &&
    body.blocks.every((b) =>
      b.type === "text"
        ? Object.keys(b).every((k) => k === "text" || k === "type")
        : b.type === "image-ref" && typeof b.path === "string" && b.path.startsWith("/") && !b.url,
    );
  const editable =
    personal &&
    supported &&
    (!body.skills ||
      (Array.isArray(body.skills) &&
        body.skills.every((s) => typeof s?.path === "string" && s.path.startsWith("/")))) &&
    Object.keys(body).every((key) => ["kind", "role", "blocks", "typedBy", "skills"].includes(key));
  const removable =
    personal && body.blocks.length > 0 && words.length + images === body.blocks.length;
  const text =
    body.origin === "automation-run"
      ? typeof body.automationRun?.automation?.name === "string"
        ? body.automationRun.automation.name
        : "자동화"
      : words.map((b) => b.text).join("\n");
  const shown = splitFiles(
    images ? stripSentImagePromptMarkers(text, images).trimEnd() : text,
    images,
  );
  const status =
    state === "returned" || message.pausedReason === "send_failed"
      ? "보내지 못함"
      : message.paused
        ? "일시 중지됨"
        : "";
  return {
    id,
    text: shown.text,
    ...(shown.files.length ? { files: shown.files.map((f) => f.name) } : {}),
    fingerprint: fingerprint("agentSession.send", sessionId, { body: payload }),
    editable,
    removable,
    ...(images ? { images } : {}),
    ...(status ? { status } : {}),
  };
}

export function cardsFor(
  queuedMessages,
  sessionId,
  { queuePaused = false, submissions = [], agentWorking = false } = {},
) {
  checkSession(sessionId);
  // A null publication explicitly clears the queue. An absent publication makes no claim.
  if (queuedMessages === null) return [];
  if (!Array.isArray(queuedMessages) || !Array.isArray(submissions)) refuse("unavailable");
  const submitted = new Set(
    submissions.filter((s) => s?.dispatchState !== "rejected").map((s) => s?.queuedMessageId),
  );
  const seen = new Set();
  return queuedMessages
    .filter((message) => {
      if (
        !validId(message?.messageId) ||
        seen.has(message.messageId) ||
        !Number.isSafeInteger(message.position) ||
        (message.state !== "waiting" && message.state !== "returned")
      )
        refuse("unavailable");
      seen.add(message.messageId);
      if (message.state === "returned") return true;
      if (submitted.has(message.messageId)) return false;
      if (message.paused || queuePaused) return true;
      if (isSteeringMessage(message, agentWorking, queuePaused)) return false;
      return !["bot-created", "card-answer", "took-over"].includes(message.body?.origin);
    })
    .sort((a, b) => a.position - b.position)
    .map((message) => project(message, sessionId));
}

// Always pass the fresh worker-side card, never permissions or a method supplied by the editor.
export function queueParams({
  action,
  sessionId,
  card,
  editId,
  text,
  runtimeFence,
  clientOperationId,
  batch,
  move,
  images,
  skills,
}) {
  checkSession(sessionId);
  const messageId = card?.id;
  if (!validId(messageId)) refuse("invalid_params");
  if (action === "release" || action === "renew" || action === "acquire") {
    if (!validId(editId)) refuse("invalid_params");
    const params = { action, sessionId, messageId, editId };
    if (action === "acquire") {
      if (
        card.editable !== true ||
        typeof card.fingerprint !== "string" ||
        !DIGEST.test(card.fingerprint)
      )
        refuse("not_permitted");
      params.expectedBodyFingerprint = card.fingerprint;
    }
    return { method: "agentSession.queuedMessageEditHold", params };
  }
  let method, fields;
  if (action === "update") {
    if (
      card.editable !== true ||
      typeof card.fingerprint !== "string" ||
      !DIGEST.test(card.fingerprint)
    )
      refuse("not_permitted");
    const count = images === undefined ? (card.images ?? 0) : images.length;
    if (typeof text !== "string" || (!text.trim() && !count) || text.includes("\0"))
      refuse("invalid_params");
    if (count)
      text = [
        text.trimEnd(),
        Array.from({ length: count }, (_, i) => "[Image #" + (i + 1) + "]").join(" "),
      ]
        .filter(Boolean)
        .join("\n");
    if (Buffer.byteLength(text) > MAX_TEXT_BYTES) refuse("too_large");
    method = "agentSession.queuedMessageUpdate";
    fields = {
      messageId,
      expectedBodyFingerprint: card.fingerprint,
      text,
      ...(images !== undefined ? { images } : {}),
      ...(skills ? { skills } : {}),
    };
  } else if (action === "send") {
    if (card.sendable !== true) refuse("not_permitted");
    method = "agentSession.queuedMessageSend";
    fields = { messageId };
  } else if (action === "sendAll") {
    if (
      !card.batchReady ||
      !batch ||
      card.batchKey !== batch.revision ||
      batch.messageIds.length < 2
    )
      refuse("not_permitted");
    method = "agentSession.queuedMessagesSendAll";
    fields = { batch };
  } else if (action === "resume") {
    if (!card.pauseKey) refuse("not_permitted");
    method = "agentSession.queuedMessagesResume";
    fields = {};
  } else if (action === "move") {
    if (
      !card.removable ||
      !validId(move?.anchorId) ||
      messageId === move.anchorId ||
      !["before", "after"].includes(move.direction)
    )
      refuse("not_permitted");
    method = "agentSession.queuedMessageMove";
    fields = {
      messageId,
      [move.direction === "before" ? "beforeMessageId" : "afterMessageId"]: move.anchorId,
    };
  } else if (action === "delete") {
    if (card.removable !== true) refuse("not_permitted");
    method = "agentSession.queuedMessageDelete";
    fields = { messageId };
  } else refuse("invalid_params");
  if (!Number.isSafeInteger(runtimeFence) || runtimeFence <= 0) refuse("conflict");
  const operation = clientOperationId ?? Date.now() + "-" + randomUUID().replaceAll("-", "");
  if (typeof operation !== "string" || !OPERATION.test(operation)) refuse("invalid_params");
  const envelope = {
    sessionId,
    clientOperationId: operation,
    expectedRuntimeFence: runtimeFence,
    payloadFingerprint: fingerprint(method, sessionId, fields),
  };
  return { method, params: { envelope, ...fields } };
}
