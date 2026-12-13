import { assert, test } from "orca/testing";
import { createHash } from "node:crypto";
import { createPreviews } from "./attachment-preview.mjs";
import { formatFile } from "./file-refs.mjs";

const dir = "/Orca Data/agent-session-attachments/2af2b111-1a90-47d1-8623-75040d70c478/";
const name = "메모 \"1\" 'a'.txt";
const path = dir + name;
const id = "visible_chat";
const caller = "panel-a";
const target = { runtimeId: "runtime-a", sessionId: "session-a", worktreeId: "tree-a" };
const scope = (epoch) =>
  createHash("sha256")
    .update(JSON.stringify([target.runtimeId, target.sessionId, epoch, target.worktreeId]))
    .digest("hex");
function chunk(text) {
  const data = Buffer.from(text);
  return {
    contentBase64: data.toString("base64"),
    size: data.length,
    bytesRead: data.length,
    eof: true,
  };
}

function fixture() {
  const state = { target, epoch: "a", reads: [], chunk: chunk("hello 한글\n<pre>") };
  const service = createPreviews(
    async (runtimeId, method, params) => {
      assert.equal(runtimeId, target.runtimeId);
      if (method === "agentSession.history")
        return { ok: true, page: { sessionId: target.sessionId, epoch: state.epoch } };
      assert.equal(method, "agentSessionAttachment.readTextChunk");
      state.reads.push(params);
      return state.chunk;
    },
    async (slot) => {
      assert.equal(slot, id);
      return state.target;
    },
  );
  const bind = service.bind(target, id, state.epoch);
  const entry = { role: "user", ...bind("문서\n " + formatFile(path), 1) };
  const page = { id, scope: scope(state.epoch), entries: [entry] };
  const { key } = entry.files[0];
  const read = (panel = caller) => service.read({ key }, undefined, panel);
  return { service, state, bind, entry, page, key, read };
}

test("only the granted panel can preview a canonical user upload, never a supplied path", async () => {
  const { service, state, bind, entry, page, key, read } = fixture();
  assert.deepEqual(entry, { role: "user", text: "문서", files: [{ name, key }] });
  assert.ok(/^[a-f0-9]{64}$/.test(key));
  assert.equal(bind(formatFile(path)).files[0].key, key);
  await assert.rejects(read(), { code: "not_permitted" });
  service.grant(caller, { ...page, entries: [{ ...entry, role: "assistant" }] });
  await assert.rejects(read(), { code: "not_permitted" });
  service.grant(caller, page);
  await assert.rejects(read("panel-b"), { code: "not_permitted" });
  await assert.rejects(service.read({ key, path }, undefined, caller), { code: "invalid_params" });
  await assert.rejects(service.read({ key: path }, undefined, caller), { code: "not_permitted" });
  assert.deepEqual(state.reads, []);
  assert.deepEqual(await read(), { text: "hello 한글\n<pre>" });
  assert.deepEqual(state.reads, [{ path, offset: 0, length: 256 * 1024 }]);
});

test("a new target or history epoch invalidates previews, including earlier pages", async () => {
  const { service, state, page, read } = fixture();
  service.grant(caller, { ...page, entries: [] });
  service.grant(caller, page, true);
  service.grant(caller, { ...page, entries: [] });
  await read();
  for (const field of Object.keys(target)) {
    state.target = { ...target, [field]: "other" };
    await assert.rejects(read(), { code: "conflict" });
  }
  state.target = target;
  state.epoch = "b";
  await assert.rejects(read(), { code: "conflict" });
  service.grant(caller, { ...page, scope: scope("b") });
  service.grant(caller, page, true);
  await assert.rejects(read(), { code: "not_permitted" });
  assert.equal(state.reads.length, 1);
});

test("unsupported files are inert and invalid text never reaches the panel", async () => {
  const { service, state, bind, page, read } = fixture();
  for (const file of ["photo.png", "archive.zip", "paper.pdf", "unknown.xyz"])
    assert.deepEqual(bind(formatFile(dir + file)).files, [{ name: file, key: "" }]);
  for (const value of ["@/tmp/test.txt", "see " + formatFile(path), formatFile(dir + "../x.txt")])
    assert.deepEqual(bind(value), { text: value, files: [] });
  service.grant(caller, page);
  for (const data of [chunk("a\0b"), chunk([255]), { ...chunk("a"), eof: false }, {}]) {
    state.chunk = data;
    await assert.rejects(read(), { code: "not_permitted" });
  }
  state.chunk = { size: 256 * 1024 + 1 };
  await assert.rejects(read(), { code: "too_large" });
  state.chunk = chunk("");
  assert.deepEqual(await read(), { text: "" });
});

test("revoking a grant during a pending read discards the result", async () => {
  const { service, state, page, read } = fixture();
  service.grant(caller, page);
  let finish;
  state.chunk = new Promise((resolve) => (finish = resolve));
  const pending = read();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.reads.length, 1);
  service.grant(caller, { ...page, entries: [] });
  finish(chunk("revoked"));
  await assert.rejects(pending, { code: "not_permitted" });
});

test("file menus require the granted attachment, panel and profile, never an input path", async () => {
  const { service, state, key, page } = fixture();
  service.grant(caller, page);
  await assert.rejects(service.action({ key, destination: "info" }, undefined, "another"), {
    code: "not_permitted",
  });
  await assert.rejects(
    service.action({ key, destination: "info", path: "other.txt" }, undefined, caller),
    { code: "invalid_params" },
  );
  await assert.rejects(service.action({ key, destination: "browser" }, undefined, caller), {
    code: "invalid_params",
  });
  await assert.rejects(service.action({ key, destination: "info" }, undefined, caller), {
    code: "not_permitted",
  });
  assert.deepEqual(state.reads, []);
});
