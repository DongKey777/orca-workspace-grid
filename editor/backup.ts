import { requestSlot } from "./requests";
import { newId } from "./sync";

type Kind = "chat" | "file";
type Location = { kind: Kind; identity: string };
type Request =
  | { action: "list"; kind: Kind }
  | (Location & { action: "read" })
  | (Location & { action: "clear"; revision: string })
  | (Location & {
      action: "splice";
      revision: string;
      start: number;
      end: number;
      content: string;
      metadata?: string;
    })
  | (Location & {
      action: "write";
      revision: string;
      nonce: string;
      size: number;
      offset: number;
      metadata?: string;
      content: string;
    });
type Reply = {
  persistent?: boolean;
  revision?: string;
  metadata?: string;
  identities?: string[];
  received?: number;
  content?: string;
};
declare module "orca" {
  interface PluginRequests {
    "grid.backup": { input: Request; output: Reply };
  }
}

function fail(code = "unavailable"): never {
  throw Object.assign(Error(code), { code });
}
async function request(input: Request): Promise<Reply> {
  try {
    await requestSlot();
    const result = await orca.plugin.request("grid.backup", input);
    return result ?? fail();
  } catch (error) {
    const code = (error as { code?: string })?.code;
    fail(
      code === "conflict" || code === "too_large" || code === "not_permitted" ? code : undefined,
    );
  }
}

export async function listBackups(kind: Kind): Promise<string[]> {
  const { identities } = await request({ action: "list", kind });
  if (!Array.isArray(identities) || !identities.every((v) => typeof v === "string")) fail();
  return identities;
}

type Draft = { value: string | undefined; metadata?: string };
type Stored = Draft & { revision: string };
type Batch = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (e: unknown) => void;
};
function batch(): Batch {
  let resolve!: () => void, reject!: (e: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { resolve, reject, promise };
}

function base64(chunk: ArrayBuffer) {
  const bytes = new Uint8Array(chunk);
  let data = "";
  for (let i = 0; i < bytes.length; i += 4096)
    data += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(data);
}

const chunkBytes = 30 * 1024;
async function store(location: Location, before: Stored, draft: Draft) {
  const { revision } = before;
  if (draft.value === undefined) return request({ ...location, action: "clear", revision });
  const bytes = new TextEncoder().encode(draft.value);
  if (bytes.byteLength > 512 * 1024) fail("too_large");
  if (new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !== draft.value) fail();
  // An ordinary keystroke in a large document should consume one frame request.
  // Count bytes, not JS characters: a splice boundary can fall inside a codepoint.
  if (bytes.length > chunkBytes && before.value !== undefined) {
    const old = new TextEncoder().encode(before.value);
    let start = 0,
      end = old.length,
      stop = bytes.length;
    while (start < end && start < stop && old[start] === bytes[start]) start++;
    while (end > start && stop > start && old[end - 1] === bytes[stop - 1]) {
      end--;
      stop--;
    }
    if (stop - start <= chunkBytes) {
      return request({
        ...location,
        action: "splice",
        revision,
        start,
        end,
        content: base64(bytes.slice(start, stop).buffer),
        ...(draft.metadata !== undefined ? { metadata: draft.metadata } : {}),
      });
    }
  }
  const nonce = newId();
  for (let offset = 0; offset <= bytes.length; offset += chunkBytes) {
    const chunk = bytes.slice(offset, offset + chunkBytes);
    const reply = await request({
      ...location,
      action: "write",
      revision,
      nonce,
      size: bytes.length,
      offset,
      content: base64(chunk.buffer),
      ...(draft.metadata !== undefined ? { metadata: draft.metadata } : {}),
    });
    if (reply.received !== offset + chunk.length) fail();
    if (reply.received === bytes.length) return reply;
  }
  fail();
}

// Keep only timers here. A closed pane has no global reference to its plaintext.
const dirty = new Set<() => Promise<void>>();
function flushVisibleDrafts() {
  for (const flush of dirty) void flush().catch(() => {});
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushVisibleDrafts);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushVisibleDrafts();
  });
}

export function backupFor(kind: Kind, identity: string) {
  const location = { kind, identity };
  let disk: Stored | undefined;
  let durable = false;
  let reading: Promise<Stored> | undefined;
  let latest: Draft | undefined;
  let pending: Batch | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> | undefined;
  let last = Promise.resolve();

  async function load() {
    const result = await request({ ...location, action: "read" });
    if (!result.revision) fail();
    const value =
      result.content === undefined
        ? undefined
        : new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(
            Uint8Array.from(atob(result.content), (c) => c.charCodeAt(0)),
          );
    durable = result.persistent === true;
    disk = { revision: result.revision, value, metadata: result.metadata };
    return disk;
  }
  function initial() {
    return (reading ??= load().finally(() => {
      reading = undefined;
    }));
  }
  async function commit(draft: Draft) {
    const before = disk ?? (await initial());
    if (before.value === draft.value && before.metadata === draft.metadata) return;
    const result = await store(location, before, draft);
    if (!result.revision) fail();
    durable = result.persistent === true;
    disk = { ...draft, revision: result.revision };
  }
  function flush() {
    const job = pending,
      draft = latest;
    if (!job || !draft) return last;
    clearTimeout(timer);
    dirty.delete(flush);
    pending = undefined;
    const save = () => commit(draft);
    const work = writing ? writing.then(save, save) : save();
    writing = work;
    last = job.promise;
    work.then(job.resolve, job.reject).finally(() => {
      if (writing === work) writing = undefined;
    });
    return last;
  }
  function write(value: string | undefined, metadata?: string) {
    if (value === undefined && !latest && !disk && !reading) return Promise.resolve();
    latest = { value, metadata: value === undefined ? undefined : metadata };
    if (!pending) {
      pending = batch();
      dirty.add(flush);
      timer = setTimeout(() => void flush().catch(() => {}), 180);
    }
    // A clear must follow an in-flight write even if the panel is closing.
    if (value === undefined || (!disk?.value && !writing)) return flush();
    return pending.promise;
  }
  return {
    get persistent() {
      return durable;
    },
    get metadata() {
      return (latest ?? disk)?.metadata;
    },
    async read() {
      const original = disk ?? (await initial());
      return (latest ?? original).value;
    },
    write,
    flush,
  };
}
