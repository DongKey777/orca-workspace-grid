import { chatScope, tail } from "./native-chat.mjs";
import { splitFiles } from "./file-refs.mjs";
import { stripSentImagePromptMarkers } from "./image-markers.mjs";

const uint = (n) => Number.isSafeInteger(n) && n >= 0;
function refuse(code = "conflict") {
  throw Object.assign(new Error(code), { code });
}
function validate(input) {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).some((key) => !["id", "scope", "query", "before", "index"].includes(key)) ||
    typeof input.id !== "string" ||
    !/^[a-zA-Z0-9_-]{8,128}$/.test(input.id) ||
    input.id.startsWith("term_") ||
    typeof input.scope !== "string" ||
    !/^[a-f0-9]{64}$/.test(input.scope) ||
    typeof input.query !== "string" ||
    !input.query.trim() ||
    input.query.includes("\0") ||
    !uint(input.before) ||
    (input.index !== undefined && !uint(input.index))
  )
    refuse("invalid_params");
  if (Buffer.byteLength(input.query) > 2048) refuse("too_large");
}

// A search hit is read-only. Keep real attachment paths and interactive operations out of it.
function prose(item) {
  const b = item.body;
  if (item.agentId != null || b?.kind !== "message" || !["user", "assistant"].includes(b.role))
    return;
  const images = b.blocks.filter((block) => block.type === "image-ref").length;
  let text = b.blocks
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) =>
      b.role === "user" && images ? stripSentImagePromptMarkers(block.text, images) : block.text,
    )
    .join("\n")
    .trim();
  if (b.role === "user") text = splitFiles(text, images).text;
  if (!text) return;
  return { itemId: item.itemId, role: b.role, text };
}

function context(page, hit) {
  const result = [];
  let left = 730000;
  for (let i = page.items.length - 1; i >= 0; i--) {
    const item = page.items[i];
    if (item.sequence > hit.sequence || (!result.length && item.itemId !== hit.itemId)) continue;
    if (!result.length && item.sequence !== hit.sequence) refuse();
    const line = prose(item);
    if (!line) {
      if (!result.length) refuse();
      continue;
    }
    left -= Buffer.byteLength(JSON.stringify(line)) + 1;
    if (left < 0) {
      if (!result.length) refuse("too_large");
      break;
    }
    result.push(line);
  }
  if (!result.length) refuse();
  return result.reverse();
}

export function createFind(call, targetFor) {
  return async function find(input, signal) {
    validate(input);
    const { id, query, scope, before, index } = input;
    if (signal?.aborted) refuse("cancelled");
    const target = await targetFor(id, signal, true);
    if (!target || !call) refuse("not_permitted");
    const { runtimeId, sessionId } = target;
    const { epoch } = await tail(call, target, 1, signal);
    if (!epoch || chatScope(target, epoch) !== scope) refuse();
    // Count settled prose before the first displayed journal sequence.
    // Live text, reasoning and tool outputs are searched in the renderer instead.
    const result = await call(
      runtimeId,
      "agentSession.find",
      {
        sessionId,
        query,
        range: { from: before, to: before },
        ...(index !== undefined ? { index } : {}),
      },
      signal,
    );
    if (
      !result?.complete ||
      !uint(result.before) ||
      !uint(result.totalMatches) ||
      result.before > result.totalMatches
    )
      refuse();
    const count = result.before;
    const answer = { count };
    if (index !== undefined && index < count) {
      const hit = result.match;
      if (
        hit?.index !== index ||
        !uint(hit.sequence) ||
        hit.sequence >= before ||
        !uint(hit.occurrence) ||
        typeof hit.itemId !== "string" ||
        !hit.itemId ||
        hit.itemId.length > 512
      )
        refuse();
      // A single bounded page can jump years back without draining grid.older.
      const data = await call(
        runtimeId,
        "agentSession.history",
        {
          sessionId,
          direction: "before",
          cursor: { epoch, sequence: hit.sequence + 1 },
          limit: 40,
        },
        signal,
      );
      const page = data?.page;
      if (
        !data?.ok ||
        page?.sessionId !== sessionId ||
        page?.epoch !== epoch ||
        page.direction !== "before" ||
        !Array.isArray(page.items)
      )
        refuse();
      answer.window = {
        entries: context(page, hit),
        itemId: hit.itemId,
        occurrence: hit.occurrence,
      };
    }
    if (signal?.aborted) refuse("cancelled");
    const latest = await targetFor(id, signal, false);
    if (
      !latest ||
      chatScope(latest, epoch) !== scope ||
      (await tail(call, latest, 1, signal)).epoch !== epoch
    )
      refuse();
    return answer;
  };
}
