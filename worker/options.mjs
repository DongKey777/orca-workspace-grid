import { createHash, randomUUID } from "node:crypto";
import { fingerprint } from "./queue-model.mjs";

const SESSION = /^[A-Za-z0-9_-]{8,128}$/;
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const valid = (value, max = 256) =>
  typeof value === "string" &&
  !!value &&
  value.length <= max &&
  value.trim() === value &&
  !/[\x00-\x1f\x7f]/.test(value);
function refuse(code) {
  throw Object.assign(new Error(code), { code });
}
function check(signal) {
  if (signal?.aborted) refuse("cancelled");
}

function choices(rows, key) {
  const unique = new Map();
  for (const row of rows) {
    const value = row?.[key];
    if (!valid(value, key === "id" ? 256 : 64) || unique.has(value)) continue;
    const choice = { [key]: value, label: valid(row.label, 512) ? row.label : value };
    if (key === "id") {
      const levels = Array.isArray(row.efforts) ? row.efforts : [];
      const extra = Array.isArray(row.chatEfforts) ? row.chatEfforts : [];
      choice.efforts = row.effortsKnown === false ? [] : choices([...levels, ...extra], "value");
      if (choice.efforts.some((e) => e.value === row.defaultEffort))
        choice.defaultEffort = row.defaultEffort;
    }
    unique.set(value, choice);
  }
  return [...unique.values()];
}

function project(target, raw) {
  const current = raw?.current;
  if (
    !current ||
    typeof current !== "object" ||
    Array.isArray(current) ||
    !Array.isArray(raw.models)
  )
    refuse("unavailable");
  const view = {
    agent: target.agent,
    models: raw.modelsKnown === false ? [] : choices(raw.models, "id"),
  };
  for (const name of ["model", "effort", "fallbackModel", "reportedEffort"]) {
    if (valid(current[name])) view[name] = current[name];
  }
  if (valid(current.permissionMode, 64)) {
    view.permissionSource = current.permissionMode;
    view.permission =
      current.permissionMode === "own" && valid(current.reportedPermissionMode, 64)
        ? current.reportedPermissionMode
        : current.permissionMode;
  }
  if (Buffer.byteLength(JSON.stringify(view)) > 800000) refuse("too_large");
  return view;
}

export function createOptions(call, targetFor) {
  const cache = new Map();
  const reads = new Map();
  const writes = new Set();

  async function read(target, owner, signal) {
    const { runtimeId, sessionId } = target;
    const [raw, history] = await Promise.all([
      call(runtimeId, "agentSession.options", { sessionId }, signal),
      call(runtimeId, "agentSession.history", { sessionId, direction: "tail", limit: 1 }, signal),
    ]);
    const page = history?.page;
    if (
      !history?.ok ||
      page?.sessionId !== sessionId ||
      !page.epoch ||
      !Number.isSafeInteger(page.fence) ||
      page.fence <= 0
    )
      refuse("conflict");
    const view = project(target, raw);
    const version = hash([owner, page.epoch, page.fence, view]);
    return { view: { ...view, version }, fence: page.fence };
  }

  return async function options(input, signal) {
    const { id, action, key, value, version } = input ?? {};
    const set = action === "set";
    const allowed = set ? ["id", "action", "key", "value", "version"] : ["id", "action"];
    if (
      (!set && action !== "get") ||
      typeof id !== "string" ||
      !SESSION.test(id) ||
      id.startsWith("term_") ||
      Object.keys(input).some((k) => !allowed.includes(k)) ||
      (set &&
        ((key !== "model" && key !== "effort") ||
          !valid(value, key === "model" ? 256 : 64) ||
          typeof version !== "string" ||
          !/^[a-f0-9]{64}$/.test(version)))
    )
      refuse("invalid_params");
    check(signal);
    const target = await targetFor(id, signal, set);
    check(signal);
    if (
      !target ||
      !valid(target.sessionId, 128) ||
      !SESSION.test(target.sessionId) ||
      target.sessionId.startsWith("term_") ||
      !valid(target.agent, 80) ||
      !valid(target.runtimeId) ||
      !target.worktreeId
    )
      refuse("not_permitted");
    const { runtimeId, sessionId, agent, worktreeId } = target;
    const owner = hash([runtimeId, id, sessionId, agent, worktreeId]);
    if (writes.has(owner)) refuse("conflict");
    if (!set) {
      const old = cache.get(owner);
      if (old && Date.now() < old.expires) return old.view;
      if (!reads.has(owner)) {
        // A single reader closing must not cancel another pane's pending read.
        const pending = read(target, owner)
          .then(({ view }) => {
            if (reads.get(owner) !== pending) refuse("conflict");
            if (cache.size >= 24) cache.delete(cache.keys().next().value);
            cache.set(owner, { view, expires: Date.now() + 3000 });
            return view;
          })
          .finally(() => {
            if (reads.get(owner) === pending) reads.delete(owner);
          });
        reads.set(owner, pending);
      }
      const view = await reads.get(owner);
      check(signal);
      return view;
    }
    writes.add(owner);
    reads.delete(owner);
    cache.delete(owner);
    try {
      const before = await read(target, owner, signal);
      check(signal);
      const { view } = before;
      if (view.version !== version) refuse("conflict");
      const supported =
        key === "model"
          ? view.models.some((m) => m.id === value)
          : view.models.find((m) => m.id === view.model)?.efforts.some((e) => e.value === value);
      if (!supported) refuse("not_permitted");
      if (view[key] === value) return view;
      const method = "agentSession.setOption";
      const fields = { key, value };
      const envelope = {
        sessionId,
        clientOperationId: Date.now() + "-" + randomUUID().replaceAll("-", ""),
        expectedRuntimeFence: before.fence,
        payloadFingerprint: fingerprint(method, sessionId, fields),
      };
      const result = await call(runtimeId, method, { envelope, ...fields }, signal);
      if (result?.ok !== true || result.value?.key !== key || result.value?.value !== value)
        refuse("action_failed");
      check(signal);
      const after = await read(target, owner, signal);
      if (after.fence !== before.fence || after.view[key] !== value) refuse("conflict");
      return after.view;
    } finally {
      writes.delete(owner);
    }
  };
}
