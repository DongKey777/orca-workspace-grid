import { assert, mockEditorHost, test } from "orca/testing";
import {
  parseBoard,
  resize,
  start,
  layoutKey,
  createWriter,
  restore,
  followLayout,
  snapshot,
} from "./sync";
function memoryStorage() {
  const map = new Map<string, string>();
  return {
    get: async (key: string) => map.get(key) ?? null,
    set: async (key: string, value: unknown) => {
      map.set(key, String(value));
    },
  };
}
const key = "dc932c3d-b0dc-49e5-9b9e-24f447a33ed9";
const chat = "f241d98e-a16b-47a8-8208-14c39d1dc081";
test("autosave survives reopening without changing the editor or its dirty state", async () => {
  const original = '{"version":1,"slots":[null,null,null],"splits":{}}';
  const storage = memoryStorage();
  const h = mockEditorHost({ text: original });
  const doc = await start();
  const seed = parseBoard(doc.value)!;
  const board = await restore(storage, seed);
  board.slots = [chat, null];
  board.splits["2"] = [37];
  await createWriter(storage)(layoutKey(seed), board);
  await h.flush();
  assert.equal(h.text, original);
  assert.deepEqual(h.edits, []);
  assert.deepEqual(await restore(storage, parseBoard("")!), board);
  doc.dispose();
  h.dispose();
});
test("legacy references restore once and leave the default layout independent", async () => {
  const seed = parseBoard(JSON.stringify({ version: 1, slots: [key, null], splits: { 2: [41] } }))!;
  const blank = parseBoard("")!;
  const storage = memoryStorage();
  await storage.set("grid.slot." + key, chat);
  const board = await restore(storage, seed);
  assert.deepEqual(board.slots, [chat, null]);
  assert.deepEqual(board.splits["2"], [41]);
  board.slots = [null];
  await createWriter(storage)(layoutKey(seed), board);
  assert.deepEqual((await restore(storage, seed)).slots, [null]);
  assert.deepEqual(await restore(storage, blank), blank);
});
test("rapid saves capture independent snapshots, preserve order and recover from a failed write", async () => {
  const seed = parseBoard("")!;
  let unblock = () => {};
  const delay = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const calls: number[] = [];
  const save = createWriter({
    get: async () => null,
    set: async (_, value) => {
      calls.push(JSON.parse(String(value)).slots.length);
      if (calls.length === 1) {
        await delay;
        throw Error("unavailable");
      }
    },
  });
  const first = save("x", seed).then(
    () => false,
    () => true,
  );
  seed.slots.pop();
  const second = save("x", seed);
  seed.slots.pop();
  const last = save("x", seed);
  assert.deepEqual(calls, [3]);
  unblock();
  assert.ok(await first);
  await Promise.all([second, last]);
  assert.deepEqual(calls, [3, 2, 1]);
});
test("reject injected fields, invalid references, duplicate refs and excess panes", () => {
  for (const slots of [[key, key], [], [1], ["__proto__"], Array(7).fill(null)]) {
    assert.equal(parseBoard(JSON.stringify({ version: 1, slots })), null);
  }
  assert.equal(parseBoard('{"version":1,"slots":[null],"send":"anything"}'), null);
  assert.equal(parseBoard('{"version":2,"slots":[null]}'), null);
});
test("shrink removes blanks first and retains focused pane", () => {
  assert.deepEqual(resize(["a", "b", null, "c"], 2, 3), ["a", "c"]);
  assert.deepEqual(resize(["a"], 3, 0), ["a", null, null]);
});

function sharedStore() {
  let notify: ((change: { key: string }) => void) | undefined;
  let raw: string | null = null;
  const board = parseBoard("")!;
  const sharedKey = layoutKey(board);
  const store = {
    get: async (_key: string) => raw,
    onDidChange(listener: (change: { key: string }) => void) {
      notify = listener;
      return {
        dispose: () => {
          notify = undefined;
        },
      };
    },
  };
  return {
    board,
    sharedKey,
    store,
    change(value: string, key = sharedKey) {
      raw = value;
      notify?.({ key });
    },
  };
}

test("shared layouts ignore own writes, unrelated keys and invalid snapshots", async () => {
  const { board, sharedKey, store, change } = sharedStore();
  const updates: string[] = [];
  const observer = followLayout(
    store,
    sharedKey,
    () => true,
    () => board,
    (next) => {
      updates.push(snapshot(next));
      return true;
    },
  );
  const alternate = snapshot({ ...board, slots: [chat, null], splits: { 2: [41] } });
  change(alternate, sharedKey + ".focus");
  await Promise.resolve();
  change(snapshot(board));
  await Promise.resolve();
  change('{"version":2,"slots":["term_fake"]}');
  await Promise.resolve();
  assert.deepEqual(updates, []);
  change(alternate);
  await Promise.resolve();
  observer.dispose();
  change(alternate);
  await Promise.resolve();
  assert.deepEqual(updates, [alternate]);
});

test("busy editors defer external changes and resume only with the latest layout", async () => {
  const { board, sharedKey, store, change } = sharedStore();
  let idle = false,
    focused = true;
  const updates: number[] = [];
  const observer = followLayout(
    store,
    sharedKey,
    () => idle,
    () => board,
    (next) => {
      if (focused) return false;
      updates.push(next.slots.length);
      return true;
    },
  );
  change(snapshot({ ...board, slots: [chat] }));
  change(snapshot({ ...board, slots: [chat, null] }));
  idle = true;
  observer.resume();
  await Promise.resolve();
  assert.deepEqual(updates, []);
  focused = false;
  observer.resume();
  await Promise.resolve();
  observer.resume();
  await Promise.resolve();
  assert.deepEqual(updates, [2]);
  observer.dispose();
});

test("an outstanding snapshot read cannot undo a newer local save or a document replacement", async () => {
  const { board, sharedKey, store, change } = sharedStore();
  let resolve: (raw: string) => void = () => {};
  store.get = () =>
    new Promise<string>((r) => {
      resolve = r;
    });
  const updates: number[] = [];
  const observer = followLayout(
    store,
    sharedKey,
    () => true,
    () => board,
    (next) => {
      updates.push(next.slots.length);
      return true;
    },
  );
  const stale = snapshot({ ...board, slots: [chat] });
  change(stale);
  board.slots = [chat, null];
  observer.refresh();
  resolve(stale);
  await Promise.resolve();
  resolve(snapshot(board));
  await Promise.resolve();
  change(stale);
  observer.dispose();
  resolve(stale);
  await Promise.resolve();
  assert.deepEqual(updates, []);
});
