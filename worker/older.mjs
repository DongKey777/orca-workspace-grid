import { createHmac, randomBytes } from "node:crypto";

const SESSION = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_TOKENS = 1024;
const PAGE_LIMIT = 50;

function refuse(code) {
  throw Object.assign(new Error(code), { code });
}

function owner(target) {
  if (!target?.runtimeId || !target.sessionId) return null;
  return JSON.stringify([target.runtimeId, target.sessionId, target.worktreeId, target.agent]);
}

export function historyBoundary(page) {
  // Live batches can retire the first row without updating the snapshot's window.
  const first = page.items?.[0];
  if (first) return first.sequence;
  const cursor = page.window?.oldest ?? page.window?.nextCursor;
  return cursor?.epoch === page.epoch ? cursor.sequence : undefined;
}

export function createOlder(call, targetFor) {
  const secret = randomBytes(32);
  const tokens = new Map();

  function register(id, target, page, caller) {
    const scope = owner(target);
    if (!caller || !scope || !page?.epoch || page.sessionId !== target.sessionId) return;
    for (const [key, prior] of tokens) {
      if (prior.id === id && (prior.scope !== scope || prior.cursor.epoch !== page.epoch))
        tokens.delete(key);
    }
    if (page.hasOlder !== true) return;
    const sequence = historyBoundary(page);
    if (!Number.isSafeInteger(sequence) || sequence < 1) return;
    const cursor = { epoch: page.epoch, sequence };
    const token = createHmac("sha256", secret)
      .update(JSON.stringify([caller, id, scope, cursor]))
      .digest("hex");
    tokens.delete(token);
    tokens.set(token, { caller, id, scope, cursor });
    if (tokens.size > MAX_TOKENS) tokens.delete(tokens.keys().next().value);
    return token;
  }

  async function read(input, signal, caller) {
    const { id, token } = input ?? {};
    if (
      typeof id !== "string" ||
      !SESSION.test(id) ||
      id.startsWith("term_") ||
      typeof token !== "string" ||
      !/^[0-9a-f]{64}$/.test(token) ||
      Object.keys(input).some((k) => k !== "id" && k !== "token")
    )
      refuse("invalid_params");
    const entry = tokens.get(token);
    if (!caller || !entry || entry.id !== id || entry.caller !== caller) refuse("not_permitted");
    if (signal?.aborted) refuse("cancelled");
    const target = await targetFor(id, signal, true);
    if (signal?.aborted) refuse("cancelled");
    if (owner(target) !== entry.scope || !tokens.has(token)) refuse("conflict");
    const result = await call(
      target.runtimeId,
      "agentSession.history",
      { sessionId: target.sessionId, direction: "before", cursor: entry.cursor, limit: PAGE_LIMIT },
      signal,
    );
    if (signal?.aborted) refuse("cancelled");
    const page = result?.page;
    if (
      !result?.ok ||
      page?.sessionId !== target.sessionId ||
      page.epoch !== entry.cursor.epoch ||
      page.direction !== "before" ||
      !Array.isArray(page.items) ||
      page.items.some(
        (item) =>
          !Number.isSafeInteger(item?.sequence) ||
          item.sequence < 0 ||
          item.sequence >= entry.cursor.sequence,
      )
    )
      refuse("conflict");
    const current = await targetFor(id, signal, false);
    if (signal?.aborted) refuse("cancelled");
    if (owner(current) !== entry.scope || !tokens.has(token)) refuse("conflict");
    const next = historyBoundary(page);
    const more = next < entry.cursor.sequence && register(id, target, page, caller);
    return { page, target, ...(more ? { token: more } : {}) };
  }

  return { register, read };
}
