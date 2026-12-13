import { assert, test } from "orca/testing";
import { pairDesktop } from "./auto-pair.mjs";
import { createLive } from "./stream.mjs";
import { encodePairingOffer } from "./stream-runtime.mjs";

const prior = { scope: "runtime", deviceId: "used", lastSeenAt: 10 };
const fresh = { scope: "runtime", deviceId: "new", lastSeenAt: null };
const phone = { scope: "mobile", deviceId: "phone", lastSeenAt: null };
const offer = (overrides = {}) =>
  encodePairingOffer({
    v: 2,
    scope: "runtime",
    endpoint: "ws://127.0.0.1:45123",
    deviceToken: "synthetic-offer",
    pairedDeviceId: fresh.deviceId,
    publicKeyB64: "A".repeat(43) + "=",
    ...overrides,
  });

function fixture(options = {}) {
  const {
    start = [prior],
    before = start,
    after = [...(before ?? []), fresh],
    link = offer(),
  } = options;
  const snapshots = [start, before, after];
  const controller = new AbortController();
  const host = { pid: 4242, port: 45123, shared: false };
  const calls = [];
  const driver = {
    host: () => ({ ...host }),
    devices: async () => ({ devices: snapshots.shift() }),
    ui: async (_, step) => {
      calls.push(step);
      if (step === "open") options.onOpen?.(host, controller);
      return step === "open" ? "ready" : link;
    },
  };
  const connect = async (value) => {
    calls.push("connect");
    if (options.rejectConnect) throw new Error(value);
    assert.equal(value, link);
  };
  return { calls, run: () => pairDesktop("runtime-test", controller.signal, connect, driver) };
}

async function blocked(options, code, expectedCalls) {
  const sim = fixture(options);
  await assert.rejects(sim.run(), { code, message: code });
  assert.deepEqual(sim.calls, expectedCalls);
}

test("only the one new runtime grant reaches connect and its link stays in the worker", async () => {
  const sim = fixture({ start: [prior, phone] });
  assert.equal(await sim.run(), undefined);
  assert.deepEqual(sim.calls, ["open", "issue", "connect"]);
});

test("existing or newly pending runtime links are never replaced", async () => {
  await blocked({ start: [fresh] }, "pending_link", []);
  await blocked({ start: [{ ...fresh, lastSeenAt: 0 }] }, "pending_link", []);
  await blocked({ before: [prior, fresh] }, "pending_link", ["open"]);
  await blocked({ before: [phone] }, "ui_changed", ["open"]);
  for (const start of [[prior, prior], [{}], null]) {
    await blocked({ start }, "not_available", []);
  }
});

test("host replacement, listener widening and cancellation stop before issuance", async () => {
  for (const change of [{ pid: 4567 }, { port: 45124 }, { shared: true }]) {
    await blocked({ onOpen: (host) => Object.assign(host, change) }, "not_local", ["open"]);
  }
  await blocked({ onOpen: (_, controller) => controller.abort() }, "cancelled", ["open"]);
});

test("missing, used, ambiguous or replaced grants cannot authenticate a link", async () => {
  for (const after of [
    [prior],
    [fresh],
    [prior, { ...fresh, lastSeenAt: 100 }],
    [prior, fresh, { ...fresh, deviceId: "other" }],
    [prior, phone],
    [phone, fresh],
    [
      { ...prior, lastSeenAt: null },
      { ...fresh, lastSeenAt: 100 },
    ],
  ]) {
    await blocked({ after }, "check_link", ["open", "issue"]);
  }
});

test("automatic pairing rejects stale identities, nonlocal addresses, wrong ports and relay links", async () => {
  const relay = {
    v: 1,
    directorUrl: "https://director.invalid",
    cellUrl: "https://cell.invalid",
    assignmentEpoch: 0,
    relayHostId: "A".repeat(16),
    inviteToken: "B".repeat(43),
    e2eeFraming: 2,
    inviteExpiresAt: Date.now() + 60000,
  };
  for (const link of [
    offer({ pairedDeviceId: prior.deviceId }),
    offer({ pairedDeviceId: undefined }),
    offer({ endpoint: "ws://remote.invalid:45123" }),
    offer({ endpoint: "ws://127.0.0.1:45124" }),
    offer({ scope: "mobile", relay }),
    "grid-local-v1:" + offer(),
    "orca://pair?code=invalid",
  ]) {
    await blocked({ link }, "check_link", ["open", "issue"]);
  }
});

test("an uncertain connection error never exposes the link or retries issuance", async () => {
  await blocked({ rejectConnect: true }, "check_link", ["open", "issue", "connect"]);
  const onOpen = () => {
    throw new Error(offer());
  };
  await blocked({ onOpen }, "not_available", ["open"]);
});

if (process.platform === "darwin") {
  test("status polling and repeated clicks share one attempt until the runtime changes", async () => {
    const signals = [];
    const live = createLive({}, async (_, signal) => {
      signals.push(signal);
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    });
    const auto = { action: "auto", remember: false };
    const status = { action: "status" };
    try {
      assert.equal((await live.configure(status, "one")).connected, false);
      assert.equal(signals.length, 0);
      for (const input of [auto, status, auto]) {
        assert.equal((await live.configure(input, "one")).issue, "pending");
      }
      assert.equal(signals.length, 1);
      assert.equal(signals[0].aborted, false);
      live.reconcile("two", new Map());
      assert.equal(signals[0].aborted, true);
    } finally {
      live.dispose();
    }
  });
}
