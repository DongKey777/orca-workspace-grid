import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createGrid } from "./grid.mjs";

const id = "visible_chat";
function pane(session) {
  const h = createHash("sha256").update(session).digest("hex");
  const leaf = [
    h.slice(0, 8),
    h.slice(8, 12),
    "4" + h.slice(13, 16),
    "a" + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-");
  return "structured-agent-session-" + session + ":" + leaf;
}

function fixture(mode) {
  const agent = {
    kind: "chat",
    agent: "codex",
    hostId: "local",
    worktreeId: "tree",
    orcaSessionId: id,
  };
  if (mode !== "cli") agent.paneKey = pane("native_chat1");
  const data = { runtimeId: "host", agents: [agent] };
  const gate = Promise.withResolvers();
  let requests = 0;
  let marker = "before";
  const waitOnce = async (value) => {
    if (++requests === 1) await gate.promise;
    return value;
  };
  const page = (sessionId) => ({
    sessionId,
    fence: 1,
    epoch: "epoch",
    working: false,
    queuedMessages: [],
    actionablePromptIds: [],
    items: [
      {
        itemId: "one",
        revision: 1,
        body: { kind: "message", role: "assistant", blocks: [{ type: "text", text: marker }] },
      },
    ],
  });
  const grid = createGrid(
    async ([verb]) => {
      if (verb === "list") return structuredClone(data);
      assert.equal(mode, "cli");
      assert.equal(verb, "read");
      return waitOnce({
        kind: "chat",
        orcaSessionId: id,
        entries: [{ kind: "message", role: "assistant", text: marker }],
      });
    },
    async (_, method, { sessionId }) => {
      assert.equal(method, "agentSession.history");
      return waitOnce({ ok: true, page: page(sessionId) });
    },
  );
  return {
    agent,
    data,
    release: gate.resolve,
    count: () => requests,
    read: () => grid.read({ id }, undefined, "panel"),
    refresh: () => {
      marker = "after";
      return grid.list({ fresh: true });
    },
  };
}

for (const mode of ["cli", "native"]) {
  test(mode + " isolates delayed history across changes to the same visible chat", async () => {
    const changes = {
      runtime: ({ data }) => {
        data.runtimeId = "other";
      },
      worktree: ({ agent }) => {
        agent.worktreeId = "other";
      },
      agent: ({ agent }) => {
        agent.agent = "other";
      },
      removed: ({ data }) => {
        data.agents = [];
      },
      restored: async (f) => {
        f.data.agents = [];
        await f.refresh();
        f.data.agents = [f.agent];
      },
      ...(mode === "cli"
        ? {
            host: ({ agent }) => {
              agent.hostId = "remote";
            },
          }
        : {
            clear: ({ agent }) => {
              agent.paneKey = pane("native_chat2");
            },
          }),
    };
    for (const [name, change] of Object.entries(changes)) {
      const f = fixture(mode);
      const delayed = f.read();
      await flush();
      assert.equal(f.count(), 1);
      await change(f);
      await f.refresh();
      const current = f.read();
      if (name === "removed") await assert.rejects(current, { code: "not_permitted" });
      await flush();
      const separate = f.count();
      f.release();
      await assert.rejects(
        delayed,
        { code: name === "removed" ? "not_permitted" : "conflict" },
        name,
      );
      if (name !== "removed") {
        assert.equal(separate, 2, name);
        assert.equal((await current).entries[0].text, "after", name);
      }
    }
  });
}
test("an in-flight refresh wins over an earlier history read", async () => {
  const f = fixture("cli");
  const pending = f.read();
  await flush();
  f.agent.hostId = "remote";
  f.release();
  const updated = f.refresh();
  await assert.rejects(pending, { code: "conflict" });
  await updated;
});
test("changing the title or activity preserves coalescing", async () => {
  const f = fixture("cli");
  const first = f.read();
  await flush();
  Object.assign(f.agent, { title: "changed", updatedAt: 55, state: "working" });
  await f.refresh();
  const second = f.read();
  await flush();
  f.release();
  assert.deepEqual(await first, await second);
  assert.equal(f.count(), 1);
});

function workspaceFixture() {
  const sessionId = "native_chat1";
  const agent = {
    kind: "chat",
    agent: "codex",
    hostId: "local",
    worktreeId: "tree",
    orcaSessionId: id,
    paneKey: pane(sessionId),
  };
  const worktree = { id: "tree", hostId: "local", identity: { key: "local-tree" } };
  const page = { sessionId, epoch: "epoch", fence: 1, items: [], queuedMessages: [] };
  const state = { active: "grid" };
  const opened = [];
  const sends = [];
  const grid = createGrid(
    async (args) => {
      if (args[0] === "send") {
        sends.push(args);
        return { status: "accepted", receipt: { kind: "chat", orcaSessionId: id } };
      }
      assert.deepEqual(args, ["list"]);
      return { runtimeId: "host", agents: [agent, ...(state.extra ?? [])] };
    },
    async (runtime, method, fields) => {
      assert.equal(runtime, "host");
      assert.equal(method, "agentSession.history");
      if (state.error) throw Object.assign(Error(state.error), { code: state.error });
      assert.equal(fields.sessionId, page.sessionId);
      if (state.hold) await state.hold.promise;
      return { ok: true, page };
    },
    async (args) => {
      assert.deepEqual(args, ["worktree", "show", "--worktree", "id:tree"]);
      return { worktree };
    },
    async () => state.active,
    async (workspace) => {
      opened.push(workspace);
      state.active = state.redirect ?? workspace;
    },
  );
  return { grid, worktree, page, agent, opened, state, sends };
}

test("reveal opens only the verified workspace and leaves an already active workspace alone", async () => {
  const { grid, state, opened } = workspaceFixture();
  const { queue } = await grid.read({ id }, undefined, "panel");
  const input = { id, key: queue.key };
  assert.deepEqual(await grid.reveal(input), { opened: true });
  await grid.reveal(input);
  state.active = "tree";
  await grid.reveal(input);
  assert.deepEqual(opened, ["identity:local-tree"]);
  state.active = "grid";
  state.redirect = "unrelated";
  await assert.rejects(grid.reveal(input), { code: "conflict" });
});

test("reveal rejects stale keys, unverified worktrees, foreign owners and arbitrary routes", async () => {
  const { grid, worktree, agent, page, opened } = workspaceFixture();
  const { key } = await grid.sessionAction({ id, action: "info" }, undefined, "panel");
  const input = { id, key };
  await assert.rejects(grid.reveal({ ...input, workspaceId: "other" }), { code: "invalid_params" });
  await assert.rejects(grid.reveal({ ...input, key: "stale" }), { code: "conflict" });
  page.fence++;
  await assert.rejects(grid.reveal(input), { code: "conflict" });
  page.fence--;
  worktree.id = "other";
  await assert.rejects(grid.reveal(input), { code: "not_permitted" });
  worktree.id = "tree";
  worktree.hostId = "foreign";
  await assert.rejects(grid.reveal(input), { code: "not_permitted" });
  worktree.hostId = "local";
  worktree.runtimeOwnerEnvironmentId = "remote-runtime";
  await assert.rejects(grid.reveal(input), { code: "not_permitted" });
  delete worktree.runtimeOwnerEnvironmentId;
  agent.hostId = "remote";
  await assert.rejects(grid.reveal(input), { code: "not_permitted" });
  assert.deepEqual(opened, []);
});

test("a scoped send survives queue updates but rejects replacement conversations and nonce changes", async () => {
  const { grid, agent, page, sends } = workspaceFixture();
  const { scope } = await grid.read({ id }, undefined, "panel");
  const input = { id, scope, text: "인용한 대화", nonce: randomUUID(), steer: true };
  page.fence++;
  assert.equal((await grid.send(input)).accepted, true);
  await assert.rejects(grid.send({ ...input, scope: "0".repeat(64) }), { code: "conflict" });
  page.epoch = "different";
  await assert.rejects(grid.send({ ...input, nonce: randomUUID() }), { code: "conflict" });
  page.epoch = "epoch";
  page.sessionId = "native_chat2";
  agent.paneKey = pane(page.sessionId);
  await grid.list({ fresh: true });
  await assert.rejects(grid.send({ ...input, nonce: randomUUID() }), { code: "conflict" });
  assert.deepEqual(sends, [["send", "orca_session_id:" + id, "--text=" + input.text, "--now"]]);
});

test("an available structured chat requires its scope and cannot be downgraded on errors", async () => {
  const { grid, agent, state, sends } = workspaceFixture();
  const { scope } = await grid.read({ id }, undefined, "panel");
  const send = (value) => grid.send({ id, text: "본문", nonce: randomUUID(), scope: value });
  for (const invalid of [null, "", true, "malformed", "g".repeat(64)])
    await assert.rejects(send(invalid), { code: "invalid_params" });
  await assert.rejects(send(), { code: "conflict" });
  state.error = "not_permitted";
  await assert.rejects(send(), { code: "not_permitted" });
  state.error = "unavailable";
  await assert.rejects(send(scope), { code: "unavailable" });
  assert.equal((await send()).accepted, true);
  state.error = undefined;
  state.extra = [{ ...agent, paneKey: pane("native_chat2") }];
  await grid.list({ fresh: true });
  await assert.rejects(send(), { code: "conflict" });
  state.extra = [];
  agent.hostId = "remote";
  await grid.list({ fresh: true });
  await assert.rejects(send(scope), { code: "not_permitted" });
  assert.deepEqual(sends, [["send", "orca_session_id:" + id, "--text=본문"]]);
});

test("an inventory change during the send scope check prevents dispatch", async () => {
  const { grid, agent, state, sends } = workspaceFixture();
  const { scope } = await grid.read({ id }, undefined, "panel");
  state.hold = Promise.withResolvers();
  const pending = grid.send({ id, text: "새 메시지", scope, nonce: randomUUID() });
  await flush();
  agent.worktreeId = "other-tree";
  await grid.list({ fresh: true });
  state.hold.resolve();
  await assert.rejects(pending, { code: "conflict" });
  assert.deepEqual(sends, []);
});
