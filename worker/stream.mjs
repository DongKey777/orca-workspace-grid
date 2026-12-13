import { retainedRoster } from "./history-detail.mjs";
import { randomUUID } from "node:crypto";
import { replyAppend, joinAppend } from "./live-append.mjs";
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
      ...(rows.length > 200 || batch.removedItemIds.length
        ? { subagentRoster: retainedRoster(page, rows.slice(0, -200), batch.removedItemIds) }
        : {}),
      hasOlder: page.hasOlder || rows.length > 200,
      submissions: [...subs.values()].slice(-200),
      liveCursor: batch.cursor,
    };
  } else return null;
  for (const key of [
    "activity",
    "backgroundTasks",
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

const permanent = (reason) =>
  ["not_permitted", "unauthorized", "invalid_params", "conflict"].includes(reason);

// Match Orca's structured-agent-session-reconnect scheduler. Short-lived
// reconnects count as another failure even if they sent an initial snapshot.
function createRetry(clock, setTimer, clearTimer, again) {
  let timer,
    deliveringSince,
    until = 0,
    delay = 750;
  function pause() {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
  }
  function reset() {
    pause();
    deliveringSince = undefined;
    delay = 750;
    until = 0;
  }
  function fail(reason, active = true) {
    pause();
    if (deliveringSince !== undefined && clock() - deliveringSince >= 10000) delay = 750;
    deliveringSince = undefined;
    if (permanent(reason)) {
      until = Infinity;
      return;
    }
    const wait = delay;
    until = clock() + wait;
    delay = Math.min(wait * 2, 30000);
    if (!active) return;
    const handle = setTimer(() => {
      if (timer !== handle) return;
      timer = undefined;
      until = 0;
      again();
    }, wait);
    timer = handle;
    timer.unref?.();
  }
  return {
    fail,
    pause,
    reset,
    get rejected() {
      return until === Infinity;
    },
    get pending() {
      return until > 0 && until !== Infinity;
    },
    begin() {
      if (clock() < until) return false;
      pause();
      until = 0;
      return true;
    },
    delivered() {
      deliveringSince ??= clock();
    },
    resume() {
      if (!until || until === Infinity) return;
      reset();
      again();
    },
  };
}

export function createLive(
  orca,
  pair = pairDesktop,
  {
    connect = connectDesktop,
    clock = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = {},
) {
  const visible = new Map(),
    subscriptions = new Map(),
    dirty = new Map();
  const maySave = orca.grantedCapabilities?.includes("secrets:own") === true;
  let client,
    runtime,
    credential,
    ready,
    offline = false,
    disposed = false,
    inventory,
    timer,
    generation = 0,
    saved = false;
  function isShown(id) {
    for (const v of visible.values())
      if (v.until > clock() && (id === undefined || v.ids.has(id))) return true;
    return false;
  }
  const hostRetry = createRetry(clock, setTimer, clearTimer, () => {
    if (!disposed && !offline && runtime && isShown()) void ensure(runtime);
  });
  function confirm(id, panel, frame) {
    const lease = visible.get(panel);
    if (
      lease?.ids.has(id) &&
      lease.until > clock() &&
      frame?.liveRevision &&
      subscriptions.get(id)?.page === frame
    )
      lease.confirmed.set(id, frame.liveRevision);
  }
  function wake(id, append) {
    if (disposed) return;
    dirty.set(id, dirty.has(id) ? joinAppend(dirty.get(id), append) : append);
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      const ids = [...dirty.keys()];
      // Never broadcast text. A single visible editor can receive small appends
      // based on a confirmed read. Multiple viewers share an ID-only notification.
      const [panel, lease] = visible.size === 1 ? visible.entries().next().value : [];
      const appends = [];
      if (!offline && lease && lease.until > clock()) {
        for (const [id, patch] of dirty) {
          if (
            patch &&
            lease.ids.has(id) &&
            lease.confirmed.get(id) === patch.from &&
            subscriptions.get(id)?.page?.liveRevision === patch.to
          )
            appends.push({ id, ...patch });
        }
      }
      dirty.clear();
      if (disposed || !ids.length) return;
      if (appends.length && Buffer.byteLength(JSON.stringify({ ids, appends })) < 240 * 1024) {
        orca.panels?.post("grid.changed", { ids, appends }, { panel });
        for (const { id, to } of appends) lease.confirmed.set(id, to);
      } else orca.panels?.post("grid.changed", { ids });
    }, 90);
    timer.unref?.();
  }
  function stop(id) {
    const sub = subscriptions.get(id);
    if (!sub) return;
    subscriptions.delete(id);
    sub.retry.pause();
    sub.dispose?.();
    wake(id);
  }
  function shutdown() {
    generation++;
    hostRetry.pause();
    for (const id of subscriptions.keys()) stop(id);
    client?.close();
    client = undefined;
    ready = undefined;
  }
  function prune() {
    const now = clock();
    for (const [panel, v] of visible) if (v.until <= now) visible.delete(panel);
    for (const id of subscriptions.keys()) if (!isShown(id)) stop(id);
    if (!visible.size) {
      hostRetry.pause();
      if (ready && !client && !configuring && !attempt) shutdown();
    }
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
    if (disposed) throw failure("cancelled");
    // Expire old leases before renewing, including after the Mac wakes.
    prune();
    const wasShown = isShown();
    if (ids.length) {
      const confirmed = visible.get(panel)?.confirmed ?? new Map();
      for (const id of confirmed.keys()) if (!ids.includes(id)) confirmed.delete(id);
      visible.set(panel, { ids: new Set(ids), until: clock() + 30000, confirmed });
    } else visible.delete(panel);
    prune();
    if (!wasShown && ids.length && !offline) hostRetry.resume();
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
    hostRetry.fail(code, !disposed && !offline && isShown());
    if (hostRetry.rejected) for (const v of visible.values()) for (const id of v.ids) wake(id);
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
    if (disposed) throw failure("cancelled");
    if (!runtimeId) throw failure("unavailable");
    if (inventory && inventory.runtimeId !== runtimeId) throw failure("conflict");
    if (runtimeId !== runtime || code) {
      shutdown();
      runtime = runtimeId;
      if (code || !hostRetry.rejected) hostRetry.reset();
    }
    if (
      !client &&
      !ready &&
      (credential || code || (maySave && credential === undefined)) &&
      hostRetry.begin()
    ) {
      const seq = ++generation;
      ready = start(runtimeId, code, remember)
        .catch((e) => {
          // Pairing tickets are single-use. Only retry a verified runtime credential.
          if (generation === seq && !code) restoreFailure(e?.code);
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
  const sameTarget = (a, b) =>
    !!a && !!b && a.sessionId === b.sessionId && a.worktreeId === b.worktreeId;
  function watch(id, target, caller) {
    const lease = visible.get(caller);
    if (
      disposed ||
      !target?.runtimeId ||
      !target.sessionId ||
      !lease?.ids.has(id) ||
      lease.until <= clock()
    )
      return;
    if (
      inventory &&
      (inventory.runtimeId !== target.runtimeId || !sameTarget(inventory.targets.get(id), target))
    )
      return;
    const prior = subscriptions.get(id);
    if (prior && runtime === target.runtimeId && sameTarget(prior, target)) return prior.page;
    stop(id);
    if (offline) return;
    void ensure(target.runtimeId);
    if (!client || subscriptions.size >= 24) return;
    const owner = client;
    const sub = {
      sessionId: target.sessionId,
      worktreeId: target.worktreeId,
      page: null,
      stream: 0,
      retry: createRetry(clock, setTimer, clearTimer, subscribe),
    };
    const current = () => !disposed && subscriptions.get(id) === sub && client === owner;
    function subscribe() {
      if (!current() || !isShown(id) || offline || !sub.retry.begin()) return;
      const stream = ++sub.stream;
      const decode = createAgentSessionTextAppendReader({});
      function lost(reason) {
        if (!current() || sub.stream !== stream) return;
        sub.stream++;
        sub.dispose?.();
        sub.dispose = undefined;
        sub.page = null;
        sub.retry.fail(reason, !offline && isShown(id));
        wake(id);
      }
      try {
        const dispose = owner.subscribe(target.sessionId, (wire) => {
          if (!current() || sub.stream !== stream) return;
          try {
            const event = decode(wire);
            const next =
              event && event.sessionId === target.sessionId && mergeEvent(sub.page, event);
            if (!next) return lost();
            next.liveRevision = randomUUID();
            const append = replyAppend(sub.page, next, event);
            sub.page = next;
            hostRetry.delivered();
            sub.retry.delivered();
            wake(id, append);
          } catch {
            lost();
          }
        });
        if (current() && sub.stream === stream) sub.dispose = dispose;
        else dispose?.();
      } catch (error) {
        lost(error?.code);
      }
    }
    subscriptions.set(id, sub);
    subscribe();
    return sub.page;
  }
  function reconcile(runtimeId, targets) {
    if (disposed) return;
    if (attempt && runtimeId !== attempt.runtimeId) attempt.controller.abort();
    inventory = { runtimeId, targets };
    const back = offline;
    offline = false;
    if (runtime && runtimeId !== runtime) {
      shutdown();
      runtime = runtimeId;
      if (!hostRetry.rejected) hostRetry.reset();
      if (runtime && isShown()) void ensure(runtime);
    }
    for (const [id, sub] of subscriptions) {
      if (!sameTarget(targets.get(id), sub)) stop(id);
      else if (back) sub.retry.resume();
    }
    if (back && isShown()) hostRetry.resume();
  }
  function hostUnavailable() {
    if (disposed) return;
    offline = true;
    hostRetry.pause();
    for (const sub of subscriptions.values()) sub.retry.pause();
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
    if (disposed || runtime !== runtimeId) throw failure("cancelled");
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
    if (disposed) throw failure("cancelled");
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
      hostRetry.reset();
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
    const problem =
      hasConnection && !client
        ? hostRetry.pending && isShown()
          ? "reconnecting"
          : "restore_failed"
        : issue;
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
    confirm,
    reconcile,
    offline: hostUnavailable,
    configure,
    dispose: () => {
      disposed = true;
      visible.clear();
      dirty.clear();
      inventory = undefined;
      attempt?.controller.abort();
      clearInterval(cleanup);
      shutdown();
      clearTimeout(timer);
      credential = null;
    },
  };
}
