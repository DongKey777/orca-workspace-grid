import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
    mode === "live" ? { reconcile() {}, watch: (_, t) => page(t.sessionId) } : undefined,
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

for (const mode of ["cli", "native", "live"]) {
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
