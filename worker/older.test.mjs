import { assert, test } from "orca/testing";
import { createOlder } from "./older.mjs";

const id = "host_chat";
const panel = "editor-a";
const target = {
  runtimeId: "runtime-1",
  sessionId: "native_chat",
  worktreeId: "tree-a",
  agent: "codex",
};
function page(sequences, hasOlder = true) {
  return {
    sessionId: target.sessionId,
    direction: "before",
    epoch: "epoch-1",
    items: sequences.map((sequence, i) => ({ sequence, itemId: "item-" + i })),
    hasOlder,
    window: { nextCursor: { epoch: "epoch-1", sequence: sequences[0] ?? 8 } },
  };
}

test("older history uses the earliest visible sequence and preserves rows grouped at one boundary", async () => {
  const request = [];
  const pages = [page([3, 3, 4]), page([1, 2], false)];
  const older = createOlder(
    async (runtime, method, params) => {
      assert.equal(runtime, target.runtimeId);
      assert.equal(method, "agentSession.history");
      assert.equal(params.direction, "before");
      assert.equal(params.sessionId, target.sessionId);
      assert.equal(params.cursor.epoch, "epoch-1");
      request.push(params.cursor.sequence);
      return { ok: true, page: pages.shift() };
    },
    async () => target,
  );
  const tail = page([5, 6]);
  tail.window.nextCursor.sequence = 1;
  const token = older.register(id, target, tail, panel);
  assert.ok(token);
  assert.equal(older.register(id, target, tail, panel), token);
  const first = await older.read({ id, token }, undefined, panel);
  assert.deepEqual(
    first.page.items.map((row) => row.sequence),
    [3, 3, 4],
  );
  const last = await older.read({ id, token: first.token }, undefined, panel);
  assert.equal(last.token, undefined);
  assert.deepEqual(request, [5, 3]);
});

test("older history rejects foreign panels, invisible sessions and supplied raw cursors before reading", async () => {
  let lookups = 0;
  const older = createOlder(
    async () => assert.fail(),
    async () => {
      lookups++;
      return target;
    },
  );
  const token = older.register(id, target, page([8]), panel);
  await assert.rejects(older.read({ id, token }, undefined, "editor-b"), { code: "not_permitted" });
  await assert.rejects(older.read({ id: "other_chat", token }, undefined, panel), {
    code: "not_permitted",
  });
  await assert.rejects(older.read({ id, token, cursor: { sequence: 4 } }, undefined, panel), {
    code: "invalid_params",
  });
  await assert.rejects(older.read({ id, token }, AbortSignal.abort(), panel), {
    code: "cancelled",
  });
  assert.equal(lookups, 0);
});

test("an old cursor cannot follow a runtime restart or /clear, even during a page read", async () => {
  let destination = target;
  const older = createOlder(
    async () => {
      destination = { ...target, sessionId: "replaced_chat" };
      return { ok: true, page: page([4]) };
    },
    async () => destination,
  );
  const token = older.register(id, target, page([8]), panel);
  destination = { ...target, runtimeId: "runtime-2" };
  await assert.rejects(older.read({ id, token }, undefined, panel), { code: "conflict" });
  destination = target;
  await assert.rejects(older.read({ id, token }, undefined, panel), { code: "conflict" });
  destination = target;
  older.register(id, target, { ...page([8], false), epoch: "epoch-2" }, panel);
  await assert.rejects(older.read({ id, token }, undefined, panel), { code: "not_permitted" });
});

test("an empty advancing page may continue, a stuck cursor stops, and a reset never merges the new tail", async () => {
  const skipped = page([]);
  skipped.window.nextCursor.sequence = 6;
  const responses = [
    { ok: true, page: skipped },
    { ok: true, page: skipped },
    { ok: false, reset: "epoch_changed", page: page([1]) },
    { ok: true, page: page([8]) },
  ];
  const older = createOlder(
    async () => responses.shift(),
    async () => target,
  );
  const token = older.register(id, target, page([8]), panel);
  const one = await older.read({ id, token }, undefined, panel);
  assert.ok(one.token);
  const two = await older.read({ id, token: one.token }, undefined, panel);
  assert.equal(two.token, undefined);
  await assert.rejects(older.read({ id, token }, undefined, panel), { code: "conflict" });
  await assert.rejects(older.read({ id, token }, undefined, panel), { code: "conflict" });
});
