import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ownKey } from "./navigation.mjs";

const secret = "grid.backup.key.v1";
const maxBytes = 512 * 1024;
const chunkBytes = 30 * 1024;
const maxRecord = maxBytes + 2 * 8192 + 64;
const names = /^(?:file|chat)-[0-9a-f]{64}\.bin$/;
const revision = /^[0-9a-f]{64}$/;
const nonce = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const id = () => randomBytes(32).toString("hex");

function fail(code = "unavailable") {
  throw Object.assign(new Error(code), { code });
}

function check(value) {
  if (!value) fail("invalid_params");
}

function validLabel(s) {
  return typeof s === "string" && Buffer.byteLength(JSON.stringify(s)) <= 8192;
}

function decodePart(content) {
  check(typeof content === "string" && content.length <= (chunkBytes * 4) / 3);
  const data = Buffer.from(content, "base64");
  check(data.toString("base64") === content);
  return data;
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// The identity, metadata and user text all stay inside the authenticated envelope.
function seal(key, name, identity, metadata, bytes) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(name));
  const head = cipher.update(JSON.stringify([identity, metadata ?? null]) + "\n");
  const payload = cipher.update(bytes);
  const end = cipher.final();
  return Buffer.concat([iv, cipher.getAuthTag(), head, payload, end]);
}

function unseal(key, name, record) {
  const cipher = createDecipheriv("aes-256-gcm", key, record.subarray(0, 12));
  cipher.setAAD(Buffer.from(name));
  cipher.setAuthTag(record.subarray(12, 28));
  const raw = Buffer.concat([cipher.update(record.subarray(28)), cipher.final()]);
  const end = raw.indexOf(10);
  if (end < 0) fail();
  const [identity, metadata] = JSON.parse(raw.subarray(0, end).toString());
  return { identity, metadata, content: raw.subarray(end + 1) };
}

async function checkedDirectory(root) {
  const stat = await lstat(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o022) fail();
}

async function directory(profile, root) {
  if (!profile || !isAbsolute(profile) || !isAbsolute(root)) fail();
  let folder = await realpath(profile);
  await checkedDirectory(folder);
  for (const segment of ["plugins-data", ownKey(root, profile), "grid-backups-v1"]) {
    folder = join(folder, segment);
    try {
      await mkdir(folder, { mode: 0o700 });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    await checkedDirectory(folder);
  }
  if ((await lstat(folder)).mode & 0o077) fail();
  return folder;
}

async function readRecord(file) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077 ||
      stat.size > maxRecord
    )
      fail();
    const bytes = await handle.readFile();
    if (bytes.length !== stat.size) fail();
    return bytes;
  } catch (e) {
    if (e.code === "ENOENT" && !handle) return;
    throw e;
  } finally {
    await handle?.close();
  }
}

