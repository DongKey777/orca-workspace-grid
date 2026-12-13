import { assert, test } from "orca/testing";
import { WorkingCopy, snapshot, type WorkspaceSource, type Snapshot } from "./file-edit";

const source = { id: "chat", scope: "scope", href: "a.ts" };
const path = "/project/a.ts";
const initial = { text: "zero", revision: "r0" };

function fixture(disk: Snapshot = { text: "external", revision: "outside" }) {
  const writes: {
    source: WorkspaceSource;
    revision: string;
    text: string;
    accept: (next: string, hash?: string) => void;
    reject: (reason: unknown) => void;
  }[] = [];
  const changes: string[] = [];
  const copy: WorkingCopy = new WorkingCopy(source, path, initial, () => changes.push(copy.text), {
    write: (source, revision, text) =>
      new Promise<Snapshot>((resolve, reject) =>
        writes.push({
          source,
          revision,
          text,
          accept: (revision, contentHash) =>
            resolve({ text, revision, ...(contentHash ? { contentHash } : {}) }),
          reject,
        }),
      ),
    read: async () => ({ kind: "text", path, relative: "a.ts", ...disk }),
  });
  return { copy, writes, changes };
}

test("a second explicit save drains with the first receipt before close", async () => {
  const { copy, writes } = fixture();
  copy.update("A");
  const first = copy.save();
  await Promise.resolve();
  assert.equal(copy.canSave, false);
  copy.update("AB");
  assert.equal(copy.canSave, true);
  const second = copy.save();
  assert.equal(copy.canSave, false);
  assert.equal(writes.length, 1);
  writes[0].accept("r1");
  await Promise.resolve();
  assert.ok(copy.pending);
  assert.deepEqual(
    writes.map((w) => [w.text, w.revision]),
    [
      ["A", "r0"],
      ["AB", "r1"],
    ],
  );
  writes[1].accept("r2");
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(copy.pending, undefined);
  assert.deepEqual(copy.base, { text: "AB", revision: "r2" });
  assert.equal(copy.dirty, false);
});

test("coalesce explicit snapshots without saving subsequent typing", async () => {
  const { copy, writes, changes } = fixture();
  copy.update("A");
  const done = copy.save();
  copy.update("B");
  void copy.save();
  copy.update("C");
  void copy.save();
  void copy.save();
  copy.update("D");
  await Promise.resolve();
  writes[0].accept("r1");
  await Promise.resolve();
  assert.deepEqual(
    writes.map((w) => w.text),
    ["A", "C"],
  );
  writes[1].accept("r2");
  assert.equal(await done, false);
  assert.equal(writes.length, 2);
  assert.deepEqual(copy.base, { text: "C", revision: "r2" });
  assert.equal(copy.text, "D");
  assert.ok(copy.dirty && copy.canSave);
  assert.ok(changes.includes("B") && changes.includes("D"));
});

test("saving an undo back to the previous base can supersede a pending write", async () => {
  const { copy, writes } = fixture();
  copy.update("A");
  const drain = copy.save();
  copy.update(initial.text);
  assert.equal(copy.canSave, true);
  void copy.save();
  await Promise.resolve();
  writes[0].accept("r1");
  await Promise.resolve();
  assert.equal(writes[1].text, initial.text);
  writes[1].accept("r2");
  assert.equal(await drain, true);
});

test("repeating the running snapshot cancels a queued snapshot instead of writing twice", async () => {
  const { copy, writes } = fixture();
  copy.update("A");
  const drain = copy.save();
  copy.update("B");
  void copy.save();
  copy.update("A");
  void copy.save();
  await Promise.resolve();
  writes[0].accept("r1");
  assert.equal(await drain, true);
  assert.equal(writes.length, 1);
});

test("rejection cancels the queued save and retains every unsaved character", async () => {
  for (const code of ["conflict", "timeout", "not_permitted"]) {
    const { copy, writes } = fixture();
    copy.update("A");
    const done = copy.save();
    copy.update("B");
    void copy.save();
    await Promise.resolve();
    writes[0].reject({ code });
    assert.equal(await done, false);
    assert.equal(writes.length, 1);
    assert.equal(copy.text, "B");
    assert.equal(copy.base, initial);
    assert.ok(copy.dirty && copy.error);
    if (code === "conflict") {
      assert.equal(copy.canSave, false);
      assert.equal(await copy.save(), false);
      const overwrite = copy.save(true);
      await Promise.resolve();
      assert.equal(writes[1].revision, "outside");
      assert.equal(writes[1].text, "B");
      writes[1].accept("r2");
      assert.equal(await overwrite, true);
    }
  }
});

