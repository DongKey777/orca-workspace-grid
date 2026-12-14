import { assert, test } from "orca/testing";
import { createHash } from "node:crypto";
import { createSessionActions } from "./session-actions.mjs";

function fixture() {
  const id = "visible_chat";
  const target = {
    runtimeId: "runtime",
    sessionId: "native_chat",
    worktreeId: "project::/example",
    agent: "codex",
  };
  const page = { sessionId: target.sessionId, epoch: "epoch", fence: 1, items: [] };
  const calls = [];
  const state = {};
  const request = createSessionActions(
    async (host, method, fields) => {
      assert.equal(host, target.runtimeId);
      assert.equal(method, "agentSession.history");
      assert.deepEqual(fields, { sessionId: target.sessionId, direction: "tail", limit: 1 });
      return { ok: true, page };
    },
    async (visibleId, _signal, fresh) => {
      assert.equal(visibleId, id);
      assert.equal(fresh, true);
      return state.removed ? undefined : target;
    },
    async (args) => {
      calls.push(args);
      if (state.timeout) throw Object.assign(Error("timeout"), { code: "timeout" });
      return state.reply ?? { applied: true, name: args[3].slice(7) };
    },
  );
  const run = (action, args = {}, caller = "panel", signal) =>
    request({ id, action, ...args }, signal, caller);
  return { run, page, calls, state, target };
}

test("a rename targets the bound native session, preserving a flag-like title as one value", async () => {
  const { run, calls } = fixture();
  const { key, token, agent } = await run("info");
  assert.equal(agent, "codex");
  assert.equal(
    key,
    createHash("sha256")
      .update(JSON.stringify(["runtime", "native_chat", "epoch", 1]))
      .digest("hex"),
  );
  const name = "--session=other 새 제목";
  assert.deepEqual(await run("rename", { token, name }), { renamed: true });
  await assert.rejects(run("rename", { token, name }), { code: "conflict" });
  assert.deepEqual(calls, [["chat", "rename", "--session=native_chat", "--name=" + name]]);
});

test("only a validated title and a grant for this caller and chat reach the CLI", async () => {
  const { run, calls } = fixture();
  const { token } = await run("info");
  for (const name of ["", "\n", "a\nb", " trailing ", "x".repeat(129)])
    await assert.rejects(run("rename", { token, name }), { code: "invalid_params" });
  const valid = { token, name: "새 제목" };
  for (const extra of [
    { sessionId: "forged_session" },
    { worktree: "active" },
    { operation: "bad" },
  ])
    await assert.rejects(run("rename", { ...valid, ...extra }), { code: "invalid_params" });
  await assert.rejects(run("create", { token }), { code: "invalid_params" });
  await assert.rejects(run("rename", { ...valid, id: "other_chat" }), { code: "conflict" });
  await assert.rejects(run("rename", valid, "other-panel"), { code: "conflict" });
  await assert.rejects(run("rename", valid, ""), { code: "not_permitted" });
  await assert.rejects(run("rename", valid, "panel", AbortSignal.abort()), { code: "cancelled" });
  assert.deepEqual(calls, []);
});

test("a replacement session, worktree, owner or fence invalidates the rename grant", async () => {
  for (const change of [
    ({ page }) => (page.epoch = "other"),
    ({ page }) => page.fence++,
    ({ page }) => (page.sessionId = "other_chat"),
    ({ target }) => (target.runtimeId = "other"),
    ({ target }) => (target.worktreeId = "other"),
    ({ target }) => (target.agent = "other"),
    ({ target, page }) => (target.sessionId = page.sessionId = "other_chat"),
    ({ state }) => (state.removed = true),
  ]) {
    const f = fixture();
    const { token } = await f.run("info");
    change(f);
    await assert.rejects(f.run("rename", { token, name: "새 제목" }), {
      code: f.state.removed ? "not_permitted" : "conflict",
    });
    assert.deepEqual(f.calls, []);
  }
});

test("failed or uncertain renames consume the grant without retry", async () => {
  for (const reply of [{ applied: false }, { applied: true, name: "other" }, null]) {
    const { run, state, calls } = fixture();
    state.reply = reply;
    state.timeout = !reply;
    const valid = { token: (await run("info")).token, name: "새 제목" };
    await assert.rejects(run("rename", valid), { code: reply ? "action_failed" : "timeout" });
    await assert.rejects(run("rename", valid), { code: "conflict" });
    assert.equal(calls.length, 1);
  }
});
