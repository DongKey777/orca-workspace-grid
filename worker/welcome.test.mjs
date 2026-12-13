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

// Inject only the retry clock. No app credentials, real sockets or wall-clock sleeps.
function reconnectClock() {
  let now = 0;
  const pending = new Map();
  return {
    clock: () => now,
    setTimer(callback, delay) {
      const timer = { callback, delay, at: now + delay };
      pending.set(timer, timer);
      return timer;
    },
    clearTimer(timer) {
      pending.delete(timer);
    },
    get timers() {
      return [...pending.values()];
    },
    advance(ms) {
      now += ms;
      for (const timer of this.timers)
        if (timer.at <= now && pending.delete(timer)) timer.callback();
    },
  };
}
const slot = "test-slot";
const target = { runtimeId: "fixture", sessionId: "test-chat", worktreeId: "tree" };
const watch = (live) => live.watch(slot, target, "panel");
const show = (live, shown = true) => live.show({ ids: shown ? [slot] : [] }, "panel");
const frame = (text) => ({
  type: "snapshot",
  sessionId: target.sessionId,
  page: { sessionId: target.sessionId, epoch: "epoch-a", items: [], activity: text },
  fence: 1,
  activity: { text },
});

test("transient restores back off through 30s and reattach after more than three failures", async () => {
  const { live, stored, events } = fixture({ remembered: true, secret: synthetic });
  const time = reconnectClock();
  const delays = [750, 1500, 3000, 6000, 12000, 24000, 30000, 30000];
  let attempts = 0;
  const l = live({
    ...time,
    connect: async () => {
      if (++attempts <= delays.length) throw Error(synthetic);
      return { ...connection(), subscribe: () => () => {} };
    },
  });
  try {
    show(l);
    watch(l);
    for (const [i, delay] of delays.entries()) {
      const statusBefore = await status(l);
      assert.equal(statusBefore.issue, "reconnecting");
      assert.doesNotMatch(JSON.stringify(statusBefore), /test-only-private-value/);
      assert.deepEqual(
        time.timers.map((t) => t.delay),
        [delay],
      );
      show(l);
      time.advance(delay - 1);
      show(l);
      watch(l);
      assert.equal(attempts, i + 1);
      time.advance(1);
      assert.equal(attempts, i + 2);
    }
    assert.equal((await status(l)).connected, true);
    assert.equal(time.timers.length, 0);
    assert.equal(stored.get("grid.live.remember"), true);
    assert.equal(events.filter((e) => e === "read").length, 1);
    assert.equal(events.includes("forget"), false);
  } finally {
    l.dispose();
  }
});

test("offline host and hidden panels suspend timers; wake retries once with no fresh pairing", async () => {
  const { live, events } = fixture({ remembered: true, secret: synthetic });
  const time = reconnectClock();
  let attempts = 0;
  const l = live({
    ...time,
    connect: async () => {
      attempts++;
      throw Error("unavailable");
    },
  });
  try {
    show(l);
    watch(l);
    await status(l);
    const stale = time.timers[0];
    l.offline();
    assert.equal(time.timers.length, 0);
    stale.callback();
    assert.equal(attempts, 1);
    const targets = new Map([[slot, target]]);
    l.reconcile(target.runtimeId, targets);
    l.reconcile(target.runtimeId, targets);
    await status(l);
    assert.equal(attempts, 2);
    assert.equal(time.timers[0].delay, 750);
    show(l, false);
    time.advance(20000);
    watch(l);
    assert.equal(attempts, 2);
    show(l);
    await status(l);
    assert.equal(attempts, 3);
    assert.equal(events.includes("pair"), false);
    const cancelled = time.timers[0];
    await disconnect(l);
    cancelled.callback();
    watch(l);
    assert.equal(attempts, 3);
    assert.equal(time.timers.length, 0);
  } finally {
    l.dispose();
  }
});

