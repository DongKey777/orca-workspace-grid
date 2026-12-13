import { errorCode, requestSlot, readWithRetry } from "./requests";
import type { ImageRef } from "./images";

function backoff(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

// A null result means a previous chunk is no longer current. Discard the entire
// partial image before re-reading. Never concatenate different snapshots.
async function load(ref: ImageRef, signal: AbortSignal): Promise<string | null> {
  const pieces: string[] = [];
  let offset = 0,
    digest: string | undefined,
    type: string | undefined,
    total = 0;
  do {
    signal.throwIfAborted();
    const part = await readWithRetry(
      async () => {
        await requestSlot();
        signal.throwIfAborted();
        try {
          return await orca.plugin.request(
            "grid.image",
            { key: ref.key, offset, ...(digest ? { digest } : {}) },
            { timeoutMs: 16000, signal },
          );
        } catch (error) {
          signal.throwIfAborted();
          if (offset && errorCode(error) === "conflict") return null;
          throw error;
        }
      },
      (ms) => backoff(ms, signal),
    );
    signal.throwIfAborted();
    if (!part) return null;
    if (
      part.key !== ref.key ||
      part.offset !== offset ||
      !Number.isSafeInteger(part.total) ||
      part.total < 1 ||
      part.total > Math.ceil((10 * 1024 * 1024) / 3) * 4 ||
      !part.content.length ||
      part.content.length > 512 * 1024 ||
      part.content.length + offset > part.total ||
      !/^[a-f0-9]{64}$/.test(part.digest)
    )
      throw Error("Inconsistent image");
    if (offset && (digest !== part.digest || type !== part.type || total !== part.total))
      return null;
    total = part.total;
    type = part.type;
    digest = part.digest;
    pieces.push(part.content);
    offset += part.content.length;
  } while (offset < total);
  return "data:" + type + ";base64," + pieces.join("");
}

// A tile leaving the viewport should not hold a place in the transfer queue.
let active = 0;
const waiting = new Set<() => void>();
export async function loadChatImage(ref: ImageRef, signal: AbortSignal) {
  signal.throwIfAborted();
  if (active < 3) active++;
  else
    await new Promise<void>((resolve, reject) => {
      const resume = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        waiting.delete(resume);
        reject(signal.reason);
      };
      waiting.add(resume);
      signal.addEventListener("abort", cancel, { once: true });
    });
  try {
    const image = (await load(ref, signal)) ?? (await load(ref, signal));
    if (!image) throw Error("image_interrupted");
    return image;
  } finally {
    const next = waiting.values().next().value;
    if (next) {
      waiting.delete(next);
      next();
    } else active--;
  }
}
