import { assert, test } from "orca/testing";
import { createHash } from "node:crypto";
import { createSessionActions } from "./session-actions.mjs";
import { fingerprint } from "./queue-model.mjs";

function fixture() {
  const id = "visible_chat";
  const target = {
    runtimeId: "runtime",
    sessionId: "native_chat",
    worktreeId: "project::/example",
    agent: "codex",
  };
  const page = { sessionId: target.sessionId, epoch: "epoch", fence: 1 };
  const calls = [];
  const state = { supported: true };
  const request = createSessionActions(
    async (host, method, fields) => {
      assert.equal(host, target.runtimeId);
      if (method === "agentSession.history") return { ok: true, page };
      calls.push([method, fields]);
      if (method === "agentSession.createSupport") return { supported: state.supported };
      if (method === "session.tabs.list") {
        assert.deepEqual(fields, { worktree: "id:" + target.worktreeId });
        if (state.failed) throw Error("not available");
        return { worktree: target.worktreeId, ...state.tabs };
      }
      if (method === "agentSession.create") {
        if (state.timeout) throw Error("timeout");
        return { ok: true, value: { sessionId: fields.envelope.sessionId } };
      }
      if (method === "agentSession.rename") return { applied: true, name: fields.name };
      throw Error("Unexpected call");
    },
    async (_id, _signal, fresh) => {
      assert.equal(fresh, true);
      return target;
    },
  );
  const run = (action, args = {}, caller = "panel") =>
    request({ id, action, ...args }, undefined, caller);
  return { run, page, calls, state, target, overlay: request.overlay };
}

test("session menu uses the bound local workspace and creates a chat without a message", async () => {
  const { run, calls } = fixture();
  const { key, token } = await run("info");
  assert.equal(
    key,
    createHash("sha256")
      .update(JSON.stringify(["runtime", "native_chat", "epoch", 1]))
      .digest("hex"),
  );
  const { created } = await run("create", { token });
  const fields = { worktree: "id:project::/example", agent: "codex" };
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ["agentSession.createSupport", fields]);
  const [method, { envelope, ...actual }] = calls[1];
  assert.equal(method, "agentSession.create");
  assert.deepEqual(actual, fields);
  assert.equal(envelope.sessionId, created);
  assert.equal(envelope.expectedRuntimeFence, null);
  assert.equal(envelope.payloadFingerprint, fingerprint(method, created, fields));
});

test("rename validates the same menu, panel, worktree and chat before dispatch", async () => {
  const { run, calls, page, target } = fixture();
  const { token } = await run("info");
  for (const name of ["", "\n", "a\nb", " trailing ", "x".repeat(129)])
    await assert.rejects(run("rename", { token, name }));
  for (const extra of [
    { id: "other_chat" },
    { sessionId: "forged_session" },
    { worktree: "active" },
    { operation: "bad" },
  ])
    await assert.rejects(run("rename", { token, name: "새 제목", ...extra }));
  await assert.rejects(run("rename", { token, name: "새 제목" }, "other-panel"));
  page.epoch = "other";
  await assert.rejects(run("rename", { token, name: "새 제목" }));
  const next = await run("info");
  target.worktreeId = "different";
  await assert.rejects(run("create", { token: next.token }));
  assert.equal(calls.length, 0);
  const latest = await run("info");
  await run("rename", { token: latest.token, name: "새 제목" });
  assert.deepEqual(calls, [["agentSession.rename", { sessionId: "native_chat", name: "새 제목" }]]);
});

test("an unsupported or uncertain launch cannot fall back or replay", async () => {
  const { run, state, calls } = fixture();
  state.supported = false;
  await assert.rejects(run("create", { token: (await run("info")).token }));
  state.supported = true;
  state.timeout = true;
  const { token } = await run("info");
  await assert.rejects(run("create", { token }));
  await assert.rejects(run("create", { token }));
  assert.equal(calls.filter(([m]) => m === "agentSession.create").length, 1);
});

