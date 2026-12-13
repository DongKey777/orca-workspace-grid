import { assert, test } from "orca/testing";
import { createOptions } from "./options.mjs";

const id = "session_A",
  owner = {
    runtimeId: "runtime_A",
    sessionId: "019abb88-aabb-7aaa-8ddd-aaaaa1234ddd",
    worktreeId: "repo::/private/path",
    agent: "codex",
  };

function fixture() {
  const target = { ...owner };
  const page = { sessionId: target.sessionId, epoch: "epoch_A", fence: 2 };
  const raw = {
    current: {
      model: "alpha",
      effort: "medium",
      permissionMode: "own",
      reportedPermissionMode: "ask",
      reportedModel: "private",
      acceptedInputSources: { model: "saved" },
    },
    models: [
      {
        id: "alpha",
        label: "Alpha",
        defaultEffort: "medium",
        efforts: [{ value: "medium", label: "Medium" }],
        chatEfforts: [{ value: "high", label: "High" }],
      },
      { id: "beta", label: "Beta", efforts: [{ value: "low", label: "Low" }] },
    ],
    threadGoal: { current: { objective: "private" } },
    transcriptPath: "/private/session",
  };
  const calls = [],
    writes = [];
  const opts = createOptions(
    async (rid, method, params) => {
      assert.equal(rid, target.runtimeId);
      calls.push(method);
      switch (method) {
        case "agentSession.options":
          assert.deepEqual(params, { sessionId: target.sessionId });
          return raw;
        case "agentSession.history":
          assert.deepEqual(params, { sessionId: target.sessionId, direction: "tail", limit: 1 });
          return { ok: true, page };
        case "agentSession.setOption": {
          writes.push(params);
          if (raw.reject) return { ok: false };
          if (raw.lost) throw new Error("lost response");
          const { key, value } = params;
          raw.current[key] = key === "fastMode" ? value === "true" : value;
          return { ok: true, value: { key, value, options: { [key]: value } } };
        }
        default:
          throw new Error("unexpected request");
      }
    },
    async (key) => (key === id ? target : null),
  );
  const get = () => opts({ id, action: "get" });
  const set = (version, key, value) => opts({ id, action: "set", key, value, version });
  return { get, set, calls, writes, target, page, raw, opts };
}

test("option reads are cached per conversation, combine chat efforts and expose only display fields", async () => {
  const { get, calls, target, raw } = fixture();
  const [a, b] = await Promise.all([get(), get()]);
  assert.deepEqual(a, b);
  assert.deepEqual(a, await get());
  assert.deepEqual(calls, ["agentSession.options", "agentSession.history"]);
  assert.equal(a.permissionSource, "own");
  assert.equal(a.permission, "ask");
  assert.deepEqual(
    a.models[0].efforts.map((e) => e.value),
    ["medium", "high"],
  );
  assert.doesNotMatch(JSON.stringify(a), /private|session_A|epoch_A|runtime_A|019abb88/);
  target.runtimeId = "other-runtime";
  raw.current.permissionMode = "accept-edits";
  const fresh = await get();
  assert.equal(fresh.permission, "accept-edits");
  assert.notEqual(fresh.version, a.version);
});

test("a pick targets this chat and matches the native setOption wire fingerprints", async () => {
  const { get, set, writes } = fixture();
  const first = await get();
  const second = await set(first.version, "effort", "high");
  assert.equal(second.effort, "high");
  const third = await set(second.version, "model", "beta");
  assert.equal(third.model, "beta");
  assert.deepEqual(await get(), third);
  assert.deepEqual(
    writes.map((w) => w.envelope.payloadFingerprint),
    [
      "7419bc4356237402f59cac67c72311a3dfa64d47a1541ab1787e585eae181668",
      "85581b446bc92057633504a5e9b0e7a505b1af635dcb1956177daf3d5c3437b7",
    ],
  );
  for (const { envelope } of writes) {
    assert.equal(envelope.expectedRuntimeFence, 2);
    assert.equal(envelope.sessionId, owner.sessionId);
    assert.match(envelope.clientOperationId, /^\d{13}-[a-f0-9]{32}$/);
  }
});

test("a replaced host, a new conversation, changed options or an obsolete fence invalidate old menu items", async () => {
  for (const change of [
    (f) => (f.target.runtimeId = "runtime_B"),
    (f) => f.page.fence++,
    (f) => (f.page.epoch = "other"),
    (f) => (f.raw.current.model = "beta"),
    (f) => (f.target.sessionId = "replacement"),
    (f) => (f.target.worktreeId = "new-context"),
  ]) {
    const fixtureState = fixture();
    const { version } = await fixtureState.get();
    change(fixtureState);
    await assert.rejects(fixtureState.set(version, "effort", "high"), { code: "conflict" });
    assert.equal(fixtureState.writes.length, 0);
  }
});

