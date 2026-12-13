import { createChangedAccess } from "./changed-access.mjs";
import { createFind } from "./find.mjs";
import { createSessionActions } from "./session-actions.mjs";
import { setTimeout as waitForHost } from "node:timers/promises";
import { createHistoryDetails } from "./history-detail.mjs";
import { createSlash } from "./slash.mjs";
import { createQuestions } from "./questions.mjs";
import {
  localTargets,
  nativeHistory,
  tail,
  queueActions,
  stopTurn,
  liveContext,
} from "./native-chat.mjs";
import { imageService } from "./images.mjs";
import { createPreviews } from "./attachment-preview.mjs";
import { createUploads } from "./uploads.mjs";
import { createOptions } from "./options.mjs";
import { createOlder } from "./older.mjs";
import { createFileSaves } from "./file-save.mjs";
import { openChatFile } from "./file-open.mjs";
import { createHash } from "node:crypto";

const SESSION = /^[A-Za-z0-9_-]{8,128}$/;
const NONCE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const MAX_RESPONSE = 850_000;
const MAX_SENDS = 512;
const LIST_TTL_MS = 1000;
const READ_CHECK_TTL_MS = 6000;

export function failure(code) {
  return Object.assign(new Error(code), { code });
}

function validate(input, fields) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !fields.includes(k))
  )
    throw failure("invalid_params");
  if (
    fields.includes("id") &&
    (typeof input.id !== "string" || !SESSION.test(input.id) || input.id.startsWith("term_"))
  )
    throw failure("invalid_params");
}

function check(signal) {
  if (signal?.aborted) throw failure("cancelled");
}

function pool(run) {
  const queue = [];
  let active = 0;
  function pump() {
    while (active < 3 && queue.length) {
      const job = queue.shift();
      active++;
      Promise.resolve()
        .then(() => {
          check(job.signal);
          return run(job.args);
        })
        .then(job.resolve, job.reject)
        .finally(() => {
          active--;
          pump();
        });
    }
  }
  return (args, signal) =>
    new Promise((resolve, reject) => {
      if (queue.length >= 18) throw failure("rate_limited");
      const job = { args, signal, resolve, reject };
      if (args[0] === "send") queue.unshift(job);
      else queue.push(job);
      pump();
    });
}

function label(s, max = 220) {
  return typeof s === "string" ? s.slice(0, max) : "";
}

