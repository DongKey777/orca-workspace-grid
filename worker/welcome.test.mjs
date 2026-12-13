import { assert, test } from "orca/testing";
import { createLive } from "./stream.mjs";

function fixture({ remembered = false, secure = true, secret } = {}) {
  const stored = new Map(remembered ? [["grid.live.remember", true]] : []);
  const events = [];
  const orca = {
    grantedCapabilities: ["storage:own", "secrets:own"],
    storage: {
      async get(k) {
        return stored.get(k) ?? null;
      },
      async set(k, v) {
        stored.set(k, v);
      },
      async delete(k) {
        stored.delete(k);
      },
    },
    host: {
      async call(method) {
        events.push(method);
        return { status: secure ? "os-keyring" : "unavailable" };
      },
    },
    secrets: {
      async get() {
        events.push("read");
        return secret;
      },
      async set(_, value) {
        secret = value;
      },
      async delete() {
        events.push("forget");
        secret = undefined;
      },
    },
  };
  const live = (options) =>
    createLive(
      orca,
      async () => {
        events.push("pair");
      },
      options,
    );
  return { stored, events, live, orca };
}
const ask = (live, panel = "first", action = "claim") => live.welcome({ action }, panel);
const status = (live) => live.configure({ action: "status" }, "fixture");
const disconnect = (live) => live.configure({ action: "disconnect" }, "fixture");
const synthetic = "grid-local-v1:" + "test-only-private-value";
const connection = () => ({ credential: synthetic, close() {} });
function failed(state) {
  assert.equal(state.configured, true);
  assert.equal(state.auto, false);
  assert.equal(state.connected, false);
  assert.equal(state.issue, "restore_failed");
  assert.doesNotMatch(JSON.stringify(state), /test-only-private-value/);
}

test("an orphaned remember flag exposes disconnect and blocks silent replacement", async () => {
  for (const state of [
    {},
    { secret: "obsolete" },
    { secret: 42 },
    { secure: false, secret: synthetic },
  ]) {
    const { live, stored, events } = fixture({ remembered: true, ...state });
    const l = live({
      connect: () => {
        throw Error("unexpected connection");
      },
    });
    try {
      failed(await status(l));
      if (process.platform === "darwin")
        failed(await l.configure({ action: "auto", remember: false }, "fixture"));
      assert.equal(events.includes("pair"), false);
      assert.equal(events.includes("forget"), false);
      assert.equal(stored.get("grid.live.remember"), true);
      assert.equal((await ask(l)).show, false);
      const after = await disconnect(l);
      assert.equal(after.configured, false);
      assert.equal(after.issue, undefined);
      assert.equal(after.auto, process.platform === "darwin");
      assert.equal(stored.has("grid.live.remember"), false);
      assert.equal(events.includes("forget"), true);
      if (process.platform === "darwin") {
        await l.configure({ action: "auto", remember: false }, "fixture");
        assert.equal(events.filter((e) => e === "pair").length, 1);
      }
    } finally {
      l.dispose();
    }
  }
});

test("a rejected saved key is never retried or disclosed and a fresh manual link can replace it", async () => {
  for (const code of ["invalid_params", "conflict", "not_permitted"]) {
    const { live, stored, events } = fixture({ remembered: true, secret: synthetic });
    let attempts = 0,
      now = 0;
    const l = live({
      clock: () => now,
      connect: async (value) => {
        if (value === synthetic) {
          attempts++;
          throw Object.assign(Error(synthetic), { code });
        }
        return connection();
      },
    });
    try {
      failed(await status(l));
      now += 60000;
      failed(await status(l));
      assert.equal(attempts, 1);
      assert.equal(events.includes("forget"), false);
      await disconnect(l);
      const connected = await l.configure(
        { action: "connect", code: "orca://pair?code=fake", remember: true },
        "fixture",
      );
      assert.equal(connected.connected, true);
      assert.equal(connected.saved, true);
      assert.equal(connected.issue, undefined);
      assert.equal(stored.get("grid.live.remember"), true);
    } finally {
      l.dispose();
    }
  }
});

