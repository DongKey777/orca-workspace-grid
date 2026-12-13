import { assert, test } from "orca/testing";
import { createHash, randomUUID } from "node:crypto";
import { createUploads } from "./uploads.mjs";
import { fingerprint } from "./queue-model.mjs";

const id = "session_one",
  panel = "editor_1";
const owner = {
  sessionId: "019abb88-aabb-7aaa-8ddd-aaaaa1234ddd",
  runtimeId: "runtime1",
  agent: "codex",
  worktreeId: "wt_1",
};
const key = createHash("sha256")
  .update(JSON.stringify([owner.runtimeId, owner.sessionId, "epoch", 1]))
  .digest("hex");

function fixture() {
  const files = new Map();
  const sent = [];
  const settings = { target: owner, fence: 1, approved: true };
  const service = createUploads(
    async (rid, method, args) => {
      assert.equal(rid, owner.runtimeId);
      const entry = files.get(args.uploadId);
      if (method === "agentSessionAttachment.uploadStart") {
        const uploadId = "a0000000-b000-4000-8888-" + String(files.size + 1).padStart(12, "8");
        files.set(uploadId, {
          name: args.name,
          path: "/tmp/test profile/agent-session-attachments/" + uploadId + "/" + args.name,
          byteLength: args.byteLength,
          received: 0,
        });
        return { uploadId };
      }
      if (method === "agentSessionAttachment.uploadAppend") {
        assert.equal(args.offset, entry.received);
        entry.received += Buffer.from(args.contentBase64, "base64").length;
        return { receivedBytes: entry.received + (settings.extraByte ? 1 : 0) };
      }
      if (method === "agentSessionAttachment.uploadCommit") {
        assert.equal(entry.received, entry.byteLength);
        return { ...entry, path: settings.path ?? entry.path };
      }
      if (method === "agentSessionAttachment.uploadAbort") {
        entry.aborted = true;
        return { aborted: true };
      }
      if (method === "agentSession.options") {
        if (settings.optionsFailure) throw Error("options unavailable");
        return { steering: settings.steering };
      }
      if (method === "agentSession.history")
        return {
          ok: true,
          page: {
            sessionId: owner.sessionId,
            fence: settings.fence,
            epoch: "epoch",
            ...settings.page,
          },
        };
      if (method === "agentSession.send") {
        sent.push(args);
        if (settings.timeout) throw Error("timeout");
        return {
          ok: settings.approved,
          value: {
            clientMessageId: "test",
            ...(settings.submission
              ? { submission: { dispatchState: settings.submission } }
              : { queued: { state: "waiting" } }),
          },
        };
      }
      throw Error("Unexpected call");
    },
    async () => settings.target,
  );
  const upload = (input, caller = panel) => service.upload({ id, ...input }, undefined, caller);
  async function add(name = "보기.png", content = "c2FtcGxl") {
    const size = Buffer.from(content, "base64").length;
    const { token } = await upload({ action: "start", name, size });
    assert.deepEqual(await upload({ action: "append", token, offset: 0, content }), {
      received: size,
    });
    assert.deepEqual(await upload({ action: "commit", token }), { token });
    return token;
  }
  const send = (attachments, extra = {}) =>
    service.send(
      { id, key, nonce: randomUUID(), text: "안녕 ", attachments, ...extra },
      undefined,
      panel,
    );
  return { service, files, sent, settings, upload, add, send };
}

test("mixed uploads reproduce Orca's fenced, ordered attachment operation without exposing paths to the panel", async () => {
  const { sent, files, add, send } = fixture();
  const tokens = [await add(), await add("예제 이미지.txt")];
  const reply = await send(tokens);
  assert.deepEqual(reply, { id, accepted: true, delivery: "admitted_queued" });
  const [image, file] = files.values();
  const [{ body, delivery, envelope }] = sent;
  assert.deepEqual(body.blocks, [
    { type: "text", text: '안녕\n[Image #1] @"' + file.path + '"' },
    { type: "image-ref", path: image.path },
  ]);
  assert.equal(delivery, "queue-if-active");
  assert.equal(envelope.sessionId, owner.sessionId);
  assert.equal(envelope.expectedRuntimeFence, 1);
  assert.match(envelope.clientOperationId, /^\d{13}-[0-9a-f]{32}$/);
  // Independently computed by Orca v1.4.308's structuredAgentSessionMessageSendMutation.
  assert.equal(
    envelope.payloadFingerprint,
    "348c916e4065df02f3ca5f355faad98783967e507fbcbbdf9d772f9936b69773",
  );
  assert.doesNotMatch(JSON.stringify([tokens, reply]), /agent-session-attachments/);
});

