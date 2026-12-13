import { test } from "node:test";
import assert from "node:assert/strict";
import { imageService } from "./images.mjs";

const first =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X1XcAAAAASUVORK5CYII=";
const target = { runtimeId: "host", worktreeId: "work", sessionId: "native" };
const id = "chat",
  panel = "panel";
const preview = (content) => ({ mimeType: "image/png", isImage: true, isBinary: true, content });
function fixture() {
  const calls = [];
  const host = { response: preview(first), target };
  const api = imageService(
    async (_, method, params) => {
      assert.equal(method, "files.readChatImage");
      calls.push(params.path);
      if (!host.response)
        throw Object.assign(new Error("sensitive path"), { code: "action_failed" });
      return host.response;
    },
    async () => host.target,
  );
  function row(itemId, path = "/work/tmp/image.png", revision = 1, epoch = "epoch", url) {
    return { itemId, images: [api.bind(target, id, epoch)({ path, url }, { itemId, revision })] };
  }
  function grant(entries, earlier = false, scope = "epoch", queue = []) {
    api.grant(panel, { id, scope, entries, queue: { cards: queue } }, earlier);
  }
  function read(row, offset = 0, digest, caller = panel) {
    return api.read({ key: row.images[0].key, offset, digest }, undefined, caller);
  }
  return { row, grant, read, host, calls };
}

test("the same viewed image survives local cleanup, without crossing panel, item or epoch", async () => {
  const { row, grant, read, host, calls } = fixture();
  const original = row("view");
  grant([original]);
  assert.equal((await read(original)).content, first);
  host.response = null;
  const next = row("view");
  grant([next]);
  assert.equal((await read(next)).content, first);
  assert.equal(calls.length, 1);
  await assert.rejects(read(next, 0, undefined, "other"), { code: "not_permitted" });
  const replacement = row("new");
  const edited = row("view", undefined, 2);
  grant([replacement, edited]);
  for (const item of [replacement, edited])
    await assert.rejects(read(item), { code: "action_failed", message: "image_unavailable" });
  const reset = row("view", undefined, 1, "next");
  grant([reset], false, "next");
  await assert.rejects(read(next), { code: "not_permitted" });
  await assert.rejects(read(reset), { code: "action_failed" });
});

test("native embedded raster data takes precedence over an expired path, never a web URL", async () => {
  const { row, grant, read, host, calls } = fixture();
  host.response = null;
  const cached = row("cached", undefined, 1, "epoch", "data:image/png;base64," + first);
  const ordinary = row("plain", undefined, 1, "epoch", "https://invalid.example/picture");
  grant([cached, ordinary]);
  assert.equal((await read(cached)).content, first);
  assert.equal(calls.length, 0);
  await assert.rejects(read(ordinary), { message: "image_unavailable" });
  assert.deepEqual(calls, ["/work/tmp/image.png"]);
});

test("sliding an expanded history preserves the still-visible prefix only", async () => {
  const { row, grant, read } = fixture();
  const [one, two, three, four, five, six] = [1, 2, 3, 4, 5, 6].map((i) => row("item" + i));
  grant([three, four]);
  grant([one, two], true);
  grant([four, five]);
  for (const item of [one, two, three, four, five]) assert.equal((await read(item)).content, first);
  grant([six]);
  await assert.rejects(read(three), { code: "not_permitted" });
  await assert.rejects(read(one), { code: "not_permitted" });
  grant([one], true, "old-epoch");
  await assert.rejects(read(one), { code: "not_permitted" });
  grant([five, six]);
  grant([six]);
  await assert.rejects(read(five), { code: "not_permitted" });
});

test("six simultaneous large images keep complete digest-bound transfers while the cache churns", async () => {
  const { row, grant, read, host, calls } = fixture();
  const rows = Array.from({ length: 6 }, (_, i) => row("image" + i));
  const big = Buffer.concat([Buffer.from(first, "base64"), Buffer.alloc(4250000)]).toString(
    "base64",
  );
  host.response = preview(big);
  grant(rows);
  const heads = await Promise.all(rows.map((item) => read(item)));
  host.response = null;
  for (const [i, head] of heads.entries()) {
    let content = head.content;
    while (content.length < head.total)
      content += (await read(rows[i], content.length, head.digest)).content;
    assert.equal(content.length, big.length);
    assert.ok(content === big);
  }
  assert.equal(calls.length, 6);
  await assert.rejects(read(rows[0]), { code: "action_failed" });
});

test("recent images evict the oldest entries and stale access never releases cached bytes", async () => {
  const { row, grant, read, host, calls } = fixture();
  const rows = Array.from({ length: 101 }, (_, i) => row("image" + i));
  grant(rows);
  for (const r of rows) await read(r);
  assert.equal(calls.length, 101);
  host.response = null;
  await assert.rejects(read(rows[0]), { message: "image_unavailable" });
  assert.equal((await read(rows[1])).content, first);
  host.target = { ...target, worktreeId: "other" };
  await assert.rejects(read(rows[1]), { code: "conflict" });
});

test("images from deep history stay readable while the live tail advances", async () => {
  const { row, grant, read } = fixture();
  const textPage = (start) =>
    Array.from({ length: 50 }, (_, i) => ({ itemId: "row-" + (start + i) }));
  grant(textPage(4200));
  for (let start = 4150; start > 0; start -= 50) grant(textPage(start), true);
  const oldest = row("oldest");
  grant([oldest], true);
  assert.equal((await read(oldest)).content, first);
  grant(textPage(4201));
  assert.equal((await read(oldest)).content, first);
  grant(textPage(9000));
  await assert.rejects(read(oldest), { code: "not_permitted" });
});