test("a readback matching a lost receipt still needs a new explicit request for later edits", async () => {
  const { copy, writes } = fixture({ text: "first", revision: "observed" });
  copy.update("first");
  const done = copy.save();
  copy.update("second");
  void copy.save();
  await Promise.resolve();
  writes[0].reject({ code: "conflict" });
  assert.equal(await done, false);
  assert.equal(copy.base.revision, "observed");
  assert.equal(writes.length, 1);
  assert.ok(copy.dirty && copy.canSave);
});

test("recover against changed disk as a conflict until explicitly resolved", async () => {
  const { copy, writes } = fixture();
  copy.restore("recovered", false);
  assert.equal(copy.conflict, initial);
  assert.equal(copy.observeDisk(initial), "conflict");
  assert.equal(await copy.save(), false);
  assert.equal(copy.text, "recovered");
  assert.equal(writes.length, 0);
  assert.equal(copy.observeDisk({ text: "recovered", revision: "r1" }), "unchanged");
  assert.equal(copy.dirty, false);
  assert.equal(copy.conflict, undefined);
  assert.equal(copy.observeDisk({ text: "new disk", revision: "r2" }), "reload");
});

test("a verified replacement grant follows the editor and cannot change mid-write", async () => {
  const { copy, writes } = fixture();
  const replacement = { ...source, id: "new-chat", scope: "new-scope" };
  copy.restore("recover", true);
  assert.equal(copy.observeDisk({ text: initial.text, revision: "r1" }, replacement), "unchanged");
  const done = copy.save();
  assert.equal(copy.observeDisk(initial, source), "busy");
  await Promise.resolve();
  assert.equal(writes[0].source, replacement);
  assert.equal(writes[0].revision, "r1");
  writes[0].accept("r2");
  assert.equal(await done, true);
  copy.update("mine");
  assert.equal(copy.observeDisk({ text: "other", revision: "r3" }), "conflict");
  assert.equal(copy.text, "mine");
  assert.equal(copy.canSave, false);
});

test("editor recovery gets the normalized disk hash from reads and later writes", async () => {
  const read = snapshot({
    kind: "text",
    path,
    relative: "a.ts",
    text: "a\r\nb",
    revision: "r0",
    contentHash: "digest-before",
  });
  assert.deepEqual(read, { text: "a\nb", revision: "r0", contentHash: "digest-before" });
  const { copy, writes } = fixture();
  copy.update("next");
  const done = copy.save();
  await Promise.resolve();
  writes[0].accept("r1", "digest-after");
  assert.equal(await done, true);
  assert.deepEqual(copy.base, { text: "next", revision: "r1", contentHash: "digest-after" });
});

test("a failure after a successful save holds the last confirmed baseline and drops the next request", async () => {
  const { copy, writes } = fixture();
  copy.update("one");
  const done = copy.save();
  copy.update("two");
  void copy.save();
  await Promise.resolve();
  writes[0].accept("r1");
  await Promise.resolve();
  copy.update("three");
  void copy.save();
  writes[1].reject({ code: "timeout" });
  assert.equal(await done, false);
  assert.equal(writes.length, 2);
  assert.deepEqual(copy.base, { text: "one", revision: "r1" });
  assert.equal(copy.text, "three");
  assert.ok(copy.error);
  assert.equal(copy.observeDisk(copy.base), "unchanged");
  assert.ok(copy.error);
  const retry = copy.save();
  await Promise.resolve();
  assert.equal(writes[2].revision, "r1");
  assert.equal(writes[2].text, "three");
  writes[2].accept("r3");
  assert.equal(await retry, true);
});

test("deleting the entire document while saving queues an explicit empty string", async () => {
  const { copy, writes } = fixture();
  copy.update("one");
  const done = copy.save();
  copy.update("");
  void copy.save();
  await Promise.resolve();
  writes[0].accept("r1");
  await Promise.resolve();
  assert.equal(writes[1].text, "");
  writes[1].accept("r2");
  assert.equal(await done, true);
  assert.equal(copy.text, "");
});
