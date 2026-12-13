import { createHash } from "node:crypto";
import { fingerprint } from "./queue-model.mjs";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const commands = new Set(["clear", "new", "compact", "goal", "plan", "default"]);
const allowed = new Set(["id", "key", "nonce", "command", "argument", "confirmed"]);

function refuse(code = "invalid_params") {
  throw Object.assign(Error(code), { code });
}

function validate(input) {
  if (!input || typeof input !== "object" || Object.keys(input).some((k) => !allowed.has(k)))
    refuse();
  const { id, key, nonce, command, argument, confirmed } = input;
  if (
    typeof id !== "string" ||
    !/^[a-zA-Z0-9_-]{8,128}$/.test(id) ||
    id.startsWith("term_") ||
    typeof key !== "string" ||
    !/^[a-f0-9]{64}$/.test(key) ||
    typeof nonce !== "string" ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(nonce) ||
    !commands.has(command) ||
    typeof argument !== "string" ||
    argument.trim() !== argument ||
    argument.includes("\0") ||
    argument.length > 16000 ||
    (argument && command !== "goal" && command !== "compact") ||
    (command === "goal" &&
      (!argument || argument.length > 4000 || /[\n\r\u2028\u2029]/.test(argument)))
  )
    refuse();
  const reset =
    command === "clear" ||
    command === "new" ||
    (command === "goal" && argument.toLowerCase() === "clear");
  if (confirmed !== reset) refuse("not_permitted");
}

function goal(argument) {
  switch (argument.toLowerCase()) {
    case "pause":
      return { kind: "status", status: "paused" };
    case "resume":
      return { kind: "status", status: "active" };
    case "clear":
      return { kind: "clear" };
    default:
      return { kind: "set", objective: argument };
  }
}

function operation({ command, argument }, agent, options, page) {
  if (command === "goal") {
    if (!options?.threadGoal || typeof options.threadGoal !== "object") refuse("not_permitted");
    return { method: "agentSession.threadGoal", fields: { change: goal(argument) } };
  }
  if (command === "plan" || command === "default") {
    if (
      !["plan", "default"].includes(options?.current?.interactionMode) ||
      (command === "default" && agent !== "codex")
    )
      refuse("not_permitted");
    return { method: "agentSession.setOption", fields: { key: "interactionMode", value: command } };
  }
  if (command === "new" && !["codex", "antigravity"].includes(agent)) refuse("not_permitted");
  const name = command === "new" ? "clear" : command;
  if (
    !Array.isArray(options?.conversationCommands) ||
    !options.conversationCommands.includes(name) ||
    (argument && options.compactInstructions !== true)
  )
    refuse("not_permitted");
  if (
    name === "clear" &&
    (page.working !== false ||
      page.latestTurn?.turn?.state === "running" ||
      page.queuedMessages?.length ||
      page.queuePause ||
      page.submissions?.some((s) => s.dispatchState === "pending"))
  )
    refuse("conflict");
  return {
    method: "agentSession.conversationCommand",
    fields: {
      command: name,
      ...(argument ? { instructions: argument } : {}),
      ...(name === "compact" && page.working ? { delivery: "queue-if-active" } : {}),
    },
  };
}

function receipt({ fields }, value) {
  if (fields.command)
    return (
      value?.command === fields.command &&
      value.state === "completed" &&
      !value.error &&
      !value.failure
    );
  if (fields.change) return value?.change === fields.change.kind;
  return value?.key === fields.key && value.value === fields.value;
}

// Resolve the current pane and recheck its epoch and fence at the last read.
// A missing command API must never fall back to sending the command as text.
export function createSlash(call, targetFor) {
  const pending = new Set();
  const attempts = new Map();
  async function run(input, signal) {
    const target = await targetFor(input.id, signal, true);
    if (!call || !target?.sessionId || !target.runtimeId || !target.worktreeId)
      refuse("not_permitted");
    const { runtimeId, sessionId } = target;
    const options = await call(runtimeId, "agentSession.options", { sessionId }, signal);
    const history = await call(
      runtimeId,
      "agentSession.history",
      { sessionId, direction: "tail", limit: 1 },
      signal,
    );
    const page = history?.page;
    if (
      !history?.ok ||
      page?.sessionId !== sessionId ||
      !page.epoch ||
      !Number.isSafeInteger(page.fence) ||
      page.fence < 1 ||
      digest([runtimeId, sessionId, page.epoch, page.fence]) !== input.key ||
      !Array.isArray(page.actionablePromptIds) ||
      page.actionablePromptIds.length ||
      typeof page.working !== "boolean"
    )
      refuse("conflict");
    const op = operation(input, target.agent, options, page);
    const { method, fields } = op;
    if (signal?.aborted) refuse("cancelled");
    const envelope = {
      sessionId,
      clientOperationId: Date.now() + "-" + input.nonce.replaceAll("-", "").toLowerCase(),
      expectedRuntimeFence: page.fence,
      payloadFingerprint: fingerprint(method, sessionId, fields),
    };
    const result = await call(runtimeId, method, { envelope, ...fields }, signal);
    if (result?.ok === false) refuse("conflict");
    if (!result?.ok || !receipt(op, result.value)) refuse("action_failed");
    return { accepted: true, queued: !!result.value.queued };
  }
  return async function slash(input, signal, caller) {
    validate(input);
    if (!caller) refuse("not_permitted");
    if (signal?.aborted) refuse("cancelled");
    const { nonce, id } = input;
    const hash = digest([caller, input]);
    const prior = attempts.get(nonce);
    if (prior) {
      if (prior.hash !== hash) refuse("conflict");
      return prior.promise;
    }
    if (pending.has(id)) refuse("conflict");
    if (attempts.size >= 128) {
      const oldest = [...attempts].find(([, entry]) => entry.done);
      if (!oldest) refuse("rate_limited");
      attempts.delete(oldest[0]);
    }
    pending.add(id);
    const entry = { hash, done: false };
    entry.promise = run(input, signal).finally(() => {
      pending.delete(id);
      entry.done = true;
    });
    attempts.set(nonce, entry);
    return entry.promise;
  };
}
