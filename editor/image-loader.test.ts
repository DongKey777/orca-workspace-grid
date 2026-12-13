import { assert, test } from "orca/testing";
import { loadChatImage } from "./image-loader";

type Request = { key: string; offset: number; digest?: string };

async function withBridge(
  respond: (part: Request, signal: AbortSignal) => unknown,
  run: () => Promise<void>,
) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "orca");
  const request = (method: string, part: Request, options: { signal: AbortSignal }) => {
    assert.equal(method, "grid.image");
    return respond(part, options.signal);
  };
  Object.defineProperty(globalThis, "orca", { configurable: true, value: { plugin: { request } } });
  try {
    await run();
  } finally {
    if (original) Object.defineProperty(globalThis, "orca", original);
    else Reflect.deleteProperty(globalThis, "orca");
  }
}

test("a changed digest discards previous chunks and cannot trigger an unbounded retry", async () => {
  const offsets: number[] = [];
  await withBridge(
    ({ key, offset }) => {
      offsets.push(offset);
      return {
        key,
        offset,
        type: "image/png",
        content: "AAAA",
        total: 8,
        digest: (offset ? "b" : "a").repeat(64),
      };
    },
    async () => {
      await assert.rejects(
        loadChatImage({ key: "tile" }, new AbortController().signal),
        /image_interrupted/,
      );
      assert.deepEqual(offsets, [0, 4, 0, 4]);
    },
  );
});

test("an aborted queued tile never requests a chunk and releases its place immediately", async () => {
  const calls: string[] = [];
  const controllers = Array.from({ length: 4 }, () => new AbortController());
  let unblock!: () => void;
  const gate = new Promise<void>((resolve) => (unblock = resolve));
  await withBridge(
    async ({ key, offset }, signal) => {
      calls.push(key);
      await gate;
      signal.throwIfAborted();
      return { key, offset, type: "image/png", total: 4, content: "AAAA", digest: "a".repeat(64) };
    },
    async () => {
      const loads = controllers.map(({ signal }, i) => loadChatImage({ key: String(i) }, signal));
      controllers[3].abort();
      try {
        await assert.rejects(loads[3], (error) => error === controllers[3].signal.reason);
      } finally {
        unblock();
      }
      await Promise.all(loads.slice(0, 3));
      assert.deepEqual(calls, ["0", "1", "2"]);
    },
  );
});
