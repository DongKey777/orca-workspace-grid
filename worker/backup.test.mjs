import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  realpath,
  readdir,
  readFile,
  writeFile,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createBackup } from "./backup.mjs";

const location = { kind: "file", identity: "example-project/한글 메모.md" };
const context = { panel: { id: "one", surface: "editor", contributionId: "workspace-grid" } };
const read = { ...location, action: "read" };
const clear = (revision) => ({ ...location, action: "clear", revision });
const write = (revision, text, extras = {}) => ({
  ...location,
  action: "write",
  nonce: randomUUID(),
  revision,
  size: Buffer.byteLength(text),
  offset: 0,
  content: Buffer.from(text).toString("base64"),
  ...extras,
});
const body = (r) =>
  r.content === undefined ? undefined : Buffer.from(r.content, "base64").toString();

async function fixture(fn, protectedByOS = true) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "grid-recovery-")));
  const key = "example.workspace-grid";
  const folder = join(dir, "plugins-data", key, "grid-backups-v1");
  const secure = new Map();
  const orca = {
    grantedCapabilities: ["secrets:own", "storage:own"],
    host: {
      async call(method) {
        assert.equal(method, "secrets.protection");
        return { status: protectedByOS ? "os-keyring" : "unavailable" };
      },
    },
    secrets: {
      async get(name) {
        return secure.get(name) ?? null;
      },
      async set(name, value) {
        secure.set(name, value);
      },
    },
  };
  function worker(namespace = key) {
    const root = join(dir, "plugins", namespace, "a".repeat(64));
    let handle;
    createBackup(
      {
        ...orca,
        panels: {
          handle(name, fn) {
            assert.equal(name, "grid.backup");
            handle = fn;
          },
        },
      },
      { profile: dir, root },
    ).register();
    return (input, who = context) => handle(input, who);
  }
  try {
    await fn({ dir, folder, secure, worker, send: worker() });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("only authenticated ciphertext survives a new worker, covering names, metadata and body", () =>
  fixture(async ({ send, folder, secure, worker }) => {
    const { persistent, revision } = await send(read);
    assert.equal(persistent, true);
    const metadata = JSON.stringify({ base: "a private sample fingerprint" });
    const value = "# 검토 중인 문서\n아직 저장하지 않았습니다.\n";
    await send(write(revision, value, { metadata }));
    const names = await readdir(folder);
    assert.equal(names.length, 1);
    assert.match(names[0], /^file-[a-f0-9]{64}\.bin$/);
    const path = join(folder, names[0]);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    const bytes = await readFile(path);
    for (const raw of [metadata, location.identity, value, ...secure.values()])
      assert.equal(bytes.includes(raw), false);
    const reopened = worker();
    const draft = await reopened(read);
    assert.equal(body(draft), value);
    assert.equal(draft.metadata, metadata);
    assert.deepEqual((await reopened({ kind: "file", action: "list" })).identities, [
      location.identity,
    ]);
    assert.equal(body(await reopened({ ...read, kind: "chat" })), undefined);
    assert.equal(body(await worker("different.workspace-grid")(read)), undefined);
    await reopened(clear(draft.revision));
    assert.deepEqual(await readdir(folder), []);
    assert.equal(body(await worker()(read)), undefined);
  }));

test("concurrent views cannot overwrite or delete a newer draft and clear invalidates old views", () =>
  fixture(async ({ send }) => {
    const other = { panel: { ...context.panel, id: "other" } };
    const { revision } = await send(read);
    assert.equal((await send(read, other)).revision, revision);
    const [a, b] = await Promise.allSettled([
      send(write(revision, "first")),
      send(write(revision, "second"), other),
    ]);
    assert.equal(a.status, "fulfilled");
    assert.equal(b.reason.code, "conflict");
    await assert.rejects(send(clear(revision), other), { code: "conflict" });
    assert.equal(body(await send(read)), "first");
    await send(clear(a.value.revision));
    await assert.rejects(send(write(a.value.revision, "late")), { code: "conflict" });
    await assert.rejects(send(write(revision, "older")), { code: "conflict" });
    assert.equal(body(await send(read)), undefined);
  }));

test("strict ordered chunks bind bytes to the caller and expose only completed UTF-8 drafts", () =>
  fixture(async ({ send, worker }) => {
    const { revision } = await send(read);
    const bytes = Buffer.from("한".repeat(174762) + "!!");
    const nonce = randomUUID();
    for (let offset = 0; offset < bytes.length; offset += 30001) {
      const piece = bytes.subarray(offset, offset + 30001);
      const packet = write(revision, "", {
        nonce,
        size: bytes.length,
        offset,
        content: piece.toString("base64"),
      });
      if (offset === 30001) {
        await assert.rejects(send(packet, { panel: { ...context.panel, id: "other" } }), {
          code: "conflict",
        });
        await assert.rejects(send({ ...packet, identity: "other" }), { code: "conflict" });
        assert.equal(body(await send(read)), undefined);
      }
      assert.equal((await send(packet)).received, offset + piece.length);
    }
    const restored = await worker()(read);
    assert.equal(body(restored), bytes.toString());
    await send(write(restored.revision, ""));
    assert.equal(body(await send(read)), "");
  }));

test("locked keyring keeps drafts only in bounded worker memory", () =>
  fixture(async ({ dir, send, worker, secure }) => {
    const r = await send(read);
    assert.equal(r.persistent, false);
    await send(write(r.revision, "memory only"));
    assert.equal(body(await send(read)), "memory only");
    assert.equal(body(await worker()(read)), undefined);
    assert.equal(secure.size, 0);
    assert.deepEqual(await readdir(dir), []);
  }, false));

test("tampering with a draft cannot expose contents or invalidate unrelated backups", () =>
  fixture(async ({ folder, send }) => {
    const rev = (await send(read)).revision;
    await send(write(rev, "sensitive"));
    const [entry] = await readdir(folder);
    const path = join(folder, entry);
    const data = await readFile(path);
    data[17] ^= 1;
    await writeFile(path, data);
    await assert.rejects(send(read), { code: "unavailable", message: "unavailable" });
    await assert.rejects(send(write(rev, "stale")), { code: "conflict" });
    assert.deepEqual((await send({ action: "list", kind: "file" })).identities, []);
    assert.deepEqual(await readFile(path), data);
  }));

test("refuse unsafe paths and malformed requests without writing to a target", () =>
  fixture(async ({ dir, send }) => {
    const target = join(dir, "outside");
    await mkdir(target);
    await symlink(target, join(dir, "plugins-data"));
    const { persistent, revision } = await send(read);
    assert.equal(persistent, false);
    await send(write(revision, "private"));
    await assert.rejects(send(read, { panel: { ...context.panel, surface: "panel" } }), {
      code: "not_permitted",
    });
    await assert.rejects(send({ ...read, identity: "" }), { code: "invalid_params" });
    await assert.rejects(send({ ...read, kind: "other" }), { code: "invalid_params" });
    await assert.rejects(send(write(revision, "", { size: 524289 })), { code: "too_large" });
    await assert.rejects(send(write(revision, "1", { content: "/w==" })), {
      code: "invalid_params",
    });
    await assert.rejects(send(write(revision, "1", { content: "!" })), { code: "invalid_params" });
    await assert.rejects(send(read, { ...context, signal: AbortSignal.abort() }), {
      code: "cancelled",
    });
    assert.deepEqual(await readdir(target), []);
  }));

test("a one-byte edit can cross a Korean code point but cannot corrupt UTF-8 or replay", () =>
  fixture(async ({ send }) => {
    const { revision } = await send(write((await send(read)).revision, "한글"));
    const delta = {
      ...location,
      action: "splice",
      revision,
      start: 2,
      end: 3,
      content: Buffer.from("핝").subarray(2).toString("base64"),
    };
    await assert.rejects(send({ ...delta, content: "/w==" }), { code: "invalid_params" });
    await assert.rejects(send({ ...delta, start: -1 }), { code: "invalid_params" });
    assert.equal(body(await send(read)), "한글");
    await send(delta);
    assert.equal(body(await send(read)), "핝글");
    await assert.rejects(send(delta), { code: "conflict" });
  }));
