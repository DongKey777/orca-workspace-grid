import { requestSlot, readWithRetry } from "./requests";
import type { ImageRef } from "./images";

// Each bridge response is capped at 1 MiB. Never combine segments from different reads.
async function load(ref: ImageRef, signal: AbortSignal): Promise<string> {
  const pieces: string[] = [];
  let offset = 0,
    digest: string | undefined,
    type: string | undefined,
    total = 0;
  do {
    signal.throwIfAborted();
    const part: {
      key: string;
      offset: number;
      digest: string;
      type: string;
      total: number;
      content: string;
    } = await readWithRetry(async () => {
      await requestSlot();
      signal.throwIfAborted();
      return orca.plugin.request(
        "grid.image",
        { key: ref.key, offset, ...(digest ? { digest } : {}) },
        { timeoutMs: 16000 },
      );
    });
    signal.throwIfAborted();
    if (
      part.key !== ref.key ||
      part.offset !== offset ||
      !Number.isSafeInteger(part.total) ||
      part.total < 1 ||
      part.total > Math.ceil((10 * 1024 * 1024) / 3) * 4 ||
      !part.content.length ||
      part.content.length > 512 * 1024 ||
      part.content.length + offset > part.total ||
      !/^[a-f0-9]{64}$/.test(part.digest) ||
      (offset && (digest !== part.digest || type !== part.type || total !== part.total))
    )
      throw Error("Inconsistent image");
    total = part.total;
    type = part.type;
    digest = part.digest;
    pieces.push(part.content);
    offset += part.content.length;
  } while (offset < total);
  return "data:" + type + ";base64," + pieces.join("");
}

// Bound decodes and transfers independently of chat polling.
let active = 0;
const waiting: Array<() => void> = [];
export async function loadChatImage(ref: ImageRef, signal: AbortSignal) {
  if (active >= 3) await new Promise<void>((resolve) => waiting.push(resolve));
  else active++;
  try {
    return await load(ref, signal);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}
