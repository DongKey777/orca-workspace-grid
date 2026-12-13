import { canSteerInput } from "./steer.mjs";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, normalize } from "node:path";
import { fingerprint } from "./queue-model.mjs";

const SESSION = /^[A-Za-z0-9_-]{8,128}$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_FILE = 50 * 1024 * 1024;
const MAX_CHUNK = 36 * 1024;
const IDLE_MS = 5 * 60 * 1000;
const fields = {
  start: ["name", "size"],
  append: ["token", "offset", "content"],
  commit: ["token"],
  abort: ["token"],
};
const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

function refuse(code = "invalid_params") {
  throw Object.assign(new Error(code), { code });
}

function validate(input, caller, allowed) {
  if (
    typeof caller !== "string" ||
    !caller ||
    !allowed ||
    typeof input?.id !== "string" ||
    !SESSION.test(input.id) ||
    input.id.startsWith("term_") ||
    Object.keys(input).some((k) => k !== "id" && !allowed.includes(k))
  )
    refuse();
}

function check(signal) {
  if (signal?.aborted) refuse("cancelled");
}

function sameTarget(a, b) {
  return (
    a.runtimeId === b.runtimeId && a.sessionId === b.sessionId && a.worktreeId === b.worktreeId
  );
}

function fileName(name) {
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name === "." ||
    name === ".." ||
    /[\\/\x00-\x1f\x7f]/.test(name)
  )
    refuse();
  if (Buffer.byteLength(name) > 200) refuse("too_large");
}

function committedFile(result, upload) {
  const { path, name, byteLength } = result ?? {};
  fileName(name);
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path !== normalize(path) ||
    path.length > 4096 ||
    /[\x00-\x1f\x7f]/.test(path) ||
    basename(path) !== name ||
    name === ".upload.part" ||
    basename(dirname(path)) !== upload.uploadId ||
    basename(dirname(dirname(path))) !== "agent-session-attachments" ||
    byteLength !== upload.size
  )
    refuse("conflict");
  return { path, name, image: /\.(?:png|jpe?g|gif|webp)$/i.test(name) };
}

function sendBody(text, files) {
  const blocks = [];
  const refs = files.map(({ path, image }) => {
    if (image) {
      blocks.push({ type: "image-ref", path });
      return "[Image #" + blocks.length + "]";
    }
    if (!/[\s@]/.test(path)) return "@" + path;
    if (path.includes('"') && !path.includes("'")) return "@'" + path + "'";
    return '@"' + path.replaceAll('"', '\\"') + '"';
  });
  blocks.unshift({
    type: "text",
    text: [text.trimEnd(), refs.join(" ")].filter(Boolean).join("\n"),
  });
  if (Buffer.byteLength(JSON.stringify(blocks)) > 256 * 1024) refuse("too_large");
  return { kind: "message", role: "user", blocks };
}