test("transient restore failures stop polling, retain saved data and allow a deliberate retry", async () => {
  const { live, stored, events } = fixture({ remembered: true, secret: synthetic });
  let now = 0,
    attempts = 0;
  const l = live({
    clock: () => now,
    connect: async () => {
      if (++attempts < 4) throw Error(synthetic);
      return connection();
    },
  });
  const watch = () =>
    l.watch("test-slot", { runtimeId: "fixture", sessionId: "test-chat" }, "panel");
  try {
    l.show({ ids: ["test-slot"] }, "panel");
    for (let i = 0; i < 3; i++) {
      watch();
      failed(await status(l));
      now += 10000;
    }
    watch();
    assert.equal(attempts, 3);
    const restored = await status(l);
    assert.equal(restored.connected, true);
    assert.equal(restored.saved, true);
    assert.equal(restored.issue, undefined);
    assert.equal(stored.get("grid.live.remember"), true);
    assert.equal(events.includes("forget"), false);
  } finally {
    l.dispose();
  }
});

test("disconnect invalidates an in-flight automatic restore before it can reattach", async () => {
  const { live, stored } = fixture({ remembered: true, secret: synthetic });
  let release,
    started,
    closed = false;
  const ready = new Promise((resolve) => (started = resolve));
  const l = live({
    connect: async () => {
      started();
      return new Promise(
        (resolve) =>
          (release = () =>
            resolve({
              ...connection(),
              close() {
                closed = true;
              },
            })),
      );
    },
  });
  try {
    l.show({ ids: ["test-slot"] }, "panel");
    l.watch("test-slot", { runtimeId: "fixture", sessionId: "test-chat" }, "panel");
    await ready;
    assert.equal((await disconnect(l)).configured, false);
    release();
    const after = await status(l);
    assert.equal(closed, true);
    assert.equal(after.connected, false);
    assert.equal(after.configured, false);
    assert.equal(stored.has("grid.live.remember"), false);
  } finally {
    l.dispose();
  }
});

test("disconnect attempts both deletions on host failure and masks host errors", async () => {
  const { live, events, orca } = fixture({ remembered: true });
  orca.storage.delete = async () => {
    throw Error(synthetic);
  };
  const l = live();
  try {
    await assert.rejects(disconnect(l), { code: "unavailable", message: "unavailable" });
    assert.equal(events.includes("forget"), true);
    failed(await status(l));
  } finally {
    l.dispose();
  }
});

test("only one tab receives the welcome and only its acknowledgement persists", async () => {
  const { live, events, stored } = fixture();
  const first = live();
  try {
    const [a, b] = await Promise.all([ask(first), ask(first, "other")]);
    assert.deepEqual(a, { show: true, auto: process.platform === "darwin", canSave: true });
    assert.equal(b.show, false);
    await ask(first, "other", "shown");
    await ask(first, "other", "release");
    assert.equal(stored.size, 0);
    assert.equal((await ask(first, "other")).show, false);
    await ask(first, "first", "shown");
    assert.deepEqual([...stored], [["grid.live.welcome.v1", true]]);
    assert.equal((await ask(first)).show, false);
  } finally {
    first.dispose();
  }
  const next = live();
  try {
    assert.equal((await ask(next, "new")).show, false);
    assert.deepEqual(events, ["secrets.protection"]);
  } finally {
    next.dispose();
  }
});

test("a hidden tab releases the offer without remembering it or starting a connection", async () => {
  const { live, events, stored } = fixture({ secure: false });
  const l = live();
  try {
    assert.equal((await ask(l)).canSave, false);
    await ask(l, "first", "release");
    assert.equal((await ask(l, "visible")).show, true);
    assert.equal(stored.size, 0);
    assert.deepEqual(events, ["secrets.protection", "secrets.protection"]);
  } finally {
    l.dispose();
  }
});

test("remembered pairing skips first-run without accessing credentials even if storage is locked", async () => {
  const { live, events, stored } = fixture({ remembered: true, secure: false });
  const l = live();
  try {
    assert.equal((await ask(l)).show, false);
    assert.deepEqual(events, []);
    assert.deepEqual([...stored], [["grid.live.remember", true]]);
    await l.configure({ action: "disconnect" }, "fixture");
    assert.equal((await ask(l)).show, false);
    assert.equal(stored.has("grid.live.remember"), false);
    assert.equal(stored.get("grid.live.welcome.v1"), true);
  } finally {
    l.dispose();
  }
});

if (process.platform === "darwin")
  test("a pairing already in progress prevents the onboarding prompt", async () => {
    const l = createLive(
      {
        storage: {
          async get() {
            return null;
          },
        },
      },
      async (_, signal) => {
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      },
    );
    try {
      await l.configure({ action: "auto", remember: false }, "fixture");
      assert.equal((await ask(l)).show, false);
    } finally {
      l.dispose();
    }
  });