test("never accept permissions, unknown model choices, efforts from another model or an injected key", async () => {
  const { get, set, writes, opts, raw } = fixture();
  const { version } = await get();
  await assert.rejects(set(version, "permissionMode", "full-access"), { code: "invalid_params" });
  await assert.rejects(set(version, "model", "hidden"), { code: "not_permitted" });
  await assert.rejects(set(version, "effort", "low"), { code: "not_permitted" });
  await assert.rejects(opts({ id, action: "get", key: "model" }), { code: "invalid_params" });
  await assert.rejects(opts({ id: "other_chat", action: "get" }), { code: "not_permitted" });
  raw.modelsKnown = false;
  await assert.rejects(set(version, "model", "beta"));
  assert.equal(writes.length, 0);
});

test("one competing pick wins, unconfirmed or refused writes do not retry", async () => {
  const { get, set, writes } = fixture();
  const { version } = await get();
  const results = await Promise.allSettled([
    set(version, "model", "beta"),
    set(version, "effort", "high"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(writes.length, 1);
  for (const key of ["reject", "lost"]) {
    const state = fixture();
    state.raw[key] = true;
    await assert.rejects(state.set((await state.get()).version, "model", "beta"));
    assert.equal(state.writes.length, 1);
  }
});

test("speed uses only the active model's tier IDs, not labels, and retains the Standard choice", async () => {
  const { raw, get, set, writes } = fixture();
  raw.models[0].serviceTiers = [
    { label: "Fast", value: "priority" },
    { label: "Flex", value: "flex" },
  ];
  raw.models[1].serviceTiers = [{ label: "Other", value: "other" }];
  raw.current.serviceTier = "default";
  raw.accountUsage = true;
  raw.canSwitchAccount = true;
  raw.accountId = "secret-person";
  const view = await get();
  assert.deepEqual(view.speed, {
    key: "serviceTier",
    choices: [
      { value: "default", label: "Standard" },
      { value: "priority", label: "Fast" },
      { value: "flex", label: "Flex" },
    ],
    value: "default",
  });
  assert.equal(view.accountControls, true);
  assert.doesNotMatch(JSON.stringify(view), /secret-person/);
  for (const invalid of ["Fast", "other", "unsupported"])
    await assert.rejects(set(view.version, "serviceTier", invalid), { code: "not_permitted" });
  await assert.rejects(set(view.version, "fastMode", "true"), { code: "not_permitted" });
  for (const key of ["accountId", "agent", "permissionMode", "newOption"])
    await assert.rejects(set(view.version, key, "anything"), { code: "invalid_params" });
  assert.equal(writes.length, 0);
  const fast = await set(view.version, "serviceTier", "priority");
  assert.equal(fast.speed.value, "priority");
  const flex = await set(fast.version, "serviceTier", "flex");
  const normal = await set(flex.version, "serviceTier", "default");
  assert.equal(normal.speed.value, "default");
  await set(normal.version, "serviceTier", "default");
  assert.deepEqual(
    writes.map(({ key, value }) => [key, value]),
    [
      ["serviceTier", "priority"],
      ["serviceTier", "flex"],
      ["serviceTier", "default"],
    ],
  );
});

test("boolean Fast requires explicit session and model support and encodes a string on the wire", async () => {
  const { raw, get, set, target, writes } = fixture();
  target.agent = "claude";
  raw.current.model = "resolved";
  raw.current.fastMode = false;
  raw.current.fastModeState = "cooldown";
  raw.models[0].resolvedModel = "resolved";
  raw.models[0].supportsFastMode = true;
  raw.fastModeSupport = { supported: true };
  raw.listedModelIds = ["alpha"];
  const view = await get();
  assert.equal(view.speed.key, "fastMode");
  assert.equal(view.speed.value, "false");
  assert.equal(view.speed.cooldown, true);
  await assert.rejects(set(view.version, "fastMode", true), { code: "invalid_params" });
  await assert.rejects(set(view.version, "fastMode", "fast"), { code: "not_permitted" });
  const fast = await set(view.version, "fastMode", "true");
  assert.equal(fast.speed.value, "true");
  const standard = await set(fast.version, "fastMode", "false");
  assert.equal(standard.speed.value, "false");
  assert.deepEqual(
    writes.map((w) => w.value),
    ["true", "false"],
  );
});

test("speed writes recheck model capability and do not assume fallback or unknown capabilities", async () => {
  for (const change of [
    (raw) => {
      raw.models[0].supportsFastMode = false;
    },
    (raw) => {
      raw.fastModeSupport = { supported: false };
    },
    (raw) => {
      raw.modelsKnown = false;
    },
    (raw) => {
      raw.current.fallbackModel = "beta";
    },
    (raw) => {
      raw.listedModelIds = ["beta"];
    },
    (raw) => {
      raw.models[0].serviceTiers = [{ value: "flex", label: "Flex" }];
    },
  ]) {
    const { get, set, raw, writes } = fixture();
    raw.models[0].supportsFastMode = true;
    raw.fastModeSupport = { supported: true };
    const { version } = await get();
    change(raw);
    await assert.rejects(set(version, "fastMode", "true"), { code: "conflict" });
    assert.equal(writes.length, 0);
  }
});
