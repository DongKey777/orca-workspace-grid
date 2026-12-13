// Only the local host selected by the worker's own CLI inventory is eligible.
import { createHash, randomUUID } from "node:crypto";
import { constants, lstatSync, openSync, fstatSync, closeSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { failure } from "./grid.mjs";

const methods = new Set([
  "pairing.listDevices",
  "agentSession.history",
  "agentSession.item",
  "agentSession.find",
  "agentSession.createSupport",
  "agentSession.create",
  "agentSession.rename",
  "agentSession.conversationCommand",
  "agentSession.threadGoal",
  "agentSession.options",
  "agentSession.setOption",
  "session.tabs.list",
  "session.tabs.activate",
  "agentSession.cancel",
  "agentSession.send",
  "agentSession.respondToQuestion",
  "agentSession.skipAsyncQuestions",
  "agentSessionAttachment.uploadStart",
  "agentSessionAttachment.uploadAppend",
  "agentSessionAttachment.uploadCommit",
  "agentSessionAttachment.uploadAbort",
  "agentSessionAttachment.read",
  "agentSessionAttachment.readTextChunk",
  "files.readChatImage",
  "files.writeIfUnchanged",
  "agentSession.queuedMessageEditHold",
  "agentSession.queuedMessageUpdate",
  "agentSession.queuedMessageDelete",
  "agentSession.queuedMessageMove",
  "agentSession.queuedMessagesResume",
  "agentSession.queuedMessageSend",
  "agentSession.queuedMessagesSendAll",
]);

function connection(runtimeId) {
  const directory = process.env.ORCA_USER_DATA_PATH;
  const uid = process.getuid?.();
  if (
    process.platform !== "darwin" ||
    uid === undefined ||
    !directory ||
    !isAbsolute(directory) ||
    !runtimeId
  )
    throw failure("unavailable");
  const privateDir = (path) => {
    const dir = lstatSync(path);
    return dir.isDirectory() && dir.uid === uid && !(dir.mode & 0o077);
  };
  const fd = openSync(
    join(directory, "orca-runtime.json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  let metadata;
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || file.uid !== uid || file.mode & 0o077 || file.size > 65536)
      throw failure("unavailable");
    metadata = JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
  const endpoint = metadata.transports?.find((t) => t.kind === "unix")?.endpoint;
  if (
    metadata.runtimeId !== runtimeId ||
    typeof metadata.authToken !== "string" ||
    !metadata.authToken ||
    typeof endpoint !== "string" ||
    !isAbsolute(endpoint)
  )
    throw failure("unavailable");
  const socketDir = dirname(endpoint);
  const short = "/tmp/.orca-daemon-" + uid;
  const relocated = join(short, createHash("sha256").update(directory).digest("hex").slice(0, 12));
  if (socketDir !== directory && !(socketDir === relocated && privateDir(short)))
    throw failure("unavailable");
  const sock = lstatSync(endpoint);
  if (!privateDir(socketDir) || !sock.isSocket() || sock.uid !== uid || sock.mode & 0o077)
    throw failure("unavailable");
  const webSocket = metadata.transports?.find((t) => t.kind === "websocket")?.endpoint;
  return { endpoint, authToken: metadata.authToken, webSocket, pid: metadata.pid };
}
function localPort(url) {
  const m = /^ws:\/\/(?:127\.0\.0\.1|0\.0\.0\.0|localhost):([1-9][0-9]{0,4})\/?$/.exec(url);
  if (!m || Number(m[1]) > 65535) throw failure("not_permitted");
  return Number(m[1]);
}
export function localEndpoint(runtimeId) {
  return localPort(connection(runtimeId).webSocket);
}
export function localDesktop(runtimeId) {
  const { pid, webSocket } = connection(runtimeId);
  if (!Number.isSafeInteger(pid) || pid < 2) throw failure("not_permitted");
  // Existing remote users can already have a shared listener. Never widen it.
  return { pid, port: localPort(webSocket), shared: webSocket.startsWith("ws://0.0.0.0:") };
}

// One request per local connection. A broken response never replays a mutation.
export async function callNative(runtimeId, method, params, signal) {
  if (!methods.has(method)) throw failure("not_permitted");
  if (signal?.aborted) throw failure("cancelled");
  let target;
  try {
    target = connection(runtimeId);
  } catch {
    throw failure("unavailable");
  }
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const sizeLimit =
      (method === "agentSessionAttachment.read" || method === "files.readChatImage" ? 14 : 12) *
      1024 *
      1024;
    const socket = createConnection(target.endpoint);
    let buffer = "",
      bytes = 0;
    const timeout = setTimeout(
      () => stop("timeout"),
      ["agentSession.conversationCommand", "agentSession.threadGoal"].includes(method)
        ? 90000
        : 7000,
    );
    const cancel = () => stop("cancelled");
    const stop = (code, result) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      socket.destroy();
      if (code) reject(failure(code));
      else resolve(result);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    socket.once("connect", () => {
      socket.write(JSON.stringify({ id, authToken: target.authToken, method, params }) + "\n");
    });
    socket.once("error", () => stop("unavailable"));
    socket.once("end", () => stop("unavailable"));
    socket.setEncoding("utf8");
    socket.on("data", (str) => {
      bytes += Buffer.byteLength(str);
      if (bytes > sizeLimit) return stop("too_large");
      buffer += str;
      for (;;) {
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        const raw = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!raw.trim()) continue;
        let row;
        try {
          row = JSON.parse(raw);
        } catch {
          return stop("unavailable");
        }
        if (row?.id !== id || row._meta?.runtimeId !== runtimeId) return stop("conflict");
        if (row.ok !== true || !row.result) return stop("action_failed");
        return stop(null, row.result);
      }
    });
  });
}
