import { connectLocal } from "./stream-client.mjs";
import { createAgentSessionTextAppendReader } from "./stream-text.mjs";
import { localEndpoint } from "./local.mjs";
import { pairDesktop } from "./auto-pair.mjs";
import { createWelcome } from "./welcome.mjs";

const secretKey = "local-chat-v1";
const rememberKey = "grid.live.remember";
const failure = (code) => Object.assign(new Error(code), { code });

// A live edit can use the current journal revision and sequence. Transport order
// decides between those frames; a different epoch needs a whole new snapshot.
export function mergeEvent(page, event) {
  const prior = page;
  if (event.type === "snapshot" || event.type === "reset") {
    if (!event.page || event.page.sessionId !== event.sessionId || !Array.isArray(event.page.items))
      return null;
    page = { ...event.page, activity: null };
  } else if (event.type === "batch") {
    const batch = event.batch;
    if (
      !page ||
      event.sessionId !== page.sessionId ||
      batch.cursor.epoch !== page.epoch ||
      (page.liveCursor && batch.cursor.sequence < page.liveCursor.sequence)
    )
      return null;
    const byId = new Map(page.items.map((row) => [row.itemId, row]));
    for (const id of batch.removedItemIds) byId.delete(id);
    for (const item of batch.items)
      if ((byId.get(item.itemId)?.revision ?? -1) <= item.revision) byId.set(item.itemId, item);
    const rows = [...byId.values()].sort(
      (a, b) => a.sequence - b.sequence || (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0),
    );
    const subs = new Map((page.submissions ?? []).map((s) => [s.clientMessageId, s]));
    for (const s of batch.submissions) subs.set(s.clientMessageId, s);
    page = {
      ...page,
      items: rows.slice(-200),
      hasOlder: page.hasOlder || rows.length > 200,
      submissions: [...subs.values()].slice(-200),
      liveCursor: batch.cursor,
    };
  } else return null;
  for (const key of [
    "activity",
    "queuedMessages",
    "queuePause",
    "fence",
    "working",
    "actionablePromptIds",
    "asyncQuestionsSkippedThrough",
    "latestTurn",
    "hostNow",
  ])
    if (event[key] !== undefined) page[key] = event[key];
  // Suggestions are ephemeral. A batch at the current cursor may contain only
  // this field. Omission keeps the last value, explicit null retracts it.
  const sameSession = prior && prior.sessionId === page.sessionId && prior.epoch === page.epoch;
  const turnChanged = prior?.latestTurn?.itemId !== page.latestTurn?.itemId;
  const next =
    event.type === "batch" && event.promptSuggestion !== undefined
      ? event.promptSuggestion
      : sameSession && !turnChanged
        ? prior.promptSuggestion
        : null;
  page.promptSuggestion = page.working || page.latestTurn?.turn?.state === "running" ? null : next;
  return page;
}

function connectDesktop(code, runtimeId, onDrop) {
  return connectLocal(code, { runtimeId, port: localEndpoint(runtimeId), onDrop });
}

