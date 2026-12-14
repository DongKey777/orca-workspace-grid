import { isSteeringMessage } from "./steer.mjs";
import { stripSentImagePromptMarkers } from "./image-markers.mjs";
import { splitFiles } from "./file-refs.mjs";

const SESSION = /^[A-Za-z0-9_-]{8,128}$/;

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

function project(message, imageRef) {
  const { messageId: id, body, state } = message;
  if (body?.kind !== "message" || body.role !== "user" || !Array.isArray(body.blocks))
    refuse("unavailable");
  const words = body.blocks.filter((b) => b?.type === "text");
  if (words.some((b) => typeof b.text !== "string")) refuse("unavailable");
  const images = body.blocks.filter((b) => b?.type === "image-ref");
  const text =
    body.origin === "automation-run"
      ? typeof body.automationRun?.automation?.name === "string"
        ? body.automationRun.automation.name
        : "자동화"
      : words.map((b) => b.text).join("\n");
  const shown = splitFiles(
    images.length ? stripSentImagePromptMarkers(text, images.length).trimEnd() : text,
    images.length,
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
    ...(images.length ? { images: images.length } : {}),
    ...(images.length && imageRef
      ? { imageRefs: images.map((block) => imageRef(block, { itemId: id })) }
      : {}),
    ...(status ? { status } : {}),
  };
}

export function cardsFor(
  queuedMessages,
  sessionId,
  { queuePaused = false, submissions = [], agentWorking = false, imageRef } = {},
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
    .map((message) => project(message, imageRef));
}
