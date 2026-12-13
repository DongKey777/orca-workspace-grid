import { createHmac, randomBytes } from "node:crypto";
import { chatScope } from "./native-chat.mjs";
import { fileSystemAction } from "./file-open.mjs";
import { dirname, isAbsolute, join } from "node:path";
import { realpath } from "node:fs/promises";
import { splitFiles } from "./file-refs.mjs";

// One Orca range fits the panel bridge even after JSON escaping.
const MAX_BYTES = 256 * 1024;
const textFile =
  /^(?:readme|license|makefile|dockerfile)$|\.(?:txt|md|mdx|markdown|rst|log|csv|tsv|jsonl?|jsonc|ya?ml|toml|ini|xml|html?|css|scss|[cm]?[jt]sx?|py|rb|php|go|rs|java|kts?|swift|c|h|cpp|hpp|cs|sql|sh|bash|zsh|diff|patch)$/i;

function fail(code = "not_permitted") {
  throw Object.assign(new Error(code), { code });
}

function decode({ size, bytesRead, contentBase64, eof } = {}) {
  if (size > MAX_BYTES) fail("too_large");
  if (
    !Number.isSafeInteger(size) ||
    size < 0 ||
    bytesRead !== size ||
    eof !== true ||
    typeof contentBase64 !== "string" ||
    contentBase64.length !== Math.ceil(size / 3) * 4
  )
    fail();
  const data = Buffer.from(contentBase64, "base64");
  if (data.length !== size || data.toString("base64") !== contentBase64) fail();
  const text = data.toString("utf8");
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text) || !Buffer.from(text).equals(data)) fail();
  return { text };
}

export function createPreviews(call, targetFor) {
  const secret = randomBytes(32);
  const refs = new Map();
  const grants = new Map();

  function bind(target, id, epoch) {
    const { runtimeId, sessionId, worktreeId } = target;
    const scope = chatScope(target, epoch);
    return (text, imageCount) => {
      const parsed = splitFiles(text, imageCount);
      const files = parsed.files.map(({ name, mention }) => {
        if (!runtimeId || !sessionId || !id || !epoch || !textFile.test(name))
          return { name, key: "" };
        // splitFiles validated the complete, canonically quoted upload line.
        const path =
          mention[1] === "/" ? mention.slice(1) : mention.slice(2, -1).replaceAll('\\"', '"');
        const key = createHmac("sha256", secret)
          .update(JSON.stringify([scope, id, path]))
          .digest("hex");
        refs.delete(key);
        refs.set(key, { runtimeId, sessionId, worktreeId, id, epoch, scope, path });
        if (refs.size > 2048) refs.delete(refs.keys().next().value);
        return { name, key };
      });
      return { text: parsed.text, files };
    };
  }

  function grant(caller, page, earlier = false) {
    if (!caller) return;
    const slot = JSON.stringify([caller, page.id]);
    const previous = grants.get(slot);
    if (earlier && previous?.scope !== page.scope) return;
    const older = previous && previous.scope === page.scope ? previous.older : new Set();
    const keys = earlier ? new Set(previous?.keys) : new Set();
    for (const entry of page.entries) {
      if (entry.role !== "user") continue;
      for (const { key } of entry.files ?? []) {
        const ref = refs.get(key);
        if (ref && ref.id === page.id && ref.scope === page.scope) {
          keys.add(key);
          if (earlier) older.add(key);
        }
      }
    }
    for (const key of older) {
      if (refs.has(key)) keys.add(key);
      else older.delete(key);
    }
    grants.delete(slot);
    if (page.scope) grants.set(slot, { scope: page.scope, keys, older });
    if (grants.size > 64) grants.delete(grants.keys().next().value);
  }

  async function authorized(key, signal, caller) {
    if (typeof key !== "string") fail("invalid_params");
    const ref = refs.get(key);
    if (!caller || !call || !ref) fail();
    const { runtimeId, id, sessionId, worktreeId, epoch, path } = ref;
    function check() {
      if (signal?.aborted) fail("cancelled");
      if (!grants.get(JSON.stringify([caller, id]))?.keys.has(key)) fail();
    }
    check();
    const target = await targetFor(id, signal);
    if (
      target?.runtimeId !== runtimeId ||
      target.sessionId !== sessionId ||
      target.worktreeId !== worktreeId
    )
      fail("conflict");
    const current = await call(
      runtimeId,
      "agentSession.history",
      { sessionId, direction: "tail", limit: 1 },
      signal,
    );
    if (!current?.ok || current.page?.sessionId !== sessionId || current.page.epoch !== epoch)
      fail("conflict");
    check();
    return { runtimeId, path, check };
  }

  async function action(input, signal, caller) {
    if (
      !input ||
      Object.keys(input).length !== 2 ||
      !["info", "system", "finder"].includes(input.destination)
    )
      fail("invalid_params");
    const { path, check } = await authorized(input.key, signal, caller);
    const profile = process.env.ORCA_USER_DATA_PATH;
    if (
      !profile ||
      !isAbsolute(profile) ||
      dirname(dirname(path)) !== join(profile, "agent-session-attachments")
    )
      fail();
    // Reject symlinks even within the upload store. Names may be decomposed on macOS.
    const file = await realpath(path).catch(() => fail());
    if (file.normalize() !== path.normalize()) fail();
    check();
    return fileSystemAction(file, input.destination, signal);
  }

  async function read(input, signal, caller) {
    if (!input || Object.keys(input).length !== 1) fail("invalid_params");
    const { runtimeId, path, check } = await authorized(input.key, signal, caller);
    // Orca's attachment.read is image-only. The native text viewer uses this range RPC.
    const chunk = await call(
      runtimeId,
      "agentSessionAttachment.readTextChunk",
      { path, offset: 0, length: MAX_BYTES },
      signal,
    );
    check();
    return decode(chunk);
  }
  return { bind, grant, read, action };
}