function locationLabel(value) {
  if (typeof value !== "string") return "";
  // A path sometimes stands in for a display name. Only show its last component.
  const normalized = value.replaceAll("\\", "/");
  if (!/^(?:[a-z]:|~)?\//i.test(normalized)) return label(value);
  return label(normalized.replace(/\/+$/, "").split("/").at(-1));
}

function projectLabel(row) {
  const repo = locationLabel(row.repo);
  if (repo) return repo;
  if (typeof row.worktreeId !== "string") return "";
  // Older hosts omit repo on agent.list. Recognize Orca's workspaces/<project>/<worktree> convention.
  const [, path] = row.worktreeId.split("::", 2);
  const project = path?.replaceAll("\\", "/").match(/(?:^|\/)workspaces\/([^/]+)\/[^/]/)?.[1];
  return locationLabel(project);
}

function identity(host, raw) {
  if (typeof raw !== "string" || !raw) return;
  return createHash("sha256")
    .update(JSON.stringify([host ?? "local", raw]))
    .digest("hex")
    .slice(0, 24);
}

function inventory(data, bindings) {
  if (!Array.isArray(data?.agents)) throw failure("action_failed");
  const allowed = new Map();
  const terminals = new Set();
  for (const a of data.agents) {
    const id = a?.orcaSessionId;
    if (typeof id !== "string" || !SESSION.test(id) || id.startsWith("term_")) continue;
    if (a.kind !== "chat") {
      terminals.add(id);
      continue;
    }
    const updatedAt = Number.isFinite(a.updatedAt) ? a.updatedAt : 0;
    if ((allowed.get(id)?.updatedAt ?? -1) > updatedAt) continue;
    const project = projectLabel(a);
    const workspaceId = identity(a.hostId, a.worktreeId);
    const repository =
      typeof a.worktreeId === "string" && a.worktreeId.includes("::")
        ? a.worktreeId.split("::", 1)[0]
        : undefined;
    const projectId = identity(a.hostId, a.projectId ?? a.repoId ?? repository ?? a.repo);
    bindings.set(id, [a.hostId ?? "local", a.worktreeId, a.agent]);
    allowed.set(id, {
      id,
      title: label(a.title),
      agent: label(a.agent, 80),
      workspace: locationLabel(a.workspace),
      ...(project ? { project } : {}),
      ...(projectId ? { projectId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      state: label(a.state, 32),
      updatedAt,
    });
  }
  for (const id of terminals) allowed.delete(id);
  const sessions = Array.from(allowed.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  const groups = new Map();
  const labelKey = (s) => JSON.stringify([s.project, s.workspace]);
  for (const s of sessions) {
    const k = labelKey(s);
    if (!groups.has(k)) groups.set(k, new Set());
    groups.get(k).add(s.workspaceId || s.projectId);
  }
  for (const s of sessions)
    if (groups.get(labelKey(s)).size > 1)
      s.disambiguator = (s.workspaceId || s.projectId || s.id).slice(0, 6);
  if (Buffer.byteLength(JSON.stringify(sessions)) > MAX_RESPONSE) throw failure("too_large");
  const partial = !!(data.truncated || data.hostScope?.omittedHostIds?.length);
  return { sessions, ...(partial ? { partial } : {}) };
}

function project(entry) {
  if (!entry || typeof entry !== "object") return null;
  const { kind } = entry;
  if (kind === "subagent") return entry;
  const body = { kind };
  if (entry.roster) body.roster = entry.roster;
  if (entry.embeddedCalls?.length) body.embeddedCalls = entry.embeddedCalls;
  if (entry.revision) body.revision = entry.revision;
  if (entry.hostTruncated) body.hostTruncated = true;
  if (entry.steering) body.steering = true;
  if (entry.recallable === false) body.recallable = false;
  if (entry.images?.length) body.images = entry.images;
  if (entry.files?.length && entry.role === "user") body.files = entry.files;
  if (entry.itemId) body.itemId = label(entry.itemId, 512);
  if (Number.isSafeInteger(entry.sequence)) body.sequence = entry.sequence;
  if (entry.turn === null || (typeof entry.turn === "string" && /^[a-f0-9]{64}$/.test(entry.turn)))
    body.turn = entry.turn;
  if (
    body.turn &&
    Number.isSafeInteger(entry.settled?.seconds) &&
    entry.settled.seconds >= 0 &&
    ["done", "stopped", "failed"].includes(entry.settled.outcome)
  )
    body.settled = { seconds: entry.settled.seconds, outcome: entry.settled.outcome };
  if (Number.isSafeInteger(entry.timestamp) && entry.timestamp > 0 && entry.timestamp <= 8.64e15)
    body.timestamp = entry.timestamp;
  if (kind === "tool") {
    if (entry.changed?.length) body.changed = entry.changed;
    if (entry.file) body.file = entry.file;
    body.name = label(entry.name, 512);
    if (entry.state) body.state = label(entry.state, 48);
    if (entry.detail) body.detail = label(entry.detail, 6000);
    if (entry.output) body.output = label(entry.output, 12000);
    if (entry.detail?.length > 6000 || entry.output?.length > 12000) body.shortened = true;
  } else if (["message", "error", "approval", "question"].includes(kind)) {
    if (kind === "question" && entry.receipt) body.receipt = label(entry.receipt, 16000);
    if (kind === "message") body.role = label(entry.role, 48);
    if (kind === "approval" || kind === "question") body.pending = entry.pending === true;
    body.text = label(entry.text, 100000);
    if (body.text.length !== entry.text?.length) body.shortened = true;
  } else return null;
  if (entry.shortened) body.shortened = true;
  return body;
}

function history(id, result, limit) {
  if (result?.kind !== "chat" || result.orcaSessionId !== id) throw failure("conflict");
  if (!Array.isArray(result.entries)) throw failure("action_failed");
  const entries = [];
  let available =
    MAX_RESPONSE -
    (result.workers ? Buffer.byteLength(JSON.stringify(result.workers)) : 0) -
    (result.queue ? Buffer.byteLength(JSON.stringify(result.queue)) : 0) -
    (result.question ? Buffer.byteLength(JSON.stringify(result.question)) : 0);
  // A child feed belongs to a single disclosure. Its steps should not push
  // parent commands out of the summary. The byte cap still applies to both.
  let truncated = Boolean(result.limited);
  let foreground = 0;
  for (let index = result.entries.length - 1; index >= 0; index--) {
    const raw = result.entries[index];
    if (!(raw?.kind === "subagent" && raw.agentKey) && ++foreground > limit) {
      truncated = true;
      break;
    }
    const entry = project(raw);
    if (!entry) {
      truncated = true;
      continue;
    }
    available -= Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (available < 0) {
      truncated = true;
      break;
    }
    if (entry.shortened) truncated = true;
    entries.push(entry);
  }
  const page = {
    id,
    ...(result.scope ? { scope: result.scope } : {}),
    ...(result.scope && result.draftKey ? { draftKey: result.draftKey } : {}),
    ...(result.state ? { state: label(result.state, 32) } : {}),
    entries: entries.reverse(),
    ...(result.workers?.length ? { workers: result.workers } : {}),
    ...(result.queue ? { queue: result.queue } : {}),
    ...(result.scope && result.question ? { question: result.question } : {}),
    ...(result.startedAt ? { startedAt: result.startedAt } : {}),
    ...(result.activity ? { activity: result.activity } : {}),
    ...(result.turnKey ? { turnKey: result.turnKey } : {}),
    ...(result.activeTurn ? { activeTurn: result.activeTurn } : {}),
    ...(result.live ? { live: true } : {}),
    ...(result.live && result.promptSuggestion
      ? { promptSuggestion: result.promptSuggestion }
      : {}),
    truncated,
  };
  const version = createHash("sha256").update(JSON.stringify(page)).digest("hex");
  const clipped = result.entries.length > entries.length;
  const edge = result.epoch && {
    epoch: result.epoch,
    sessionId: undefined,
    hasOlder: !!result.limited || clipped,
    items: [{ sequence: clipped ? entries[0]?.sequence : result.firstSequence }],
  };
  return { ...page, version, edge };
}

export function createGrid(run, native, live, cli, gridWorkspace, storage, openWorkspace) {
  const call = pool(run);
  const reads = new Map();
  const sends = new Map();
  const pending = new Set();
  const receipts = new Map();
  const waiting = new Set();
  let cached, listing;
  let generation = 0;
  function list(input = {}, signal) {
    validate(input, ["fresh"]);
    if (input.fresh !== undefined && typeof input.fresh !== "boolean")
      throw failure("invalid_params");
    check(signal);
    if (!input.fresh && !listing && cached && Date.now() - cached.at < LIST_TTL_MS) {
      return Promise.resolve(cached.rows);
    }
    if (!listing) {
      listing = call(["list"])
        .then((data) => sessionAction.overlay(data))
        .then((data) => {
          const bindings = new Map();
          const rows = inventory(data, bindings);
          const targets = localTargets(data);
          // /clear can replace a conversation without replacing its visible tab.
          // Keep a generation only while the same chat stays continuously present.
          const owners = new Map();
          for (const { id } of rows.sessions) {
            const key = JSON.stringify([
              data.runtimeId,
              targets.get(id)?.sessionId,
              ...bindings.get(id),
            ]);
            const previous = cached?.owners.get(id);
            owners.set(id, previous?.key === key ? previous : { key, generation: ++generation });
          }
          cached = { rows, targets, runtimeId: data.runtimeId, at: Date.now(), owners };
          live?.reconcile(data.runtimeId, cached.targets);
          return rows;
        })
        .catch((error) => {
          live?.offline?.();
          throw error;
        })
        .finally(() => {
          listing = undefined;
        });
    }
    return listing;
  }

  async function requireChat(id, signal, fresh) {
    check(signal);
    // Repeated reads of a known chat need no full listing between the editor's inventory polls.
    if (!fresh && !listing && cached?.owners.has(id) && Date.now() - cached.at < READ_CHECK_TTL_MS)
      return;
    const { sessions } = await list({ fresh }, signal);
    check(signal);
    if (!sessions.some((row) => row.id === id)) throw failure("not_permitted");
  }

  const targetFor = async (id, signal, fresh = true) => {
    await requireChat(id, signal, fresh);
    return cached?.targets.get(id);
  };
  const find = createFind(native, targetFor);
  const sessionAction = createSessionActions(native, targetFor);
  const options = createOptions(native, targetFor);
  const details = createHistoryDetails(native, targetFor);
  const slash = createSlash(native, targetFor);
  const questions = createQuestions(native, targetFor, tail, storage, (...args) =>
    uploads.resolve(...args),
  );
  async function answer(input, signal, caller) {
    validate(input, ["id", "key", "nonce", "action", "answers"]);
    check(signal);
    return questions.answer(input, signal, caller);
  }
  const previews = createPreviews(native, targetFor);
  const pages = createOlder(native, targetFor);
  const checkLive = liveContext(native);
  const changes = createChangedAccess(native);
  const save = createFileSaves(targetFor, native, cli, changes);
  async function saveFile(input, signal, caller) {
    validate(input, [
      "id",
      "scope",
      "href",
      "fromChange",
      "revision",
      "nonce",
      "offset",
      "size",
      "content",
    ]);
    check(signal);
    return save(input, signal, caller);
  }
  async function openFile(input, signal, caller) {
    validate(input, ["id", "scope", "href", "fromChange", "destination"]);
    check(signal);
    return openChatFile(input, signal, targetFor, native, cli, { gridWorkspace, caller, changes });
  }
  async function reveal(input, signal) {
    validate(input, ["id", "key"]);
    const t = await targetFor(input.id, signal);
    if (!t || !native || typeof input.key !== "string") throw failure("not_permitted");
    const history = await native(
      t.runtimeId,
      "agentSession.history",
      { sessionId: t.sessionId, direction: "tail", limit: 1 },
      signal,
    );
    const page = history?.page;
    if (
      !history?.ok ||
      page?.sessionId !== t.sessionId ||
      createHash("sha256")
        .update(JSON.stringify([t.runtimeId, t.sessionId, page.epoch, page.fence]))
        .digest("hex") !== input.key
    )
      throw failure("conflict");
    if (gridWorkspace && openWorkspace && cli) {
      const wid = t.worktreeId;
      const { worktree } = await cli(["worktree", "show", "--worktree", "id:" + wid], signal);
      if (
        worktree?.id !== wid ||
        (worktree.hostId && worktree.hostId !== "local") ||
        worktree.runtimeOwnerEnvironmentId
      )
        throw failure("not_permitted");
      const target = worktree.identity?.key ? "identity:" + worktree.identity.key : wid;
      const active = await gridWorkspace();
      check(signal);
      if (active !== target && active !== wid) {
        await openWorkspace(target);
        let matched = false;
        for (const ms of [0, 75, 160, 300, 500]) {
          if (ms) await waitForHost(ms);
          check(signal);
          const current = await gridWorkspace();
          if (current === target || current === wid) {
            matched = true;
            break;
          }
          if (current && current !== active) break;
        }
        if (!matched) throw failure("conflict");
      }
    }
    const r = await native(
      t.runtimeId,
      "session.tabs.activate",
      { worktree: "id:" + t.worktreeId, tabId: "agent-session:" + t.sessionId },
      signal,
    );
    if (
      !r?.tabs?.some(
        (row) =>
          row.type === "agent-session" && row.id === r.activeTabId && row.sessionId === t.sessionId,
      )
    )
      throw failure("action_failed");
    return { opened: true };
  }
  const uploads = createUploads(native, targetFor);
  async function stream(input, signal) {
    if (input?.action === "connect" || input?.action === "auto")
      await list({ fresh: true }, signal);
    return live.configure(input, cached?.runtimeId);
  }
  async function stop(input, signal) {
    validate(input, ["id", "turnKey"]);
    return stopTurn(native, await targetFor(input.id, signal), input.turnKey, signal);
  }
  const act = queueActions(native, targetFor, uploads.resolve);
  function queue(input, signal, caller) {
    validate(input, [
      "id",
      "action",
      "messageId",
      "editId",
      "key",
      "fingerprint",
      "text",
      "batchKey",
      "attachments",
      "move",
    ]);
    check(signal);
    return act(input, signal, caller);
  }
  const images = imageService(native, async (id, signal) => {
    await requireChat(id, signal, false);
    return cached?.targets.get(id);
  });
  function image(input, signal, caller) {
    validate(input, ["key", "offset", "digest"]);
    check(signal);
    return images.read(input, signal, caller);
  }
  function deliver(result, target, caller, ifVersion, earlier = false) {
    const { edge, ...data } = result;
    const older =
      edge && target
        ? pages.register(data.id, target, { ...edge, sessionId: target.sessionId }, caller)
        : undefined;
    images.grant(caller, data, earlier);
    details.grant(caller, data, earlier);
    if (target) changes.grant(caller, data);
    previews.grant(caller, data, earlier);
    if (earlier)
      return { id: data.id, entries: data.entries, scope: data.scope, ...(older ? { older } : {}) };
    questions.grant(caller, data);
    return data.version === ifVersion
      ? { id: data.id, version: data.version, unchanged: true }
      : { ...data, ...(older ? { older } : {}) };
  }
  function checkOwner(id, owner) {
    const current = cached?.owners.get(id);
    if (!current) throw failure("not_permitted");
    if (owner !== current) throw failure("conflict");
  }
  // Wait for an inventory refresh already in flight before granting access to
  // history, attachments or prompts. Never deliver a result from a retired tab.
  async function deliverCurrent(owner, signal, data, ...args) {
    while (listing) await listing;
    check(signal);
    checkOwner(data.id, owner);
    return deliver(data, ...args);
  }
  async function older(input, signal, caller) {
    const { page, target } = await pages.read(input, signal, caller);
    const owner = cached?.owners.get(input.id);
    const raw = await nativeHistory(
      native,
      target,
      input.id,
      200,
      images,
      { ...page, hasNewer: true },
      previews,
    );
    delete raw.queue;
    const data = history(input.id, raw, 200);
    const response = await deliverCurrent(owner, signal, data, target, caller, undefined, true);
    if (response.older === input.token) delete response.older;
    return response;
  }
  async function read(input, signal, caller) {
    validate(input, ["id", "limit", "ifVersion"]);
    const { id, limit = 100, ifVersion } = input;
    if (ifVersion !== undefined && (typeof ifVersion !== "string" || ifVersion.length > 128)) {
      throw failure("invalid_params");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw failure("invalid_params");
    await requireChat(id, signal, false);
    const owner = cached?.owners.get(id);
    if (!owner) throw failure("not_permitted");
    const target = cached.targets.get(id);
    const frame = live?.watch(id, target, caller);
    const livePage = frame && (await checkLive(target, frame, owner.generation));
    checkOwner(id, owner);
    if (livePage) {
      const data = history(
        id,
        await nativeHistory(native, target, id, limit, images, livePage, previews, questions),
        limit,
      );
      const response = await deliverCurrent(owner, signal, data, target, caller, ifVersion);
      if (frame.liveRevision) {
        live.confirm?.(id, caller, frame);
        response.liveRevision = frame.liveRevision;
      }
      return response;
    }
    const key = [owner.generation, limit].join("/");
    if (!reads.has(key)) {
      const fallback = () => {
        checkOwner(id, owner);
        return call(["read", "orca_session_id:" + id, "--limit", String(limit)]);
      };
      const result = (
        target && native
          ? nativeHistory(native, target, id, limit, images, undefined, previews, questions).catch(
              fallback,
            )
          : fallback()
      )
        .then((data) => history(id, data, limit))
        .finally(() => reads.delete(key));
      reads.set(key, result);
    }
    const data = await reads.get(key);
    return deliverCurrent(owner, signal, data, target, caller, ifVersion);
  }

  async function send(input, signal) {
    validate(input, ["id", "text", "nonce"]);
    const { id, text, nonce } = input;
    if (
      typeof nonce !== "string" ||
      !NONCE.test(nonce) ||
      typeof text !== "string" ||
      !text.trim() ||
      text.includes("\0")
    )
      throw failure("invalid_params");
    if (text.length > 16000) throw failure("too_large");
    check(signal);
    const digest = createHash("sha256")
      .update(JSON.stringify([id, text]))
      .digest("hex");
    const old = sends.get(nonce);
    if (old) {
      if (old.digest !== digest) throw failure("conflict");
      return old.promise;
    }
    if (pending.has(id)) throw failure("conflict");
    if (sends.size >= MAX_SENDS) {
      const oldest = [...sends].find(([, entry]) => entry.finished);
      if (!oldest) throw failure("rate_limited");
      sends.delete(oldest[0]);
    }
    pending.add(id);
    const sent = { digest, finished: false };
    // Remember uncertain results as well: after a timeout the host may have accepted it.
    sent.promise = requireChat(id, signal, true)
      .then(async () => {
        const result = await call(["send", "orca_session_id:" + id, "--text=" + text], signal);
        if (
          result?.status !== "accepted" ||
          result.receipt?.kind !== "chat" ||
          result.receipt.orcaSessionId !== id
        )
          throw failure("conflict");
        const requestId = label(result.receipt.requestId, 128);
        const delivery = result.receipt.delivery;
        if (requestId && SESSION.test(requestId)) {
          if (receipts.size >= MAX_SENDS) receipts.delete(receipts.keys().next().value);
          receipts.set(requestId, id);
        }
        return {
          id,
          accepted: true,
          ...(requestId ? { requestId } : {}),
          ...(delivery === "admitted_queued" || delivery === "admitted_submitted"
            ? { delivery }
            : {}),
        };
      })
      .finally(() => {
        if (cached) cached.at = -Infinity;
        pending.delete(id);
        sent.finished = true;
      });
    sends.set(nonce, sent);
    return sent.promise;
  }

  // CLI wait delivers a turn signal, never the reply itself. Bound long polls
  // separately so a waiting turn cannot block a read or another send.
  async function wait(input, signal) {
    validate(input, ["id", "requestId"]);
    check(signal);
    const { id, requestId } = input;
    if (receipts.get(requestId) !== id) throw failure("not_permitted");
    if (waiting.size >= 2 || waiting.has(requestId)) throw failure("rate_limited");
    waiting.add(requestId);
    try {
      const verdict = await run(["wait", requestId, "--timeout", "7"]);
      check(signal);
      if (verdict.requestId !== requestId || verdict.orcaSessionId !== id)
        throw failure("conflict");
      if (verdict.status === "done") {
        receipts.delete(requestId);
        if (cached) cached.at = -Infinity;
        return { id, done: true, outcome: verdict.outcome };
      }
      if (verdict.status !== "timed_out") throw failure("unavailable");
      return {
        id,
        done: false,
        stage: verdict.stage,
        ...(verdict.blockedOn ? { blockedOn: verdict.blockedOn } : {}),
      };
    } finally {
      waiting.delete(requestId);
    }
  }
  return {
    list,
    read,
    send,
    wait,
    queue,
    image,
    upload: uploads.upload,
    sendFiles: uploads.send,
    answer,
    slash,
    historyDetail: details.read,
    find,
    sessionAction,
    stream,
    options,
    older,
    reveal,
    openFile,
    saveFile,
    preview: previews.read,
    attachmentAction: previews.action,
    stop,
  };
}