test("a confirmed empty tab stays selectable until agent list publishes it", async () => {
  const { run, state, overlay, calls, target } = fixture();
  const source = {
    worktreeId: target.worktreeId,
    hostId: "local",
    workspace: "main",
    repo: "project",
    orcaSessionId: "visible_chat",
    kind: "chat",
  };
  const data = { runtimeId: target.runtimeId, agents: [source] };
  const { created } = await run("create", { token: (await run("info")).token });
  const tab = {
    type: "agent-session",
    sessionId: created,
    agent: "codex",
    title: "Codex Chat",
    id: "agent-session:" + created,
  };
  state.tabs = { tabs: [tab, { ...tab, sessionId: "unrelated" }] };
  const augmented = await overlay(data);
  assert.equal(augmented.agents.length, 2);
  const empty = augmented.agents[1];
  assert.equal(empty.orcaSessionId, created);
  assert.equal(empty.worktreeId, target.worktreeId);
  assert.equal(empty.workspace, "main");
  assert.equal(empty.repo, "project");
  const digest = createHash("sha256").update(created).digest("hex");
  assert.equal(
    empty.paneKey,
    "structured-agent-session-" +
      created +
      ":" +
      digest.slice(0, 8) +
      "-" +
      digest.slice(8, 12) +
      "-4" +
      digest.slice(13, 16) +
      "-a" +
      digest.slice(17, 20) +
      "-" +
      digest.slice(20, 32),
  );
  assert.equal(data.agents.length, 1);
  tab.title = "renamed";
  assert.equal((await overlay(data)).agents[1].title, "renamed");
  const count = calls.length;
  const listed = { ...data, agents: [source, { ...empty, state: "working" }] };
  assert.equal(await overlay(listed), listed);
  assert.equal(await overlay(data), data);
  assert.equal(calls.length, count);
});

test("a closed, ambiguous or foreign chat is never synthesized", async () => {
  for (const mode of [
    "foreign-runtime",
    "other-workspace",
    "wrong-agent",
    "duplicate",
    "closed",
    "unavailable",
    "lineage",
  ]) {
    const { run, state, overlay, target } = fixture();
    const { created } = await run("create", { token: (await run("info")).token });
    const tab = { type: "agent-session", sessionId: created, agent: target.agent, title: "Empty" };
    state.tabs = { tabs: [tab] };
    const data = { runtimeId: target.runtimeId, agents: [] };
    const first = (await overlay(data)).agents[0];
    assert.equal(first.orcaSessionId, created);
    if (mode === "foreign-runtime") data.runtimeId = "other";
    if (mode === "other-workspace") state.tabs.worktree = "another";
    if (mode === "wrong-agent") tab.agent = "claude";
    if (mode === "duplicate") state.tabs.tabs.push(tab);
    if (mode === "closed") state.tabs.tabs = [];
    if (mode === "unavailable") state.failed = true;
    if (mode === "lineage") data.agents.push({ ...first, orcaSessionId: "old_alias" });
    assert.equal(await overlay(data), data);
    if (mode === "closed") {
      state.tabs.tabs = [tab];
      assert.equal(await overlay(data), data);
    }
  }
});

test("reconcile all new chats in a workspace with a single tab read", async () => {
  const { run, state, overlay, target, calls } = fixture();
  const tabs = [];
  for (let i = 0; i < 3; i++) {
    const { created } = await run("create", { token: (await run("info")).token });
    tabs.push({
      type: "agent-session",
      sessionId: created,
      agent: target.agent,
      title: "New " + i,
    });
  }
  state.tabs = { tabs };
  const data = await overlay({ runtimeId: target.runtimeId, agents: [] });
  assert.equal(data.agents.length, 3);
  assert.equal(calls.filter(([method]) => method === "session.tabs.list").length, 1);
});
