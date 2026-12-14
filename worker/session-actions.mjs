import { createHash, randomUUID } from "node:crypto";
import { queueKey, tail } from "./native-chat.mjs";

const session = /^[A-Za-z0-9_-]{8,128}$/;
function fail(code) {
  throw Object.assign(new Error(code), { code });
}

export async function inspectSession(native, targetFor, id, signal) {
  const target = await targetFor(id, signal, true);
  if (
    !native ||
    !target?.runtimeId ||
    !session.test(target.sessionId ?? "") ||
    target.sessionId.startsWith("term_") ||
    typeof target.worktreeId !== "string" ||
    !target.worktreeId ||
    !/^[a-zA-Z0-9_.-]{1,80}$/.test(target.agent ?? "")
  )
    fail("not_permitted");
  const { worktreeId, agent } = target;
  const key = queueKey(target, await tail(native, target, 1, signal));
  const stamp = createHash("sha256")
    .update(JSON.stringify([key, id, worktreeId, agent]))
    .digest("hex");
  return { target, key, stamp };
}

export function createSessionActions(native, targetFor, cli) {
  const grants = new Map();
  const busy = new Set();

  return async function sessionAction(input, signal, caller) {
    const { action, id, token, name } = input ?? {};
    if (!caller || typeof caller !== "string" || !cli) fail("not_permitted");
    const fields = action === "info" ? ["action", "id"] : ["action", "id", "token", "name"];
    if (
      !["info", "rename"].includes(action) ||
      typeof id !== "string" ||
      !session.test(id) ||
      id.startsWith("term_") ||
      Object.keys(input).some((k) => !fields.includes(k))
    )
      fail("invalid_params");
    if (signal?.aborted) fail("cancelled");
    if (action === "info") {
      const { target, key, stamp } = await inspectSession(native, targetFor, id, signal);
      const token = randomUUID();
      if (grants.size >= 64) grants.delete(grants.keys().next().value);
      grants.set(token, { caller, id, stamp, expires: Date.now() + 5 * 60_000 });
      return { token, key, agent: target.agent };
    }
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.trim() !== name ||
      name.length > 128 ||
      /[\x00-\x1f\x7f]/.test(name)
    )
      fail("invalid_params");
    const grant = grants.get(token);
    if (!grant || grant.caller !== caller || grant.id !== id || grant.expires < Date.now())
      fail("conflict");
    if (busy.has(id)) fail("conflict");
    grants.delete(token);
    busy.add(id);
    try {
      const { target, stamp } = await inspectSession(native, targetFor, id, signal);
      if (stamp !== grant.stamp) fail("conflict");
      if (signal?.aborted) fail("cancelled");
      const result = await cli(
        ["chat", "rename", "--session=" + target.sessionId, "--name=" + name],
        signal,
      );
      if (result?.applied !== true || result.name !== name) fail("action_failed");
      return { renamed: true };
    } finally {
      busy.delete(id);
    }
  };
}