test("a late reconnect and post-disposal callbacks cannot revive a closed client", async () => {
  const { live } = fixture({ remembered: true, secret: synthetic });
  const time = reconnectClock();
  let attempts = 0,
    resolve,
    closed = false;
  const l = live({
    ...time,
    connect: async () => {
      if (++attempts === 1) throw Error("unavailable");
      return new Promise((r) => (resolve = r));
    },
  });
  show(l);
  watch(l);
  await status(l);
  const stale = time.timers[0];
  time.advance(750);
  assert.equal(attempts, 2);
  l.dispose();
  resolve({
    ...connection(),
    close() {
      closed = true;
    },
  });
  await new Promise((r) => setImmediate(r));
  stale.callback();
  l.reconcile(target.runtimeId, new Map([[slot, target]]));
  assert.equal(watch(l), undefined);
  assert.equal(closed, true);
  assert.equal(attempts, 2);
  assert.equal(time.timers.length, 0);
});

test("short reconnects increase delay, stable delivery resets it, and unauthorized drops never retry", async () => {
  const { live } = fixture({ remembered: true, secret: synthetic });
  const time = reconnectClock();
  const drops = [];
  const l = live({
    ...time,
    connect: async (_, __, drop) => {
      drops.push(drop);
      return {
        ...connection(),
        subscribe(sessionId, receive) {
          receive(frame("fresh"));
          return () => {};
        },
      };
    },
  });
  try {
    show(l);
    await status(l);
    assert.equal(watch(l)?.activity.text, "fresh");
    drops[0]();
    assert.equal(time.timers[0].delay, 750);
    time.advance(750);
    await status(l);
    watch(l);
    drops[0]("not_permitted");
    assert.equal(time.timers.length, 0);
    drops[1]();
    assert.equal(time.timers[0].delay, 1500);
    time.advance(1500);
    await status(l);
    watch(l);
    time.advance(10000);
    drops[2]();
    assert.equal(time.timers[0].delay, 750);
    time.advance(750);
    await status(l);
    watch(l);
    drops[3]("not_permitted");
    l.offline();
    l.reconcile(target.runtimeId, new Map([[slot, target]]));
    show(l, false);
    show(l);
    time.advance(10000);
    watch(l);
    failed(await status(l));
    assert.equal(time.timers.length, 0);
    assert.equal(drops.length, 4);
  } finally {
    l.dispose();
  }
});

test("invalid frames retry just that subscription and reject late events from its old stream", async () => {
  const { live } = fixture({ remembered: true, secret: synthetic });
  const time = reconnectClock();
  const frames = [];
  const l = live({
    ...time,
    connect: async () => ({
      ...connection(),
      subscribe(_, receive) {
        frames.push(receive);
        return () => {};
      },
    }),
  });
  try {
    show(l);
    await status(l);
    watch(l);
    frames[0](frame("before"));
    assert.equal(watch(l)?.activity.text, "before");
    frames[0]({ type: "end" });
    frames[0](frame("stale"));
    assert.equal(watch(l), null);
    assert.equal(time.timers[0].delay, 750);
    time.advance(750);
    assert.equal(frames.length, 2);
    frames[0](frame("late"));
    assert.equal(watch(l), null);
    frames[1](frame("after"));
    assert.equal(watch(l)?.activity.text, "after");
    frames[1]({ type: "end" });
    assert.equal(time.timers[0].delay, 1500);
    l.offline();
    l.reconcile(target.runtimeId, new Map([[slot, target]]));
    assert.equal(frames.length, 3);
    frames[2]({ type: "end" });
    show(l, false);
    time.advance(5000);
    assert.equal(frames.length, 3);
    assert.equal(time.timers.length, 0);
  } finally {
    l.dispose();
  }
});