async function replaceRecord(path, bytes) {
  const tmp = path + "." + id();
  const handle = await open(tmp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tmp, path);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

async function storage(orca, profile, root) {
  try {
    if (
      orca.grantedCapabilities?.includes("secrets:own") &&
      (await orca.host.call("secrets.protection")).status === "os-keyring"
    ) {
      const folder = await directory(profile, root);
      let value = await orca.secrets.get(secret);
      if (value === null) {
        // Never silently rekey an existing vault if the key store is unavailable.
        if ((await readdir(folder)).some((name) => names.test(name))) fail();
        value = id();
        await orca.secrets.set(secret, value);
        if ((await orca.secrets.get(secret)) !== value) fail();
      }
      if (!revision.test(value)) fail();
      return { folder, key: Buffer.from(value, "hex") };
    }
  } catch {}
  // A locked keychain or untrusted folder must never cause a plaintext disk fallback.
  return { key: randomBytes(32), memory: new Map() };
}

export function createBackup(
  orca,
  {
    profile = process.env.ORCA_USER_DATA_PATH,
    root = dirname(dirname(fileURLToPath(import.meta.url))),
  } = {},
) {
  let vault,
    tail = Promise.resolve();
  const incomplete = new Map();
  const missing = new Map();
  function emptyRevision(name) {
    if (!missing.has(name)) {
      if (missing.size >= 512) missing.delete(missing.keys().next().value);
      missing.set(name, id());
    }
    return missing.get(name);
  }

  // Frame requests are capped at 64 KiB, while a response can carry a whole file.
  function assemble(input, caller) {
    const { kind, identity, metadata, revision: base, nonce: token, size, offset, content } = input;
    check(
      typeof token === "string" &&
        nonce.test(token) &&
        Number.isSafeInteger(size) &&
        size >= 0 &&
        Number.isSafeInteger(offset) &&
        offset >= 0,
    );
    if (size > maxBytes) fail("too_large");
    const part = decodePart(content);
    check((part.length || !size) && offset + part.length <= size);
    const key = JSON.stringify([caller, token]);
    const signature = JSON.stringify([kind, identity, metadata, base, size]);
    let record = incomplete.get(key);
    if (!record) {
      if (offset !== 0) fail("conflict");
      if (incomplete.size >= 16) fail("rate_limited");
      record = { signature, received: 0, data: Buffer.alloc(size) };
    }
    if (record.signature !== signature || record.received !== offset) fail("conflict");
    part.copy(record.data, offset);
    record.received += part.length;
    clearTimeout(record.timer);
    if (record.received === size) {
      incomplete.delete(key);
      check(isUtf8(record.data));
      return record.data;
    }
    record.timer = setTimeout(() => incomplete.delete(key), 60_000);
    record.timer.unref?.();
    incomplete.set(key, record);
    return record.received;
  }

  async function execute(input, caller, signal) {
    const { kind, identity, metadata, action } = input;
    check(
      ["file", "chat"].includes(kind) &&
        ["read", "write", "splice", "clear", "list"].includes(action),
    );
    if (action !== "list") check(validLabel(identity) && identity.length > 0);
    if (action === "write" || action === "splice" || action === "clear")
      check(typeof input.revision === "string" && revision.test(input.revision));
    check(metadata === undefined || validLabel(metadata));
    let data = action === "write" ? assemble(input, caller) : undefined;
    if (typeof data === "number") return { received: data };
    const { key, folder, memory } = await (vault ??= storage(orca, profile, root));
    const persistent = !!folder;
    if (persistent) {
      await checkedDirectory(folder);
      if ((await realpath(folder)) !== folder) fail();
    }
    if (signal?.aborted) fail("cancelled");
    const listNames = async () =>
      memory ? [...memory.keys()] : (await readdir(folder)).filter((name) => names.test(name));
    const load = async (name) => (memory ? memory.get(name) : readRecord(join(folder, name)));
    const keyOf = (label) =>
      kind +
      "-" +
      createHmac("sha256", key)
        .update(JSON.stringify([kind, label]))
        .digest("hex") +
      ".bin";
    if (action === "list") {
      const identities = [];
      for (const name of (await listNames())
        .filter((name) => name.startsWith(kind + "-"))
        .slice(0, 64)) {
        try {
          const record = await load(name);
          if (!record) continue;
          const id = unseal(key, name, record).identity;
          if (keyOf(id) === name) identities.push(id);
        } catch {}
      }
      return { identities, persistent };
    }
    const name = keyOf(identity);
    const old = await load(name);
    const current = old ? digest(old) : emptyRevision(name);
    if (action === "read") {
      if (!old) return { persistent, revision: current };
      const record = unseal(key, name, old);
      if (record.identity !== identity) fail();
      return {
        persistent,
        revision: current,
        content: record.content.toString("base64"),
        ...(record.metadata !== null ? { metadata: record.metadata } : {}),
      };
    }
    if (current !== input.revision) fail("conflict");
    if (signal?.aborted) fail("cancelled");
    if (action === "clear") {
      if (old) {
        if (memory) memory.delete(name);
        else await unlink(join(folder, name));
        missing.delete(name);
      }
      return { persistent, revision: emptyRevision(name) };
    }
    if (action === "splice") {
      if (!old) fail("conflict");
      const { start, end } = input;
      const previous = unseal(key, name, old).content;
      check(
        Number.isSafeInteger(start) &&
          Number.isSafeInteger(end) &&
          start >= 0 &&
          start <= end &&
          end <= previous.length,
      );
      const part = decodePart(input.content);
      if (previous.length - (end - start) + part.length > maxBytes) fail("too_large");
      data = Buffer.concat([previous.subarray(0, start), part, previous.subarray(end)]);
      check(isUtf8(data));
    }
    if (!old && (await listNames()).length >= 64) fail("too_large");
    const record = seal(key, name, identity, metadata, data);
    if (memory) memory.set(name, record);
    else await replaceRecord(join(folder, name), record);
    missing.delete(name);
    return { persistent, revision: digest(record), received: data.length };
  }

  function handle(input, { panel, signal }) {
    const run = async () => {
      if (panel?.surface !== "editor" || panel.contributionId !== "workspace-grid" || !panel.id)
        fail("not_permitted");
      check(input && typeof input === "object" && !Array.isArray(input));
      if (signal?.aborted) fail("cancelled");
      try {
        return await execute(input, panel.id, signal);
      } catch (error) {
        if (
          ["invalid_params", "too_large", "conflict", "cancelled", "rate_limited"].includes(
            error?.code,
          )
        )
          fail(error.code);
        fail();
      }
    };
    // A worker serves all views. Compare and replace as one turn, including clears.
    const result = tail.then(run, run);
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  return {
    register() {
      orca.panels.handle("grid.backup", handle);
    },
    handle,
  };
}
