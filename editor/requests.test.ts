import { assert, test } from "orca/testing";
import { createPacer, readWithRetry } from "./requests";
import { describeError } from "./protocol";

test("six busy chats leave room for file and send actions in every 10-second window", async () => {
  let now = 0;
  const take = createPacer(
    () => now,
    async (ms) => {
      now += ms;
    },
  );
  const calls: number[] = [];
  for (let i = 0; i < 720; i++) {
    if (i === 200) now += 60000;
    await take();
    calls.push(now);
  }
  assert.equal(calls.filter((at) => at === 0).length, 18);
  for (const time of calls)
    assert.ok(calls.filter((t) => t > time - 10000 && t <= time).length <= 92);
});

test("suspended readers resume in order without dispatching their full backlog", async () => {
  let now = 20;
  const order: number[] = [];
  const take = createPacer(
    () => now,
    async (ms) => {
      now += ms;
    },
  );
  await Promise.all(
    Array.from({ length: 64 }, async (_, i) => {
      await take();
      order.push(i);
    }),
  );
  assert.deepEqual(
    order,
    Array.from({ length: 64 }, (_, i) => i),
  );
  assert.ok(now > 6000);
});
test("a transient read respects Orca's retry time and returns the newest data", async () => {
  const delays: number[] = [];
  let calls = 0;
  const result = await readWithRetry(
    async () => {
      if (++calls === 1) throw { code: "rate_limited", retryAfterMs: 1980 };
      if (calls === 2) throw { code: "rate_limited" };
      return "newest";
    },
    async (ms) => {
      delays.push(ms);
    },
  );
  assert.equal(result, "newest");
  assert.deepEqual(delays, [2010, 900]);
});
test("bounded recovery and permanent errors never retry indefinitely", async () => {
  for (const [code, limit] of [
    ["rate_limited", 3],
    ["unavailable", 2],
    ["timeout", 2],
    ["action_failed", 2],
    ["conflict", 1],
    ["not_permitted", 1],
    ["cancelled", 1],
  ] as const) {
    let calls = 0;
    await assert.rejects(
      readWithRetry(
        async () => {
          calls++;
          throw { code };
        },
        async () => {},
      ),
      (e) => (e as { code?: string })?.code === code,
    );
    assert.equal(calls, limit);
  }
  let missing = 0;
  await assert.rejects(
    readWithRetry(
      async () => {
        missing++;
        throw { code: "action_failed", message: "file_missing" };
      },
      async () => {},
    ),
  );
  assert.equal(missing, 1);
});
test("unrelated failures do not report a CLI outage", () => {
  for (const e of [
    new Error(),
    { code: "action_failed" },
    { code: "capability_denied" },
    { code: "cancelled" },
    { code: "rate_limited" },
  ])
    assert.ok(!/CLI|연결할 수/.test(describeError(e)));
});
