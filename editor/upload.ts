import { requestSlot } from "./requests";
import type { Attachment } from "./attachments";

const chunkSize = 36 * 1024;
export function base64(chunk: ArrayBuffer) {
  const bytes = new Uint8Array(chunk);
  let data = "";
  for (let i = 0; i < bytes.length; i += 4096)
    data += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(data);
}

// Only a direct send or Save action calls this. Keep draft files in memory until then.
export async function withUploads<T>(
  id: string,
  files: Attachment[],
  submit: (parts: (number | string)[]) => Promise<T>,
  check: () => Promise<void>,
) {
  const tickets: string[] = [];
  const parts: (number | string)[] = [];
  try {
    for (const item of files) {
      if (item.kind === "stored") {
        parts.push("file:" + item.index);
        continue;
      }
      if (item.kind === "existing") {
        parts.push(item.index);
        continue;
      }
      const { file } = item;
      await check();
      const { token } = await orca.plugin.request("grid.upload", {
        id,
        action: "start",
        size: file.size,
        name: file.name,
      });
      if (!token) throw Error("upload unavailable");
      tickets.push(token);
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        await check();
        const chunk = await file.slice(offset, offset + chunkSize).arrayBuffer();
        await requestSlot();
        await check();
        const reply = await orca.plugin.request("grid.upload", {
          id,
          action: "append",
          token,
          offset,
          content: base64(chunk),
        });
        if (reply.received !== offset + chunk.byteLength) throw Error("upload incomplete");
      }
      await check();
      const done = await orca.plugin.request("grid.upload", { id, action: "commit", token });
      if (done.token !== token) throw Error("wrong upload");
      parts.push(token);
    }
    await check();
    return await submit(parts);
  } finally {
    for (const token of tickets)
      void orca.plugin.request("grid.upload", { id, action: "abort", token }).catch(() => {});
  }
}
