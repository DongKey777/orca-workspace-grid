import { isUtf8 } from "node:buffer";
import { readChatSide } from "./file-open.mjs";
import { contents, maxBytes } from "./side-file.mjs";

const chunkBytes = 36 * 1024;
const hex = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function fail(code) {
  throw Object.assign(new Error(code), { code });
}

// Orca's disk-baseline-signature.ts hashes UTF-16 code units, including BOM and CRLF.
export function diskSignature(text) {
  let a = 2166136261,
    b = 84696351;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    a = Math.imul(a ^ unit, 16777619);
    b = Math.imul(b ^ unit, 1099511627);
  }
  return [a >>> 0, b >>> 0, text.length].map((n) => n.toString(16)).join("-");
}

function encodeEdit(bytes, disk, preview) {
  if (!isUtf8(bytes)) fail("invalid_params");
  const text = bytes.toString("utf8");
  if (text.includes("\r") || text.startsWith("\uFEFF")) fail("invalid_params");
  const content =
    (disk.startsWith("\uFEFF") ? "\uFEFF" : "") +
    (disk.includes("\r\n") ? text.replaceAll("\n", "\r\n") : text);
  const encoded = Buffer.from(content);
  if (encoded.length > maxBytes) fail("too_large");
  const next = contents(encoded);
  if (next.kind !== "text") fail("not_permitted");
  if (Buffer.byteLength(JSON.stringify({ ...preview, text: next.text })) >= 850000)
    fail("too_large");
  return content;
}

export function createFileSaves(targetFor, native, cli, changes) {
  const partial = new Map();
  const writing = new Set();

  // Frame requests share Orca's 64 KiB lane. Assemble strictly ordered chunks
  // without touching disk until the complete payload is available.
  function receive(input, caller) {
    const { nonce, revision, scope, href, size, offset, content } = input;
    if (typeof caller !== "string" || !caller) fail("not_permitted");
    if (
      typeof nonce !== "string" ||
      !uuid.test(nonce) ||
      typeof revision !== "string" ||
      !hex.test(revision) ||
      typeof href !== "string" ||
      !href ||
      href.length > 8192 ||
      typeof scope !== "string" ||
      !hex.test(scope) ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof content !== "string" ||
      content.length > (chunkBytes * 4) / 3
    )
      fail("invalid_params");
    if (size > maxBytes) fail("too_large");
    const bytes = Buffer.from(content, "base64");
    if (
      bytes.toString("base64") !== content ||
      (!bytes.length && size !== 0) ||
      offset + bytes.length > size
    )
      fail("invalid_params");
    const key = JSON.stringify([caller, nonce]);
    const identity = JSON.stringify([input.id, scope, href, input.fromChange, revision, size]);
    let state = partial.get(key);
    if (!state) {
      if (offset !== 0) fail("conflict");
      if (partial.size >= 16) fail("rate_limited");
      state = { identity, received: 0, bytes: Buffer.alloc(size) };
    }
    if (state.identity !== identity || state.received !== offset) fail("conflict");
    bytes.copy(state.bytes, offset);
    state.received += bytes.length;
    clearTimeout(state.expiry);
    if (state.received === size) {
      partial.delete(key);
      return state.bytes;
    }
    state.expiry = setTimeout(() => partial.delete(key), 60_000);
    state.expiry.unref?.();
    partial.set(key, state);
    return state.received;
  }

  return async function save(input, signal, caller) {
    const bytes = receive(input, caller);
    if (typeof bytes === "number") return { received: bytes };
    const inspect = () =>
      readChatSide(input, signal, targetFor, native, cli, caller, changes).catch((error) => {
        if (error.message === "file_missing") fail("conflict");
        throw error;
      });
    const { preview, disk, selector, runtimeId } = await inspect();
    if (!preview.revision) fail("not_permitted");
    if (input.revision !== preview.revision || writing.has(preview.path)) fail("conflict");
    const content = encodeEdit(bytes, disk, preview);
    if (signal?.aborted) fail("cancelled");
    writing.add(preview.path);
    try {
      // Never fall back to an unconditional write, even on an older host.
      const result = await native(
        runtimeId,
        "files.writeIfUnchanged",
        {
          worktree: selector,
          relativePath: preview.relative,
          content,
          expectedExecutionHostId: "local",
          diskPrecondition: { expectedSignature: diskSignature(disk), requireLosslessUtf8: true },
        },
        signal,
      );
      if (result?.diskConflict) fail("conflict");
      if (result?.ok !== true) fail("action_failed");
      const after = await inspect();
      if (after.disk !== content || after.preview.path !== preview.path || !after.preview.revision)
        fail("conflict");
      return {
        received: bytes.length,
        revision: after.preview.revision,
        contentHash: after.preview.contentHash,
      };
    } finally {
      writing.delete(preview.path);
    }
  };
}
