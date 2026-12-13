import { assert, test } from "orca/testing";
import { createHash, randomUUID } from "node:crypto";
import { createSlash } from "./slash.mjs";
import { fingerprint } from "./queue-model.mjs";

function setup() {
  const target = {
    runtimeId: "fixture",
    sessionId: "native-chat",
    worktreeId: "workspace",
    agent: "codex",
  };
  const options = {
    current: { interactionMode: "default" },
    conversationCommands: ["clear", "compact"],
    compactInstructions: true,
    threadGoal: { current: null },
  };
  const page = {
    sessionId: target.sessionId,
    epoch: "first",
    fence: 4,
    working: false,
    actionablePromptIds: [],
    queuedMessages: [],
  };
  const key = createHash("sha256")
    .update(JSON.stringify([target.runtimeId, target.sessionId, page.epoch, page.fence]))
    .digest("hex");
  const writes = [];
  const behavior = {};
  const dispatch = createSlash(
    async (host, method, params) => {
      assert.equal(host, target.runtimeId);
      if (method === "agentSession.options") return options;
      if (method === "agentSession.history") return { ok: true, page };
      const { envelope, ...fields } = params;
      assert.equal(envelope.sessionId, target.sessionId);
      assert.equal(envelope.payloadFingerprint, fingerprint(method, target.sessionId, fields));
      assert.equal(envelope.expectedRuntimeFence, page.fence);
      writes.push({ method, fields });
      if (behavior.refuse) return { ok: false };
      if (behavior.failure) throw Error("unconfirmed");
      if (method === "agentSession.threadGoal")
        return { ok: true, value: { change: fields.change.kind } };
      if (method === "agentSession.setOption") return { ok: true, value: fields };
      assert.equal(method, "agentSession.conversationCommand");
      return {
        ok: true,
        value: {
          command: fields.command,
          state: "completed",
          ...(fields.delivery ? { queued: { messageId: "abc" } } : {}),
        },
      };
    },
    async (id, signal, fresh) => {
      assert.equal(id, "test_chat");
      assert.equal(fresh, true);
      return behavior.unlinked ? undefined : target;
    },
  );
  const run = (command, argument = "", extra = {}, caller = "editor") =>
    dispatch(
      {
        id: "test_chat",
        key,
        nonce: randomUUID(),
        command,
        argument,
        confirmed: false,
        ...extra,
      },
      undefined,
      caller,
    );
  return { page, options, writes, run, target, behavior };
}

test("only explicit resets on an idle verified chat may clear context", async () => {
  const { page, writes, run, target } = setup();
  for (const alias of ["clear", "new"]) {
    await assert.rejects(run(alias), /not_permitted/);
    await assert.rejects(run(alias, "x", { confirmed: true }), /invalid_params/);
    assert.equal((await run(alias, "", { confirmed: true })).accepted, true);
  }
  assert.deepEqual(
    writes.map((w) => w.fields),
    [{ command: "clear" }, { command: "clear" }],
  );
  target.agent = "claude";
  await assert.rejects(run("new", "", { confirmed: true }), /not_permitted/);
  for (const blocked of [
    { working: true },
    { queuedMessages: [{}] },
    { queuePause: {} },
    { submissions: [{ dispatchState: "pending" }] },
    { actionablePromptIds: ["item"] },
  ]) {
    const old = { ...page };
    Object.assign(page, blocked);
    await assert.rejects(run("clear", "", { confirmed: true }), /conflict/);
    delete page.queuePause;
    delete page.submissions;
    Object.assign(page, old);
  }
  assert.equal(writes.length, 2);
});

test("compaction honors host capability and sends only the native queued command when working", async () => {
  const { options, page, run, writes } = setup();
  assert.deepEqual(await run("compact"), { accepted: true, queued: false });
  page.working = true;
  assert.deepEqual(await run("compact", "요점\n유지"), { accepted: true, queued: true });
  assert.deepEqual(writes[1], {
    method: "agentSession.conversationCommand",
    fields: { command: "compact", instructions: "요점\n유지", delivery: "queue-if-active" },
  });
  options.compactInstructions = false;
  await assert.rejects(run("compact", "설명"), /not_permitted/);
  options.conversationCommands = [];
  await assert.rejects(run("compact"), /not_permitted/);
  assert.equal(writes.length, 2);
});

test("goal control and interaction mode never use an ordinary agent message", async () => {
  const { run, writes, options } = setup();
  await run("goal", "검사 마치기");
  await run("goal", "pause");
  await run("goal", "RESUME");
  await assert.rejects(run("goal", "clear"), /not_permitted/);
  await run("goal", "clear", { confirmed: true });
  await run("plan");
  await run("default");
  assert.deepEqual(
    writes.map((w) => w.fields),
    [
      { change: { kind: "set", objective: "검사 마치기" } },
      { change: { kind: "status", status: "paused" } },
      { change: { kind: "status", status: "active" } },
      { change: { kind: "clear" } },
      { key: "interactionMode", value: "plan" },
      { key: "interactionMode", value: "default" },
    ],
  );
  delete options.threadGoal;
  delete options.current.interactionMode;
  await assert.rejects(run("goal", "pause"), /not_permitted/);
  await assert.rejects(run("plan"), /not_permitted/);
  await assert.rejects(run("goal", "x".repeat(4001)), /invalid_params/);
  assert.equal(writes.length, 6);
});

test("stale and invalid actions do not write and uncertain results are not repeated", async () => {
  const { page, run, writes, behavior } = setup();
  await assert.rejects(run("shell"), /invalid_params/);
  await assert.rejects(run("compact", "", { method: "agentSession.send" }), /invalid_params/);
  await assert.rejects(run("compact", "", {}, ""), /not_permitted/);
  behavior.unlinked = true;
  await assert.rejects(run("compact"), /not_permitted/);
  behavior.unlinked = false;
  page.epoch = "new";
  await assert.rejects(run("compact"), /conflict/);
  assert.equal(writes.length, 0);
  page.epoch = "first";
  behavior.failure = true;
  const nonce = randomUUID();
  for (let i = 0; i < 2; i++) await assert.rejects(run("compact", "", { nonce }), /unconfirmed/);
  await assert.rejects(run("compact", "", { nonce }, "another"), /conflict/);
  assert.equal(writes.length, 1);
  behavior.failure = false;
  behavior.refuse = true;
  await assert.rejects(run("compact"), /conflict/);
  assert.equal(writes.length, 2);
});