export function createLive(
  orca,
  pair = pairDesktop,
  { connect = connectDesktop, clock = Date.now } = {},
) {
  const visible = new Map(),
    subscriptions = new Map(),
    dirty = new Set(),
    retry = new Map();
  const maySave = orca.grantedCapabilities?.includes("secrets:own") === true;
  let client,
    runtime,
    credential,
    ready,
    retryAt = 0,
    restoreFailures = 0,
    timer,
    generation = 0,
    saved = false;
  function wake(id) {
    dirty.add(id);
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      const ids = [...dirty];
      dirty.clear();
      if (ids.length) orca.panels.post("grid.changed", { ids });
    }, 90);
    timer.unref?.();
  }
  function stop(id) {
    const sub = subscriptions.get(id);
    if (!sub) return;
    subscriptions.delete(id);
    sub.dispose?.();
    wake(id);
  }
  function shutdown() {
    generation++;
    retry.clear();
    for (const id of subscriptions.keys()) stop(id);
    client?.close();
    client = undefined;
    ready = undefined;
  }
  function prune() {
    const now = Date.now();
    for (const [id, until] of retry) if (until <= now) retry.delete(id);
    for (const [panel, v] of visible) if (v.until <= now) visible.delete(panel);
    for (const [id] of subscriptions)
      if (![...visible.values()].some((v) => v.ids.has(id))) stop(id);
  }
  const cleanup = setInterval(prune, 5000);
  cleanup.unref?.();
  function show({ ids }, panel) {
    if (
      !panel ||
      !Array.isArray(ids) ||
      ids.length > 6 ||
      !ids.every((id) => typeof id === "string" && /^[\w-]{8,128}$/.test(id))
    )
      throw failure("invalid_params");
    if (ids.length) visible.set(panel, { ids: new Set(ids), until: Date.now() + 30000 });
    else visible.delete(panel);
    prune();
    return {};
  }
  async function secureStorage() {
    if (!maySave) return false;
    try {
      return (await orca.host.call("secrets.protection")).status === "os-keyring";
    } catch {
      return false;
    }
  }
  async function remembered() {
    return (await orca.storage?.get(rememberKey)) === true;
  }
  async function configured() {
    // A missing or unreadable secret must still expose Disconnect and block new grants.
    return !!(client || credential || saved || (await remembered().catch(() => true)));
  }
  function restoreFailure(code) {
    const rejected = ["not_permitted", "invalid_params", "conflict"].includes(code);
    restoreFailures++;
    retryAt = rejected ? Infinity : clock() + 8000;
  }
  async function forget() {
    const removed = await Promise.allSettled([
      orca.storage?.delete(rememberKey),
      maySave && orca.secrets.delete(secretKey),
    ]);
    if (removed.some((result) => result.status === "rejected")) throw failure("unavailable");
    saved = false;
  }
  async function start(runtimeId, manual, remember) {
    const seq = generation;
    if (!manual && credential === undefined && maySave) {
      if (!(await remembered())) {
        if (seq === generation) credential = null;
        return;
      }
      if (seq !== generation) return;
      if (!(await secureStorage())) throw failure("unavailable");
      if (seq !== generation) return;
      const stored = await orca.secrets.get(secretKey);
      if (seq !== generation) return;
      credential =
        typeof stored === "string" && stored.startsWith("grid-local-v1:") ? stored : null;
      saved = !!credential;
    }
    const code = manual || credential;
    if (!code) return;
    const result = await connect(code, runtimeId, (reason) => {
      if (seq !== generation) return;
      shutdown();
      restoreFailure(reason);
    });
    if (seq !== generation) {
      result.close();
      return;
    }
    client = result;
    credential = client.credential;
    retryAt = 0;
    if (manual && maySave) {
      try {
        const persist = remember && (await secureStorage());
        if (generation !== seq) return;
        if (persist) {
          await orca.secrets.set(secretKey, credential);
          if (generation !== seq) return;
          await orca.storage.set(rememberKey, true);
          saved = true;
        } else if (!remember && (saved || (await remembered())) && generation === seq)
          await forget();
        else saved = false;
      } catch {
        saved = false;
      }
    }
    for (const v of visible.values()) for (const id of v.ids) wake(id);
  }
  function ensure(runtimeId, code, remember = false) {
    if (!runtimeId) throw failure("unavailable");
    if (runtimeId !== runtime || code) {
      shutdown();
      runtime = runtimeId;
      retryAt = 0;
      restoreFailures = 0;
    }
    if (
      !client &&
      !ready &&
      clock() >= retryAt &&
      (credential || code || (maySave && credential === undefined))
    ) {
      const seq = generation;
      ready = start(runtimeId, code, remember)
        .catch((e) => {
          if (generation === seq) {
            if (code) retryAt = clock() + 8000;
            else restoreFailure(e?.code);
          }
          if (code)
            throw failure(
              ["invalid_params", "conflict", "not_permitted"].includes(e?.code)
                ? e.code
                : "unavailable",
            );
        })
        .finally(() => {
          if (generation === seq) ready = undefined;
        });
    }
    return ready;
  }
  function watch(id, target, caller) {
    if (!target?.runtimeId || !visible.get(caller)?.ids.has(id)) return;
    if (!client && runtime === target.runtimeId && restoreFailures >= 3) return;
    void ensure(target.runtimeId);
    if (!client || retry.get(id) > Date.now()) return;
    const prior = subscriptions.get(id);
    if (prior && prior.sessionId === target.sessionId) return prior.page;
    stop(id);
    if (subscriptions.size >= 24) return;
    const sub = { sessionId: target.sessionId, worktreeId: target.worktreeId, page: null };
    const decode = createAgentSessionTextAppendReader({});
    subscriptions.set(id, sub);
    try {
      sub.dispose = client.subscribe(target.sessionId, (wire) => {
        if (subscriptions.get(id) !== sub) return;
        try {
          const event = decode(wire);
          const next = event && mergeEvent(sub.page, event);
          if (!next) {
            retry.set(id, Date.now() + 8000);
            stop(id);
            return;
          }
          sub.page = next;
          restoreFailures = 0;
          wake(id);
        } catch {
          retry.set(id, Date.now() + 8000);
          stop(id);
        }
      });
    } catch {
      retry.set(id, Date.now() + 8000);
      stop(id);
    }
  }
  function reconcile(runtimeId, targets) {
    if (attempt && runtimeId !== attempt.runtimeId) attempt.controller.abort();
    if (runtime && runtimeId !== runtime) shutdown();
    for (const [id, sub] of subscriptions) {
      const current = targets.get(id);
      if (!current || current.sessionId !== sub.sessionId || current.worktreeId !== sub.worktreeId)
        stop(id);
    }
  }
  let configuring = false,
    attempt,
    issue;
  const welcome = createWelcome(orca.storage, {
    isBusy: () => !!(configuring || attempt || client || credential || saved),
    remembered,
    secureStorage,
  });
  async function beginPairing(runtimeId, remember) {
    if (!runtimeId || process.platform !== "darwin") throw failure("not_available");
    if (attempt) return;
    await ensure(runtimeId);
    if (await configured()) {
      issue = "already_linked";
      return;
    }
    issue = undefined;
    const controller = new AbortController();
    attempt = { runtimeId, controller };
    void pair(runtimeId, controller.signal, async (link) => {
      if (controller.signal.aborted || runtime !== runtimeId || credential || client || saved)
        throw failure("conflict");
      await ensure(runtimeId, link, remember);
      if (!client) throw failure("unavailable");
    })
      .catch((error) => {
        issue = error.code;
      })
      .finally(() => {
        attempt = undefined;
      });
  }
  async function configure(input, runtimeId) {
    if (configuring) throw failure("conflict");
    configuring = true;
    try {
      return await change(input, runtimeId);
    } finally {
      configuring = false;
    }
  }
  async function change(input, runtimeId) {
    if (attempt && !["auto", "status"].includes(input?.action)) throw failure("busy");
    if (input?.action === "auto") {
      if (input.code !== undefined || typeof input.remember !== "boolean")
        throw failure("invalid_params");
      await beginPairing(runtimeId, input.remember);
    } else if (input?.action === "disconnect") {
      issue = undefined;
      shutdown();
      credential = null;
      await forget();
      await welcome.finish().catch(() => {});
    } else if (input?.action === "connect") {
      if (
        typeof input.code !== "string" ||
        !input.code.startsWith("orca://pair?") ||
        input.code.length > 32768
      )
        throw failure("invalid_params");
      issue = undefined;
      await ensure(runtimeId, input.code, input.remember === true);
      if (!client) throw failure("unavailable");
    } else if (input?.action !== "status") throw failure("invalid_params");
    else if (!attempt && !client && runtimeId) await ensure(runtimeId);
    const canSave = await secureStorage();
    const hasConnection = await configured();
    const problem = hasConnection && !client ? "restore_failed" : issue;
    return {
      connected: !!client,
      saved,
      canSave,
      configured: hasConnection,
      auto: process.platform === "darwin" && !hasConnection,
      ...(attempt ? { issue: "pending" } : !client && problem ? { issue: problem } : {}),
    };
  }
  return {
    show,
    welcome: welcome.request,
    watch,
    reconcile,
    configure,
    dispose: () => {
      attempt?.controller.abort();
      clearInterval(cleanup);
      shutdown();
      clearTimeout(timer);
      credential = null;
    },
  };
}