test("a runtime change cancels the old retry and a moved session cannot reuse another worktree's stream", async () => {
  const { live } = fixture({ remembered: true, secret: synthetic });
  const time = reconnectClock();
  const starts = [],
    frames = [];
  const l = live({
    ...time,
    connect: async (_, id) => {
      starts.push(id);
      return {
        ...connection(),
        subscribe(_, receive) {
          frames.push(receive);
          return () => {};
        },
      };
    },
  });
  try {
    show(l);
    await status(l);
    watch(l);
    frames[0](frame("first"));
    const next = { ...target, worktreeId: "tree-2" };
    l.reconcile(target.runtimeId, new Map([[slot, next]]));
    assert.equal(watch(l), undefined);
    l.watch(slot, next, "panel");
    frames[1]({ type: "end" });
    const stale = time.timers[0];
    const current = { ...next, runtimeId: "new-host" };
    l.reconcile(current.runtimeId, new Map([[slot, current]]));
    await l.configure({ action: "status" }, current.runtimeId);
    stale.callback();
    assert.equal(time.timers.length, 0);
    assert.equal(frames.length, 2);
    assert.deepEqual(starts, ["fixture", "new-host"]);
    l.watch(slot, current, "panel");
    frames[0](frame("stale"));
    assert.equal(l.watch(slot, current, "panel"), null);
    frames[2](frame("new"));
    assert.equal(l.watch(slot, current, "panel").activity.text, "new");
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

test("hiding a chat during an in-flight retry closes its late transport and discards callbacks", async () => {
  const { live } = fixture({ remembered: true, secret: synthetic });
  const time = reconnectClock();
  let tries = 0,
    oldDrop,
    finish,
    closed = false;
  const l = live({
    ...time,
    connect: async (_, __, drop) => {
      if (++tries === 1) throw Error("waiting");
      if (tries === 2) {
        oldDrop = drop;
        return new Promise((r) => (finish = r));
      }
      return {
        ...connection(),
        subscribe(_, receive) {
          receive(frame("new"));
          return () => {};
        },
      };
    },
  });
  try {
    show(l);
    watch(l);
    await status(l);
    time.advance(750);
    show(l, false);
    show(l);
    watch(l);
    await status(l);
    assert.equal(tries, 3);
    finish({
      ...connection(),
      close() {
        closed = true;
      },
    });
    await new Promise((r) => setImmediate(r));
    oldDrop("not_permitted");
    assert.equal(closed, true);
    assert.equal(watch(l)?.activity.text, "new");
    assert.equal(time.timers.length, 0);
  } finally {
    l.dispose();
  }
});

test("only the confirmed visible panel receives coalesced assistant text, never a broadcast", async () => {
  const { live, orca } = fixture({ remembered: true, secret: synthetic });
  const writes = [];
  orca.panels = { post: (...args) => writes.push(args) };
  let receive;
  const l = live({
    connect: async () => ({
      ...connection(),
      subscribe(_, push) {
        receive = push;
        return () => {};
      },
    }),
  });
  const item = (text) => ({
    itemId: "reply",
    revision: 1,
    sequence: 1,
    body: { kind: "message", role: "assistant", blocks: [{ type: "text", text }] },
  });
  const update = (text, extra = {}) =>
    receive({
      sessionId: target.sessionId,
      type: "batch",
      working: true,
      fence: 1,
      batch: {
        cursor: { epoch: "epoch-a", sequence: 1 },
        items: [item(text)],
        submissions: [],
        removedItemIds: [],
      },
      ...extra,
    });
  const flush = async () => {
    for (let i = 0; i < 60 && !writes.length; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(writes.length, 1);
    return writes.shift();
  };
  const idsOnly = async () => assert.deepEqual(await flush(), ["grid.changed", { ids: [slot] }]);
  try {
    show(l);
    await status(l);
    watch(l);
    const base = frame("typing");
    base.page.items = [item("한글 ")];
    base.working = true;
    receive(base);
    await idsOnly();
    update("한글 수");
    await idsOnly();
    const page = watch(l);
    l.confirm(slot, "panel", page);
    update("한글 수원 ");
    update("한글 수원 확인");
    const [name, payload, options] = await flush();
    assert.equal(name, "grid.changed");
    assert.deepEqual(options, { panel: "panel" });
    assert.deepEqual(payload, {
      ids: [slot],
      appends: [
        {
          id: slot,
          role: "assistant",
          itemId: "reply",
          from: page.liveRevision,
          to: watch(l).liveRevision,
          offset: 4,
          text: "원 확인",
        },
      ],
    });
    update("한글 수원 확인 완료", { fence: 2 });
    await idsOnly();
    l.confirm(slot, "panel", watch(l));
    l.show({ ids: [slot] }, "other");
    update("한글 수원 확인 완료.", { fence: 2 });
    await idsOnly();
    l.show({ ids: [] }, "other");
    l.confirm(slot, "panel", watch(l));
    update("한글 수원 확인 완료..", { fence: 2 });
    show(l, false);
    await idsOnly();
  } finally {
    l.dispose();
  }
});