test("tickets reject a different tab, chat, worktree or runtime and cannot be forged with paths", async () => {
  const { service, files, add, upload } = fixture();
  const token = await add();
  const list = () => service.resolve(id, owner, panel, [token]);
  const [file] = list();
  assert.equal(file.image, true);
  assert.equal(file.path, [...files.values()][0].path);
  assert.throws(() => service.resolve(id, owner, "other", [token]), /not_permitted/);
  assert.throws(() => service.resolve("other_chat", owner, panel, [token]), /not_permitted/);
  for (const k of ["runtimeId", "sessionId", "worktreeId"])
    assert.throws(
      () => service.resolve(id, { ...owner, [k]: "changed" }, panel, [token]),
      /not_permitted/,
    );
  assert.throws(() => service.resolve(id, owner, panel, [file.path]), /not_permitted/);
  assert.throws(() => service.resolve(id, owner, panel, [token, token]), /invalid_params/);
  await assert.rejects(upload({ action: "abort", token }, "other"), /not_permitted/);
  await upload({ action: "abort", token });
  assert.throws(list, /not_permitted/);
  assert.equal([...files.values()][0].aborted, undefined);
});
test("invalid sizes, paths and parent navigation fail before staging any files", async () => {
  const { upload, files } = fixture();
  for (const input of [
    { name: "../x" },
    { name: "a\\b" },
    { name: ".." },
    { name: "한".repeat(67) },
    { size: -1 },
    { size: 50 * 1024 * 1024 + 1 },
    { path: "/tmp/x" },
    { action: ["start"] },
    { id: "term_1234567" },
  ])
    await assert.rejects(upload({ action: "start", name: "x", size: 1, ...input }));
  assert.equal(files.size, 0);
});
test("offset errors, corrupt bytes, inconsistent acknowledgements or a retargeted commit abort the host upload", async () => {
  for (const variant of [
    "offset",
    "content",
    "excess",
    "incomplete",
    "ack",
    "retarget",
    "redirect",
  ]) {
    const { upload, files, settings } = fixture();
    const { token } = await upload({ action: "start", name: "x", size: 1 });
    if (variant === "ack") settings.extraByte = true;
    const append = (extra) =>
      upload({ action: "append", offset: 0, content: "eA==", token, ...extra });
    if (["incomplete", "retarget", "redirect"].includes(variant)) {
      if (variant !== "incomplete") await append();
      if (variant === "retarget") settings.target = { ...owner, sessionId: "other_session" };
      if (variant === "redirect") settings.path = "/other/file.txt";
      await assert.rejects(upload({ action: "commit", token }));
    } else {
      const args = {
        offset: { offset: 1 },
        content: { content: "x?" },
        excess: { content: "eHg=" },
      };
      await assert.rejects(append(args[variant]));
    }
    assert.equal([...files.values()][0].aborted, true, variant);
  }
});
test("double clicks and uncertain writes never duplicate a queued or submitted attachment", async () => {
  for (const mode of ["queued", "pending", "accepted", "timeout", "unknown", "rejected"]) {
    const { settings, send, sent, add } = fixture();
    if (mode === "timeout") settings.timeout = true;
    else if (mode !== "queued") settings.submission = mode;
    const files = [await add()];
    const nonce = randomUUID();
    const original = send(files, { nonce, text: "" });
    const replay = send(files, { nonce, text: "" });
    await assert.rejects(send(files, { nonce, text: "different" }), /conflict/);
    const results = await Promise.allSettled([original, replay]);
    assert.equal(sent.length, 1);
    assert.equal(
      results[0].status,
      ["timeout", "unknown", "rejected"].includes(mode) ? "rejected" : "fulfilled",
    );
    assert.deepEqual(results[0], results[1]);
    await assert.rejects(send(files), /not_permitted/);
    assert.equal(sent.length, 1);
  }
});
test("a stale queue key and excess images cannot dispatch; empty files remain file mentions", async () => {
  const { settings, sent, send, add } = fixture();
  const token = await add("empty.txt", "");
  settings.fence = 2;
  await assert.rejects(send([token]), /conflict/);
  settings.fence = 1;
  const images = [];
  for (let i = 0; i < 21; i++) images.push(await add());
  await assert.rejects(send(images), /too_large/);
  assert.equal(sent.length, 0);
  await send([token], { text: "" });
  assert.equal(sent[0].body.blocks.length, 1);
  assert.match(sent[0].body.blocks[0].text, /@".*empty\.txt"$/);
});