export function createUploads(call, targetFor) {
  const tickets = new Map();
  const pending = new Set();
  const sends = new Map();

  async function current(id, signal) {
    check(signal);
    const target = await targetFor(id, signal);
    check(signal);
    if (
      !call ||
      !target?.runtimeId ||
      !target.sessionId ||
      !SESSION.test(target.sessionId) ||
      target.sessionId.startsWith("term_")
    )
      refuse("not_permitted");
    return target;
  }

  function forget(token) {
    const entry = tickets.get(token);
    if (!entry) return;
    clearTimeout(entry.timer);
    tickets.delete(token);
    // Only the host may reclaim committed files. A raced commit may already have succeeded.
    if (!entry.file)
      return call(entry.target.runtimeId, "agentSessionAttachment.uploadAbort", {
        uploadId: entry.uploadId,
      }).catch(() => {});
  }

  function touch(token, entry) {
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void forget(token), IDLE_MS);
    entry.timer.unref?.();
  }

  async function upload(input, signal, caller) {
    const action = input?.action;
    if (typeof action !== "string" || !Object.hasOwn(fields, action)) refuse();
    validate(input, caller, ["action", ...fields[action]]);
    const { id, token } = input;
    check(signal);
    if (action === "start") {
      const { name, size } = input;
      fileName(name);
      if (!Number.isSafeInteger(size) || size < 0) refuse();
      if (size > MAX_FILE) refuse("too_large");
      const target = await current(id, signal);
      if (tickets.size >= 256) refuse("rate_limited");
      const { uploadId } = await call(
        target.runtimeId,
        "agentSessionAttachment.uploadStart",
        { sessionId: target.sessionId, name, byteLength: size },
        signal,
      );
      if (typeof uploadId !== "string" || !UUID.test(uploadId)) refuse("conflict");
      const token = randomUUID();
      const entry = { id, caller, target, uploadId, size, received: 0 };
      tickets.set(token, entry);
      touch(token, entry);
      if (signal?.aborted) {
        await forget(token);
        refuse("cancelled");
      }
      return { token };
    }
    const entry = tickets.get(token);
    if (!entry || entry.id !== id || caller !== entry.caller) refuse("not_permitted");
    if (action === "abort") {
      await forget(token);
      return {};
    }
    if (entry.busy || entry.file) refuse("conflict");
    entry.busy = true;
    const { uploadId, target } = entry;
    try {
      if (action === "append") {
        const { offset, content } = input;
        if (
          offset !== entry.received ||
          typeof content !== "string" ||
          content.length > (MAX_CHUNK * 4) / 3 ||
          (!content && entry.size !== 0)
        )
          refuse();
        const bytes = Buffer.from(content, "base64");
        const next = offset + bytes.length;
        if (bytes.toString("base64") !== content || next > entry.size) refuse();
        const result = await call(
          target.runtimeId,
          "agentSessionAttachment.uploadAppend",
          { uploadId, offset, contentBase64: content },
          signal,
        );
        if (result?.receivedBytes !== next || !tickets.has(token)) refuse("conflict");
        entry.received = next;
        touch(token, entry);
        return { received: next };
      }
      if (
        entry.received !== entry.size ||
        !sameTarget(target, await current(id, signal)) ||
        !tickets.has(token)
      )
        refuse("conflict");
      const result = await call(
        target.runtimeId,
        "agentSessionAttachment.uploadCommit",
        { uploadId },
        signal,
      );
      if (!tickets.has(token)) refuse("cancelled");
      entry.file = committedFile(result, entry);
      touch(token, entry);
      return { token };
    } catch (error) {
      await forget(token);
      throw error;
    } finally {
      entry.busy = false;
    }
  }

  function resolve(id, target, caller, tokens) {
    if (!Array.isArray(tokens) || tokens.length > 64 || new Set(tokens).size !== tokens.length)
      refuse();
    let imageCount = 0,
      imageBytes = 0;
    return tokens.map((token) => {
      const entry = tickets.get(token);
      if (
        !entry?.file ||
        entry.id !== id ||
        entry.caller !== caller ||
        !target ||
        !sameTarget(entry.target, target)
      )
        refuse("not_permitted");
      if (entry.file.image) {
        imageCount++;
        imageBytes += entry.size;
        if (imageCount > 20 || imageBytes > 64 * 1024 * 1024) refuse("too_large");
      }
      return { ...entry.file };
    });
  }

  async function submit({ id, text, nonce, attachments, key, steer }, signal, caller) {
    const target = await current(id, signal);
    const { runtimeId, sessionId } = target;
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
      page.fence <= 0 ||
      key !== hash([runtimeId, sessionId, page.epoch, page.fence])
    )
      refuse("conflict");
    const body = sendBody(text, resolve(id, target, caller, attachments));
    let immediate = steer === true && canSteerInput(page);
    if (immediate && target.agent !== "codex") {
      const options = await call(runtimeId, "agentSession.options", { sessionId }, signal).catch(
        () => null,
      );
      check(signal);
      immediate = options?.steering === "inject";
    }
    const controls = immediate ? { body } : { body, delivery: "queue-if-active" };
    const envelope = {
      sessionId,
      clientOperationId: Date.now() + "-" + nonce.replaceAll("-", "").toLowerCase(),
      expectedRuntimeFence: page.fence,
      payloadFingerprint: fingerprint("agentSession.send", sessionId, controls),
    };
    check(signal);
    // Retire the tickets before dispatch. A timeout may mean the host accepted the message.
    for (const token of attachments) forget(token);
    const result = await call(runtimeId, "agentSession.send", { envelope, ...controls }, signal);
    const value = result?.value;
    if (!result?.ok || typeof value?.clientMessageId !== "string" || !value.clientMessageId)
      refuse("action_failed");
    const queued = value.queued?.state === "waiting";
    if (
      !queued &&
      !["pending", "accepted"].includes(value.submission?.dispatchState) &&
      value.queued?.state !== "dispatched"
    )
      refuse("action_failed");
    return { id, accepted: true, delivery: queued ? "admitted_queued" : "admitted_submitted" };
  }

  async function send(input, signal, caller) {
    validate(input, caller, ["text", "nonce", "attachments", "key", "steer"]);
    const { id, text, nonce, attachments, key, steer } = input;
    if (
      (steer !== undefined && typeof steer !== "boolean") ||
      typeof nonce !== "string" ||
      !UUID.test(nonce) ||
      typeof text !== "string" ||
      text.includes("\0") ||
      typeof key !== "string" ||
      !/^[a-f0-9]{64}$/.test(key) ||
      !Array.isArray(attachments) ||
      (!attachments.length && !text.trim())
    )
      refuse();
    if (text.length > 16000) refuse("too_large");
    const digest = hash([id, caller, text, attachments, key, steer === true]);
    const prior = sends.get(nonce);
    if (prior) {
      if (prior.digest !== digest) refuse("conflict");
      return prior.promise;
    }
    if (pending.has(id)) refuse("conflict");
    if (sends.size >= 512) {
      const oldest = [...sends].find(([, sent]) => sent.done);
      if (!oldest) refuse("rate_limited");
      sends.delete(oldest[0]);
    }
    pending.add(id);
    const sent = { digest };
    sent.promise = submit(input, signal, caller).finally(() => {
      sent.done = true;
      pending.delete(id);
    });
    sends.set(nonce, sent);
    return sent.promise;
  }
  return { upload, resolve, send };
}
