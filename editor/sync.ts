import { validSplits } from "./layout";

export type Slot = string | null;
export type Board = { version: 1; slots: Slot[]; splits: Record<string, number[]> };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = 64 | (bytes[6] & 15);
  bytes[8] = 128 | (bytes[8] & 63);
  return Array.from(
    bytes,
    (b, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0"),
  ).join("");
}
export function parseBoard(text: string): Board | null {
  if (!text.trim()) return { version: 1, slots: [null, null, null], splits: {} };
  return parseLayout(text, 1);
}

function parseLayout(text: string, version: 1 | 2): Board | null {
  if (text.length > 8192) return null;
  try {
    const record = JSON.parse(text);
    if (
      record.version !== version ||
      Object.keys(record).some((k) => !["version", "slots", "splits"].includes(k))
    )
      return null;
    const slots = record.slots;
    if (
      !Array.isArray(slots) ||
      slots.length < 1 ||
      slots.length > 6 ||
      slots.some(
        (s) =>
          s !== null && (typeof s !== "string" || (version === 1 ? !uuid.test(s) : !isChatId(s))),
      )
    )
      return null;
    const active = slots.filter(Boolean);
    if (new Set(active).size !== active.length) return null;
    const splits: Board["splits"] = {};
    for (const [key, value] of Object.entries(record.splits ?? {})) {
      if (!/^[2-6]$/.test(key)) return null;
      splits[key] = validSplits(Number(key), value);
    }
    return { version: 1, slots, splits };
  } catch {
    return null;
  }
}
export function resize(slots: Slot[], count: number, keep: number): Slot[] {
  const next = slots.slice();
  while (next.length < count) next.push(null);
  while (next.length > count) {
    let index = next.lastIndexOf(null);
    if (index < 0) index = next.length - 1 === keep ? next.length - 2 : next.length - 1;
    if (index < keep) keep--;
    next.splice(index, 1);
  }
  return next;
}
export function start() {
  if (!orca.document) throw Error("Workspace Grid needs a custom editor");
  return orca.document.session<string>();
}

type Store = Pick<typeof orca.storage, "get" | "set">;
const sessionId = /^[A-Za-z0-9_-]{8,128}$/;
function isChatId(value: unknown): value is string {
  return typeof value === "string" && sessionId.test(value) && !value.startsWith("term_");
}

// Frames receive contents but no path. Empty launchers share a profile default.
// A pre-0.3 file's stable slot references keep its layout separate from that default.
export function layoutKey(seed: Board) {
  return (
    "grid.layout.v2." +
    (seed.slots.some(Boolean) ? seed.slots.map((ref) => ref ?? "_").join(".") : "default")
  );
}

export function readSnapshot(raw: unknown) {
  return typeof raw === "string" ? parseLayout(raw, 2) : null;
}
export function snapshot(board: Board) {
  return JSON.stringify({ version: 2, slots: board.slots, splits: board.splits });
}

export function followLayout(
  store: Pick<typeof orca.storage, "get" | "onDidChange">,
  key: string,
  ready: () => boolean,
  current: () => Board,
  apply: (next: Board) => boolean,
) {
  let pending = false,
    reading = false,
    disposed = false,
    generation = 0;
  async function flush() {
    if (!pending || reading || disposed || !ready()) return;
    reading = true;
    const request = generation;
    try {
      const raw = await store.get(key);
      if (disposed || request !== generation || !ready()) return;
      pending = false;
      if (raw === snapshot(current())) return;
      const next = readSnapshot(raw);
      if (next && !apply(next)) pending = true;
    } finally {
      reading = false;
      if (request !== generation) resume();
    }
  }
  function resume() {
    void flush().catch(() => {});
  }
  function refresh() {
    generation++;
    pending = true;
    resume();
  }
  const subscription = store.onDidChange((change) => {
    if (change.key === key) refresh();
  });
  return {
    refresh,
    resume,
    dispose() {
      disposed = true;
      subscription.dispose();
    },
  };
}

export async function restore(store: Store, seed: Board): Promise<Board> {
  const raw = await store.get(layoutKey(seed));
  if (raw !== null) {
    const parsed = readSnapshot(raw);
    if (!parsed) throw Error("Invalid saved layout");
    return parsed;
  }
  const seen = new Set<string>();
  const slots: Slot[] = [];
  for (const ref of seed.slots) {
    const id = ref && (await store.get("grid.slot." + ref));
    if (isChatId(id) && !seen.has(id)) {
      seen.add(id);
      slots.push(id);
    } else slots.push(null);
  }
  return { ...seed, slots };
}

// Start the first write immediately. Never defer persistence to tab teardown.
export function createWriter(store: Store) {
  let tail: Promise<void> | undefined;
  return (key: string, board: Board) => {
    const value = snapshot(board);
    const write = async () => {
      await store.set(key, value);
    };
    const result: Promise<void> = tail ? tail.then(write, write) : write();
    tail = result;
    const release = () => {
      if (tail === result) tail = undefined;
    };
    result.then(release, release);
    return result;
  };
}
