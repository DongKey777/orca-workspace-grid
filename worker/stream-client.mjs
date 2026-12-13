import { randomUUID } from "node:crypto";
import {
  STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES as capabilities,
  encodePairingOffer,
  exchangeRemotePairingTicket,
  pairedRuntimeConnectionFromOffer,
  parsePairingCode,
  sendRemoteRuntimeRequestOnOwnSocket,
  subscribeRemoteRuntimeTransport,
} from "./stream-runtime.mjs";

const STORED = "grid-local-v1:";
const timeout = 8000;
const fail = (code) => Object.assign(new Error(code), { code });

function parseLocal(input, port) {
  if (
    typeof input !== "string" ||
    input.length > 32768 ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw fail("invalid_params");
  const saved = input.startsWith(STORED);
  const offer = parsePairingCode(saved ? input.slice(STORED.length) : input);
  if (
    !offer ||
    offer.scope !== "runtime" ||
    offer.relay ||
    !/^[A-Za-z0-9+/]{43}=$/.test(offer.publicKeyB64)
  )
    throw fail("invalid_params");
  const match = /^ws:\/\/(?:127\.0\.0\.1|localhost):([1-9][0-9]{0,4})\/?$/.exec(offer.endpoint);
  if (!match || (!saved && Number(match[1]) !== port)) throw fail("not_permitted");
  // Only the socket announced by this local profile can be dialed. Orca may pick a
  // fallback port on restart; a saved key still pins the host across that change.
  const endpoint = "ws://127.0.0.1:" + port;
  return { saved, offer: { ...offer, endpoint } };
}

export function matchesNewOffer(link, port, deviceId) {
  if (typeof link !== "string" || !link.startsWith("orca://pair?code=") || !deviceId) return false;
  try {
    return parseLocal(link, port).offer.pairedDeviceId === deviceId;
  } catch {
    return false;
  }
}

function checkStatus(reply, runtimeId) {
  if (!reply?.ok)
    throw fail(reply?.error?.code === "unauthorized" ? "not_permitted" : "unavailable");
  const status = reply.result;
  if (reply._meta?.runtimeId !== runtimeId || status?.runtimeId !== runtimeId)
    throw fail("conflict");
  if (
    status.deviceScope === "mobile" ||
    status.agentSessionsHidden ||
    !Array.isArray(status.capabilities) ||
    !status.capabilities.includes("agent-session.structured.v1") ||
    !status.capabilities.includes("agent-session.live-text-viewer.v1")
  )
    throw fail("not_permitted");
  return status;
}

async function verify(offer, runtimeId) {
  try {
    const reply = await sendRemoteRuntimeRequestOnOwnSocket(
      pairedRuntimeConnectionFromOffer(offer),
      "status.get",
      undefined,
      timeout,
      undefined,
      undefined,
      undefined,
      capabilities,
    );
    return checkStatus(reply, runtimeId);
  } catch (err) {
    if (err?.code === "conflict") throw fail("conflict");
    if (err?.code === "unauthorized" || err?.code === "not_permitted") throw fail("not_permitted");
    throw fail("unavailable");
  }
}

// Only the worker calls this with the profile's own runtime id and WebSocket port.
// Store the returned credential with secrets:own. Never forward it to the editor.
export async function connectLocal(input, { runtimeId, port, onDrop }) {
  if (typeof runtimeId !== "string" || !runtimeId) throw fail("unavailable");
  port = Number(port);
  const { saved, offer } = parseLocal(input, port);
  const status = await verify(offer, runtimeId);
  const original = encodePairingOffer(offer);
  const code = saved
    ? original
    : await exchangeRemotePairingTicket({
        pairingCode: original,
        offer,
        hostCapabilities: status.capabilities,
        send: sendRemoteRuntimeRequestOnOwnSocket,
        timeoutMs: timeout,
      });
  const current = code === original ? offer : parseLocal(code, port).offer;
  if (code !== original) await verify(current, runtimeId);
  const connection = pairedRuntimeConnectionFromOffer(current);
  const open = new Set();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const cancel of open) cancel();
  }
  function drop(code = "unavailable") {
    if (closed) return;
    close();
    onDrop?.(code);
  }
  function subscribe(sessionId, onEvent) {
    if (closed) throw fail("unavailable");
    if (
      typeof sessionId !== "string" ||
      !/^[a-zA-Z0-9_-]{8,128}$/.test(sessionId) ||
      typeof onEvent !== "function" ||
      open.size >= 64
    )
      throw fail("invalid_params");
    const controller = new AbortController();
    let stream;
    const watchdog = setTimeout(() => drop(), timeout * 2);
    function cancel() {
      if (!open.delete(cancel)) return;
      clearTimeout(watchdog);
      const handle = stream;
      if (!handle) {
        controller.abort();
        return;
      }
      // Every subscription owns a dedicated socket. Unsubscribe on that same
      // socket and close even if the host has already forgotten the subscription.
      if (!handle.sendRequest) return handle.close();
      void handle
        .sendRequest(
          "agentSession.unsubscribe",
          { sessionId, subscriptionId: handle.requestId },
          1000,
        )
        .then(handle.close, handle.close);
    }
    open.add(cancel);
    const stopped = () => !open.has(cancel) || closed;
    const error = (e) => {
      if (!stopped()) drop(e?.code === "unauthorized" ? "not_permitted" : "unavailable");
    };
    const params = {
      sessionId,
      capabilities: {
        textAppend: 1,
        ...(status.capabilities.includes("agent-session.prompt-suggestions.v1")
          ? { promptSuggestions: 1 }
          : {}),
        liveTextViewer: { id: randomUUID(), shown: true, seq: 1 },
      },
    };
    void subscribeRemoteRuntimeTransport(
      connection,
      "agentSession.subscribe",
      params,
      timeout,
      {
        onResponse(reply) {
          if (stopped()) return;
          if (!reply.ok) {
            if (reply.error?.code === "unauthorized") return error(reply.error);
            cancel();
            onEvent({ type: "end" });
            return;
          }
          if (reply._meta?.runtimeId !== runtimeId) return drop("conflict");
          const event = reply.result;
          if (event?.type === "end") {
            cancel();
            onEvent(event);
            return;
          }
          if (
            !event ||
            event.sessionId !== sessionId ||
            (event.page && event.page.sessionId !== sessionId)
          )
            return drop("conflict");
          if (!["snapshot", "reset", "batch"].includes(event.type)) return drop();
          clearTimeout(watchdog);
          onEvent(event);
        },
        onError: error,
        onClose: () => error(),
      },
      { signal: controller.signal, clientCapabilities: capabilities, perMessageDeflate: false },
    ).then((handle) => {
      if (stopped()) handle.close();
      else stream = handle;
    }, error);
    return cancel;
  }
  return { subscribe, close, credential: STORED + code };
}
