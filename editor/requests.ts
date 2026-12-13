// Orca admits 120 frame messages in a sliding 10 s window. Share at most
// 18 + floor(10000 / 134) = 92 between the readers and chunked transfers,
// leaving room for interactive actions, storage and the host heartbeat.
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export function createPacer(now = () => performance.now(), sleep = pause) {
  const interval = 134;
  const burst = 18;
  let next = -Infinity;
  let pending = Promise.resolve();
  const acquire = async () => {
    let time = now();
    // Check the time again after sleep. A suspended tab must not flush its
    // entire backlog when macOS wakes up.
    while (time < next) {
      await sleep(next - time);
      time = now();
    }
    next = Math.max(next, time - (burst - 1) * interval) + interval;
  };
  // Serialize admission only. A slow session never holds up other responses.
  return () => (pending = pending.then(acquire));
}
export const requestSlot = createPacer();

export function errorCode(error: unknown) {
  return (error as { code?: string })?.code;
}

// Read-only calls only. A lost reply to a send, save or tool action does not
// mean the operation failed, so those calls must never be replayed here.
export async function readWithRetry<T>(run: () => Promise<T>, wait = pause): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      const code = errorCode(error);
      const message = (error as { message?: string })?.message;
      if (message === "file_missing" || message === "image_unavailable") throw error;
      const limited = code === "rate_limited";
      if (
        attempt >= (limited ? 2 : 1) ||
        (!limited && code !== "unavailable" && code !== "action_failed" && code !== "timeout")
      )
        throw error;
      const retry = (error as { retryAfterMs?: number }).retryAfterMs;
      const hint =
        limited && typeof retry === "number" && Number.isFinite(retry)
          ? Math.max(0, Math.min(10000, retry)) + 30
          : 0;
      await wait(Math.max(hint, limited ? 450 * 2 ** attempt : 300));
    }
  }
}
