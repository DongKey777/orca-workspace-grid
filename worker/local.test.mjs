import assert from "node:assert/strict";
import { test } from "node:test";
import { callNative } from "./local.mjs";

test("the local history reader rejects changes before looking up a runtime", async () => {
  const signal = AbortSignal.abort();
  for (const method of [
    "agentSession.send",
    "agentSession.cancel",
    "agentSession.create",
    "agentSession.rename",
    "agentSession.queuedMessageUpdate",
    "agentSessionAttachment.uploadStart",
    "files.writeIfUnchanged",
    "session.tabs.activate",
    "pairing.listDevices",
    "agentSession.history.extra",
    "constructor",
    null,
  ]) {
    await assert.rejects(callNative("fixture", method, {}, signal), { code: "not_permitted" });
  }
});

test("only structured history, search, attachment and image reads reach cancellation", async () => {
  const signal = AbortSignal.abort();
  for (const method of [
    "agentSession.history",
    "agentSession.item",
    "agentSession.find",
    "agentSessionAttachment.read",
    "agentSessionAttachment.readTextChunk",
    "files.readChatImage",
  ]) {
    await assert.rejects(callNative("fixture", method, {}, signal), { code: "cancelled" });
  }
});
