import { assert, test } from "orca/testing";
import type { PluginRequestInput, PluginRequestOutput } from "orca";
import type { SaveAsOptions } from "orca/frame";
import { snapshot } from "./file-edit";
import { PaneDocument } from "./pane-document";

const source = { id: "chat", scope: "scope", href: "src/a.ts:2" };
const file = {
  kind: "text" as const,
  path: "/project/src/a.ts",
  relative: "src/a.ts",
  text: "zero\r\n",
  contentHash: "a".repeat(64),
};
const pane = () => new PaneDocument(source, file, { notify() {}, reload() {} });

async function withHost(files: typeof orca.files, run: (tab: PaneDocument) => Promise<void>) {
  const previous = globalThis.orca;
  const methods: string[] = [];
  let backup: PluginRequestOutput<"grid.backup"> = { persistent: true, revision: "empty" };
  const request = async (method: string, input: PluginRequestInput<"grid.backup">) => {
    methods.push(method);
    if (method === "grid.openFile") return file;
    if (input.action === "write") {
      backup = {
        persistent: true,
        revision: "saved",
        metadata: input.metadata,
        content: input.content,
      };
      return { ...backup, received: input.size };
    }
    if (input.action === "clear") backup = { persistent: true, revision: "empty" };
    return backup;
  };
  Object.assign(globalThis, { orca: { files, plugin: { request } } });
  const tab = pane();
  try {
    await tab.start("board");
    await run(tab);
    await tab.flush();
    assert.ok(methods.every((method) => method === "grid.backup" || method === "grid.openFile"));
  } finally {
    tab.stop();
    if (previous) globalThis.orca = previous;
    else Reflect.deleteProperty(globalThis, "orca");
  }
}

test("an editable snapshot normalizes CRLF and keeps its recovery hash", () => {
  assert.deepEqual(snapshot(file), { text: "zero\n", contentHash: file.contentHash });
  assert.equal(snapshot({ ...file, contentHash: undefined }), undefined);
  assert.equal(snapshot({ ...file, kind: "unsupported", reason: "private" }), undefined);
});

test("Save a Copy exports the edited text without changing the disk baseline", async () => {
  const requests: SaveAsOptions[] = [];
  await withHost(
    {
      async saveAs(input) {
        requests.push(input);
        return { status: "saved" };
      },
    },
    async (tab) => {
      tab.copy!.update("한글 📝\n");
      await tab.flush();
      assert.equal(requests.length, 0);
      const recovered = pane();
      assert.ok(await recovered.recover("board"));
      assert.equal(recovered.text, "한글 📝\n");
      recovered.stop();
      assert.equal(await tab.saveCopy(), "saved");
      assert.deepEqual(requests, [
        { suggestedName: "a.ts", data: "한글 📝\n", mimeType: "text/plain;charset=utf-8" },
      ]);
      assert.equal(tab.dirty, false);
      assert.equal(tab.modified, true);
      assert.equal(tab.copy!.base.text, "zero\n");
      assert.equal(await pane().recover("board"), false);
      tab.copy!.update("");
      assert.ok(tab.dirty);
      assert.equal(await tab.saveCopy(), "saved");
      assert.equal(requests[1].data, "");
      assert.equal(tab.copy!.base.text, "zero\n");
    },
  );
});

test("cancelled, unavailable and failed pickers preserve the entire recovery copy", async () => {
  for (const result of ["cancelled", "missing", "failed"]) {
    await withHost(
      result === "missing"
        ? undefined
        : {
            async saveAs() {
              if (result === "failed") throw Error("unavailable");
              return { status: "cancelled" };
            },
          },
      async (tab) => {
        tab.copy!.update("기록\n");
        assert.equal(await tab.saveCopy(), result === "cancelled" ? "cancelled" : "failed");
        assert.ok(tab.dirty);
        assert.equal(tab.text, "기록\n");
        await tab.flush();
        const next = pane();
        assert.ok(await next.recover("board"));
        assert.equal(next.text, tab.text);
        next.stop();
      },
    );
  }
});