test("a text-only reply uses the same checked session and rejects a stale fence before dispatch", async () => {
  const { settings, sent, send } = fixture();
  const text = "> Replying to my earlier message:\n> 질문\n\n답장";
  await assert.rejects(send([], { text: "  " }), /invalid_params/);
  await send([], { text });
  assert.deepEqual(sent[0].body.blocks, [{ type: "text", text }]);
  settings.fence = 2;
  await assert.rejects(send([], { text }), /conflict/);
  assert.equal(sent.length, 1);
});

test("an explicit alternate send joins the active turn, including its files and exact payload fingerprint", async () => {
  const { settings, sent, send, add } = fixture();
  settings.page = { working: true, actionablePromptIds: [], queuedMessages: [] };
  settings.submission = "accepted";
  const token = await add("note.txt");
  const nonce = randomUUID();
  const response = await send([token], { nonce, steer: true });
  assert.equal(response.delivery, "admitted_submitted");
  assert.equal(sent.length, 1);
  const { envelope, ...fields } = sent[0];
  assert.deepEqual(Object.keys(fields), ["body"]);
  assert.match(fields.body.blocks[0].text, /note\.txt"/);
  assert.equal(
    envelope.payloadFingerprint,
    fingerprint("agentSession.send", owner.sessionId, { body: fields.body }),
  );
  await assert.rejects(send([token], { nonce }), { code: "conflict" });
  await assert.rejects(send([], { steer: "true" }), { code: "invalid_params" });
  assert.equal(sent.length, 1);
});

test("default sends still queue; alternate respects idle turns, prompt holds and pending commands", async () => {
  const { settings, sent, send } = fixture();
  const page = { working: true, actionablePromptIds: [], queuedMessages: null };
  const command = { state: "waiting", body: { command: { name: "compact" } } };
  settings.page = page;
  await send([]);
  assert.equal(sent[0].delivery, "queue-if-active");
  for (const override of [
    { working: false },
    { actionablePromptIds: ["waiting"] },
    { queuedMessages: [command] },
    { queuedMessages: undefined },
    { actionablePromptIds: undefined },
  ]) {
    settings.page = { ...page, ...override };
    await send([], { steer: true });
    assert.equal(sent.at(-1).delivery, "queue-if-active");
  }
  for (const override of [
    { queuedMessages: [{ ...command, paused: true }] },
    { queuedMessages: [{ ...command, state: "returned" }] },
    { queuedMessages: [{ state: "waiting", body: { kind: "message" } }] },
  ]) {
    settings.page = { ...page, ...override };
    await send([], { steer: true });
    assert.equal("delivery" in sent.at(-1), false);
  }
});

test("non-Codex providers must advertise live injection for direct follow-ups", async () => {
  const { settings, sent, send } = fixture();
  settings.target = { ...owner, agent: "claude" };
  settings.page = { working: true, actionablePromptIds: [], queuedMessages: [] };
  for (const steering of [undefined, "queue", "inject"]) {
    settings.steering = steering;
    await send([], { steer: true });
    assert.equal(sent.at(-1).delivery, steering === "inject" ? undefined : "queue-if-active");
  }
  settings.optionsFailure = true;
  await send([], { steer: true });
  assert.equal(sent.at(-1).delivery, "queue-if-active");
});