test("only one dialog opens and later typing survives a successful export", async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const data: unknown[] = [];
  await withHost(
    {
      async saveAs(input) {
        data.push(input.data);
        await wait;
        return { status: "saved" };
      },
    },
    async (tab) => {
      tab.copy!.update("first");
      const saving = tab.saveCopy();
      assert.ok(tab.busy);
      tab.copy!.update("first + second");
      assert.equal(await tab.saveCopy(), "cancelled");
      assert.equal(tab.update(source, file, true), undefined);
      finish();
      assert.equal(await saving, "changed");
      assert.deepEqual(data, ["first"]);
      assert.equal(tab.busy, false);
      assert.ok(tab.dirty);
      await tab.flush();
      const next = pane();
      assert.ok(await next.recover("board"));
      assert.equal(next.text, "first + second");
      next.stop();
    },
  );
});

test("undo during an export keeps the previous saved copy clean", async () => {
  await withHost(
    { saveAs: async () => ({ status: "saved" }) },
    async (tab) => {
      tab.copy!.update("first");
      assert.equal(await tab.saveCopy(), "saved");
      tab.copy!.update("second");
      const saving = tab.saveCopy();
      tab.copy!.update("first");
      assert.equal(await saving, "changed");
      assert.equal(tab.text, "first");
      assert.equal(tab.dirty, false);
      assert.equal(tab.update(source, file, true), "reload");
      tab.copy!.update("first");
      assert.ok(tab.dirty);
    },
  );
});

test("cancelling an export during recovery allows the same chat to reopen the original", async () => {
  let cancel!: () => void;
  const wait = new Promise<void>((resolve) => {
    cancel = resolve;
  });
  await withHost(
    {
      async saveAs() {
        await wait;
        return { status: "cancelled" };
      },
    },
    async (tab) => {
      tab.copy!.update("recovered");
      await tab.flush();
      const next = pane();
      assert.ok(await next.recover("board"));
      const read = next.check(source.scope);
      const saving = next.saveCopy();
      await read;
      assert.ok(next.draft);
      cancel();
      assert.equal(await saving, "cancelled");
      await next.check(source.scope);
      assert.equal(next.copy?.text, "recovered");
      assert.ok(next.dirty);
      next.stop();
    },
  );
});

test("a changed original stays available for comparison after exporting the draft", async () => {
  await withHost(
    { saveAs: async () => ({ status: "saved" }) },
    async (tab) => {
      tab.copy!.update("mine");
      const changed = { ...file, text: "outside", contentHash: "b".repeat(64) };
      const newer = { ...source, id: "new-chat", scope: "new-scope" };
      assert.equal(tab.update(newer, changed), "conflict");
      assert.equal(tab.text, "mine");
      assert.equal(tab.copy!.source, newer);
      assert.equal(await tab.saveCopy(), "saved");
      assert.equal(tab.copy!.conflict?.text, "outside");
      assert.equal(tab.update(newer, changed), "conflict");
      assert.equal(tab.text, "mine");
      assert.equal(tab.update(newer, { ...file, text: "mine" }), "unchanged");
      assert.equal(tab.copy!.conflict, undefined);
      assert.equal(tab.modified, false);
      assert.equal(tab.update(newer, changed), "reload");
      assert.equal(tab.text, "outside");
    },
  );
});

test("a recovered draft compares with fresh content and can be exported without opening a file", async () => {
  const copies: unknown[] = [];
  await withHost(
    {
      async saveAs(input) {
        copies.push(input.data);
        return { status: "saved" };
      },
    },
    async (tab) => {
      tab.copy!.update("recover");
      await tab.flush();
      const fresh = pane();
      await fresh.start("board");
      assert.equal(fresh.text, "recover");
      assert.equal(fresh.copy!.conflict, undefined);
      fresh.stop();
      const next = pane();
      assert.ok(await next.recover("board"));
      assert.equal(next.copy, undefined);
      assert.equal(await next.saveCopy(), "saved");
      assert.deepEqual(copies, ["recover"]);
      assert.equal(next.dirty, false);
      next.stop();
    },
  );
});
