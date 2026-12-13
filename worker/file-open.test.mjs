import { assert, test } from "orca/testing";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createGrid } from "./grid.mjs";
import { fileSystemAction, openChatFile, parseFileLink } from "./file-open.mjs";

const id = "visible_chat";
const sessionId = "native_chat";
const h = createHash("sha256").update(sessionId).digest("hex");
const leaf = [
  h.slice(0, 8),
  h.slice(8, 12),
  "4" + h.slice(13, 16),
  "a" + h.slice(17, 20),
  h.slice(20, 32),
].join("-");

async function fixture(run, mode = "git") {
  const base = await realpath(await mkdtemp(join(tmpdir(), "grid-files-")));
  try {
    const root = join(base, "project");
    await mkdir(root);
    await writeFile(join(root, "a b.md"), "sample");
    const worktreeId =
      mode === "folder"
        ? "folder:group-folder"
        : "repo::" + root + (mode === "instance" ? "::workspace:" + randomUUID() : "");
    const row = {
      kind: "chat",
      paneKey: "structured-agent-session-" + sessionId + ":" + leaf,
      hostId: "local",
      orcaSessionId: id,
      worktreeId,
    };
    const agents = [row];
    const page = { sessionId, epoch: "a", items: [], fence: 1 };
    const worktree = { id: worktreeId, path: root, hostId: "local" };
    if (mode === "git") worktree.identity = { key: "wt2:local:checkout", executionHostId: "local" };
    const calls = [];
    const result = { opened: true, worktree: worktreeId, browserPageId: "page-a" };
    const native = async (owner, method, args) => {
      assert.equal(owner, "runtime");
      if (method === "files.writeIfUnchanged") {
        calls.push(["write", args]);
        return result.write(args);
      }
      assert.equal(method, "agentSession.history");
      assert.equal(args.sessionId, sessionId);
      return { ok: true, page };
    };
    const cli = async (args) => {
      calls.push(args);
      if (args[0] === "worktree") {
        assert.deepEqual(args, ["worktree", "show", "--worktree", "id:" + worktreeId]);
        return { worktree };
      }
      if (args[0] === "tab") return { browserPageId: result.browserPageId };
      assert.deepEqual(args.slice(0, 2), ["file", "open"]);
      return { relativePath: args[4].slice(7), ...result };
    };
    const grid = createGrid(
      async (args) => {
        assert.deepEqual(args, ["list"]);
        return { agents, runtimeId: "runtime" };
      },
      native,
      undefined,
      cli,
    );
    const { scope } = await grid.read({ id });
    const open = (href, fields, signal) => grid.openFile({ id, scope, href, ...fields }, signal);
    const action = (
      destination,
      href,
      signal,
      launch = async (args) => calls.push(["launch", ...args]),
    ) =>
      openChatFile(
        { id, scope, href, destination },
        signal,
        async (requestId, current, fresh) => {
          assert.equal(requestId, id);
          assert.equal(current, signal);
          assert.equal(fresh, true);
          return { runtimeId: "runtime", sessionId, worktreeId: row.worktreeId };
        },
        native,
        cli,
        { gridWorkspace: async () => result.workspaces?.shift() ?? "folder:Grid", launch },
      );
    await run({ root, base, open, action, calls, agents, page, worktree, result, grid, scope });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

test("file links retain Korean, spaces, fragments and one-based positions", () => {
  assert.deepEqual(parseFileLink("~/문서/a%20b.ts:12:5", "/home"), {
    path: "/home/문서/a b.ts",
    line: 12,
    column: 5,
  });
  assert.deepEqual(parseFileLink("file:///src/%ED%95%9C%23.ts#L12C4"), {
    path: "/src/한#.ts",
    line: 12,
    column: 4,
  });
  assert.deepEqual(parseFileLink("README.md#L12-L15"), { path: "README.md", line: 12 });
  assert.deepEqual(parseFileLink("src/a.ts:3"), { path: "src/a.ts", line: 3 });
});

test("open in the clicked chat's worktree, with focus and a single path argument", () =>
  fixture(async ({ root, open, calls, page }) => {
    page.fence++; // Queue changes do not make links in the current conversation stale.
    const url = pathToFileURL(join(root, "a b.md")).href;
    assert.deepEqual(await open(url + "#L12C4"), { opened: true });
    assert.deepEqual(calls[1], [
      "file",
      "open",
      "--worktree",
      "identity:wt2:local:checkout",
      "--path=a b.md",
      "--focus",
      "--line",
      "12",
      "--column",
      "4",
    ]);
    await open("./a b.md:4");
    assert.deepEqual(calls[3].slice(4), ["--path=a b.md", "--focus", "--line", "4"]);
    await open(join(root, "a b.md") + "#L12-L15");
    assert.deepEqual(calls[5].slice(4), ["--path=a b.md", "--focus", "--line", "12"]);
    await writeFile(join(root, "--environment=other"), "");
    await open("--environment=other");
    assert.deepEqual(calls[7].slice(4), ["--path=--environment=other", "--focus"]);
  }));

test("folder groups and folder project instances retain the exact selector", async () => {
  for (const mode of ["folder", "instance"]) {
    await fixture(async ({ root, calls, open, worktree }) => {
      await symlink("a b.md", join(root, "shortcut"));
      await open("shortcut");
      assert.deepEqual(calls[1], [
        "file",
        "open",
        "--worktree",
        "id:" + worktree.id,
        "--path=a b.md",
        "--focus",
      ]);
    }, mode);
  }
});

test("reject malformed inputs, ambiguous protocols and traversal before resolving the workspace", () =>
  fixture(async ({ open, calls }) => {
    for (const href of [
      undefined,
      42,
      {},
      "",
      "a\n.md",
      "%00a",
      "a%5Cb",
      "x".repeat(8200),
      "https://example.org",
      "file://elsewhere/doc",
      "file:page",
      "//other/doc",
      "data:text/html,test",
      "javascript:alert(1)",
      "http%3A//other",
      "a.md?x=1",
      "a%zz",
      "a.md#L0",
      "a.md#L2-L1",
      "a.md#L3C0",
      "a.md:1:0",
      "a.md:9007199254740992",
      "a.md:3#L4",
      "a.md#unknown",
    ])
      await assert.rejects(open(href), /invalid_params/);
    for (const href of ["../a", "src/%2e./a", "file:///tmp/%2E%2E/a"])
      await assert.rejects(open(href), /file_outside/);
    await assert.rejects(open("a b.md", { worktree: "active" }), /invalid_params/);
    await assert.rejects(open("a b.md", { scope: null }), /invalid_params/);
    await assert.rejects(open("a b.md", {}, AbortSignal.abort()), /cancelled/);
    assert.equal(calls.length, 0);
  }));

test("outside paths, symlink escapes and non-files never request a tab", () =>
  fixture(async ({ open, root, base, calls }) => {
    const other = join(base, "project-sibling");
    await mkdir(other);
    await writeFile(join(other, "a b.md"), "");
    await symlink(other, join(root, "outside"));
    await symlink(join(other, "a b.md"), join(root, "link"));
    const uploads = join(root, "agent-session-attachments");
    await mkdir(uploads);
    await writeFile(join(uploads, "file.txt"), "");
    await symlink(join(uploads, "file.txt"), join(root, "indirect"));
    await assert.rejects(open("indirect"), /file_outside/);
    await mkdir(join(root, "directory"));
    for (const href of [join(other, "a b.md"), "outside/a b.md", "link"])
      await assert.rejects(open(href), /file_outside/);
    for (const href of ["directory", "missing", "a b.md/name"])
      await assert.rejects(open(href), /file_missing/);
    assert.ok(calls.every((args) => args[0] === "worktree"));
  }));

test("fresh local session, epoch, workspace identity and host are required", () =>
  fixture(async ({ agents, page, worktree, calls, open }) => {
    const row = agents[0];
    page.epoch = "changed";
    await assert.rejects(open("a b.md"), /conflict/);
    page.epoch = "a";
    agents.push({ ...row, worktreeId: "folder:different" });
    await assert.rejects(open("a b.md"), /not_permitted/);
    agents.pop();
    row.hostId = "ssh:test";
    await assert.rejects(open("a b.md"), /not_permitted/);
    row.hostId = "local";
    row.worktreeId = "folder:different";
    await assert.rejects(open("a b.md"), /conflict/);
    row.worktreeId = worktree.id;
    assert.equal(calls.length, 0);
    worktree.hostId = "ssh:test";
    await assert.rejects(open("a b.md"), /not_permitted/);
    worktree.hostId = "local";
    worktree.path += "-different";
    await assert.rejects(open("a b.md"), /conflict/);
    assert.ok(calls.every((args) => args[0] === "worktree"));
  }));

test("a declined or mismatched open never reports success or retries", () =>
  fixture(async ({ calls, open, result }) => {
    result.opened = false;
    await assert.rejects(open("a b.md"), /file_unavailable/);
    result.opened = true;
    result.worktree = "other";
    await assert.rejects(open("a b.md"), /file_unavailable/);
    assert.equal(calls.filter((args) => args[0] === "file").length, 2);
  }));

test("information, default app and Finder use the canonical file without line suffixes", () =>
  fixture(async ({ root, open, action, calls }) => {
    const path = join(root, "a b.md");
    await symlink(path, join(root, "alias.txt"));
    assert.deepEqual(await open("alias.txt:3:2", { destination: "info" }), {
      path,
      system: true,
      html: false,
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(await action("system", "alias.txt#L1"), { opened: true });
    assert.deepEqual(calls.at(-1), ["launch", path]);
    assert.deepEqual(await action("finder", "a%20b.md"), { opened: true });
    assert.deepEqual(calls.at(-1), ["launch", "-R", path]);
    assert.equal(calls.filter((args) => args[0] === "worktree").length, 3);
    await assert.rejects(action("external", "a b.md"), /invalid_params/);
    await assert.rejects(action("browser", "a b.md"), /file_unsupported/);
  }));

test("system actions deny scripts, unknown types, executable bits, bundles and disguised targets", () =>
  fixture(async ({ root, action, calls }) => {
    await mkdir(join(root, "example.APP"));
    await mkdir(join(root, "example.command"));
    for (const name of [
      "run.command",
      "run.sh",
      "run.py",
      "run.scpt",
      "run.js",
      "payload.webloc",
      "unsafe.url",
      "unknown",
      "odd.xxx",
      "example.APP/readme.txt",
      "example.command/page.html",
    ]) {
      await writeFile(join(root, name), "");
      assert.equal((await action("info", name)).system, false);
      await assert.rejects(action("system", name), /file_unsupported/);
    }
    await symlink("run.command", join(root, "fine.txt"));
    await assert.rejects(action("system", "fine.txt"), /file_unsupported/);
    assert.equal((await action("info", "a b.md")).system, true);
    await chmod(join(root, "a b.md"), 0o700);
    await assert.rejects(action("system", "a b.md"), /file_unsupported/);
    assert.ok(calls.every(([command]) => command === "worktree"));
    await action("finder", "run.command");
    assert.deepEqual(calls.at(-1), ["launch", "-R", join(root, "run.command")]);
  }));

test("an info result cannot authorize a later action after a file or chat changes", () =>
  fixture(async ({ root, base, page, calls, action }) => {
    const name = "a b.md";
    await action("info", name);
    page.epoch = "next";
    await assert.rejects(action("system", name), /conflict/);
    page.epoch = "a";
    const outside = join(base, "outside.html");
    await writeFile(outside, "");
    await unlink(join(root, name));
    await symlink(outside, join(root, name));
    for (const destination of ["finder", "browser", "system", "info", "side"])
      await assert.rejects(action(destination, name), /file_outside/);
    assert.ok(calls.every(([command]) => command === "worktree"));
  }));

test("HTML splits right in the visible Grid and never activates the source project", () =>
  fixture(async ({ root, calls, worktree, action, result }) => {
    const path = join(root, "page #1%.HTM");
    await writeFile(path, "<title>test</title>");
    const url = pathToFileURL(path).href;
    assert.deepEqual(await action("info", url), { path, system: true, html: true });
    assert.deepEqual(await action("browser", url, new AbortController().signal), { opened: true });
    assert.deepEqual(calls.at(-1), [
      "tab",
      "create",
      "--worktree",
      "id:folder:Grid",
      "--url=" + url,
      "--split",
      "right",
    ]);
    result.workspaces = ["folder:Grid", "folder:changed"];
    await assert.rejects(action("browser", url), /conflict/);
    assert.equal(calls.filter(([command]) => command === "tab").length, 1);
    result.browserPageId = "";
    await assert.rejects(action("browser", url), /file_unavailable/);
    assert.equal(calls.filter(([command]) => command === "workspace").length, 0);
    assert.equal(calls.filter(([command]) => command === "file").length, 0);
  }, "folder"));

test("attachment actions require a canonical path and never expose launch errors", () =>
  fixture(async ({ root, calls }) => {
    const path = join(root, "a b.md");
    const launch = async (args) => calls.push(args);
    const run = (name, destination, signal) => fileSystemAction(name, destination, signal, launch);
    await symlink(path, join(root, "alias"));
    await assert.rejects(run(join(root, "alias"), "system"), /file_outside/);
    await assert.rejects(run("a b.md", "finder"), /invalid_params/);
    await assert.rejects(run(path, "browser"), /invalid_params/);
    await assert.rejects(run(path, "system", AbortSignal.abort()), /cancelled/);
    await assert.rejects(run(root, "finder"), /file_missing/);
    assert.deepEqual(await run(path, "info"), { path, system: true, html: false });
    assert.equal(calls.length, 0);
    await run(path, "system");
    await run(path, "finder");
    assert.deepEqual(calls, [[path], ["-R", path]]);
    const fail = async () => {
      throw Error("private stderr " + path);
    };
    await assert.rejects(fileSystemAction(path, "system", undefined, fail), {
      code: "action_failed",
      message: "file_unavailable",
    });
  }));

test("side previews return UTF-8 text, relative path and position without opening a tab", () =>
  fixture(async ({ root, open, calls }) => {
    const path = join(root, "문서 (예시).md");
    await writeFile(path, "\uFEFF# 제목\r\n\r\n안녕하세요.\r\n");
    assert.deepEqual(await open(pathToFileURL(path).href + "#L3C2", { destination: "side" }), {
      path,
      relative: "문서 (예시).md",
      kind: "text",
      text: "# 제목\r\n\r\n안녕하세요.\r\n",
      line: 3,
      column: 2,
    });
    await symlink(path, join(root, "alias.txt"));
    assert.equal((await open("alias.txt", { destination: "side" })).path, path);
    await writeFile(path, "");
    assert.deepEqual(await open("문서 (예시).md", { destination: "side" }), {
      path,
      relative: "문서 (예시).md",
      kind: "text",
      text: "",
    });
    assert.ok(calls.every(([command]) => command === "worktree"));
  }, "instance"));

test("side preview identifies raster bytes, rejects binary and bounds decoded dimensions", () =>
  fixture(async ({ root, action, calls }) => {
    const content =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const png = Buffer.from(content, "base64");
    const path = join(root, "sample.png");
    await writeFile(path, png);
    assert.deepEqual(await action("side", "sample.png"), {
      path,
      relative: "sample.png",
      kind: "image",
      mime: "image/png",
      content,
    });
    png.writeUInt32BE(45000, 16);
    await writeFile(path, png);
    assert.equal((await action("side", "sample.png")).reason, "large");
    for (const bytes of [Buffer.from([0, 1, 2]), Buffer.from([0xff]), Buffer.from("%PDF-1.4")]) {
      await writeFile(path, bytes);
      assert.deepEqual(await action("side", "sample.png"), {
        path,
        relative: "sample.png",
        kind: "unsupported",
        reason: "binary",
      });
    }
    assert.ok(calls.every(([command]) => command === "worktree"));
  }));

test("side preview limits both disk bytes and escaped JSON without partial contents", () =>
  fixture(async ({ root, open }) => {
    const path = join(root, "size.txt");
    for (const text of ["x".repeat(512 * 1024 + 1), '"'.repeat(430000)]) {
      await writeFile(path, text);
      assert.deepEqual(await open("size.txt", { destination: "side" }), {
        path,
        relative: "size.txt",
        kind: "unsupported",
        reason: "large",
      });
    }
    await writeFile(path, "x".repeat(512 * 1024));
    const preview = await open("size.txt", { destination: "side" });
    assert.equal(preview.text.length, 512 * 1024);
    assert.ok(Buffer.byteLength(JSON.stringify(preview)) < 850000);
  }));

test("side preview excludes credentials, private stores, redirected aliases and hard links", () =>
  fixture(async ({ root, action, calls }) => {
    for (const path of [
      ".env.local",
      ".npmrc",
      "server.PEM",
      "auth.json",
      "credentials.json",
      ".ssh/id_rsa",
      ".codex/config.toml",
      ".codex-backup/account.txt",
      ".claude.json",
      ".mcp.json",
      ".envrc",
      "Library/Application Support/orca/important.txt",
    ]) {
      const file = join(root, path);
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(file, "sensitive");
      const item = await action("side", path);
      assert.equal(item.reason, "private");
      assert.doesNotMatch(JSON.stringify(item), /sensitive/);
    }
    await symlink(".env.local", join(root, "alias.txt"));
    await link(join(root, ".env.local"), join(root, "link.txt"));
    await writeFile(join(root, "hidden.txt"), "-----BEGIN " + "OPENSSH PRIVATE KEY-----");
    for (const path of ["alias.txt", "link.txt", "hidden.txt"])
      assert.equal((await action("side", path)).reason, "private");
    assert.ok(calls.every(([command]) => command === "worktree"));
  }));

test("side preview rejects stale sessions, unsupported inputs and directories before reading", () =>
  fixture(async ({ action, page, calls }) => {
    await assert.rejects(action("side", "a b.md", AbortSignal.abort()), /cancelled/);
    await assert.rejects(action("side", "https://example.org"), /invalid_params/);
    page.epoch = "changed";
    await assert.rejects(action("side", "a b.md"), /conflict/);
    assert.equal(calls.length, 0);
    page.epoch = "a";
    await assert.rejects(action("side", "."), /file_missing/);
    await assert.rejects(action("side", "missing.txt"), /file_missing/);
  }));

function editFixture(run, mode) {
  return fixture(async ({ root, grid, scope, calls, page, result, agents }) => {
    const href = "a%20b.md#L2";
    const path = join(root, "a b.md");
    const read = (url = href, panel = "panel-one") =>
      grid.openFile({ id, scope, href: url, destination: "side" }, undefined, panel);
    const chunk = (revision, text, options = {}, panel = "panel-one", signal) => {
      const bytes = Buffer.from(text);
      return grid.saveFile(
        {
          id,
          scope,
          href,
          revision,
          nonce: randomUUID(),
          offset: 0,
          size: bytes.length,
          content: bytes.toString("base64"),
          ...options,
        },
        signal,
        panel,
      );
    };
    result.write = async ({ content }) => {
      await writeFile(path, content);
      return { ok: true };
    };
    const writes = () => calls.filter(([name]) => name === "write").map(([, args]) => args);
    await run({ read, chunk, path, root, writes, page, result, agents });
  }, mode);
}

test("edits use Orca's disk precondition, preserve BOM and CRLF and refresh the exact revision", () =>
  editFixture(async ({ path, read, chunk, writes }) => {
    await writeFile(path, "\uFEFF# 제목\r\n\r\n📝\r\n");
    const first = await read();
    assert.equal(first.text, "# 제목\r\n\r\n📝\r\n");
    assert.match(first.revision, /^[a-f0-9]{64}$/);
    assert.equal(first.contentHash, createHash("sha256").update("# 제목\n\n📝\n").digest("hex"));
    assert.equal(first.disk, undefined);
    const saved = await chunk(first.revision, "새\n내용\n");
    assert.equal(saved.received, Buffer.byteLength("새\n내용\n"));
    assert.notEqual(saved.revision, first.revision);
    assert.equal(saved.revision, (await read()).revision);
    assert.equal(saved.contentHash, createHash("sha256").update("새\n내용\n").digest("hex"));
    assert.deepEqual(writes(), [
      {
        worktree: "identity:wt2:local:checkout",
        relativePath: "a b.md",
        content: "\uFEFF새\r\n내용\r\n",
        expectedExecutionHostId: "local",
        diskPrecondition: { expectedSignature: "9830e39f-9363ec49-d", requireLosslessUtf8: true },
      },
    ]);
    await assert.rejects(chunk(first.revision, "stale"), { code: "conflict" });
    const cleared = await chunk(saved.revision, "");
    assert.equal(cleared.received, 0);
    assert.equal(writes()[1].diskPrecondition.expectedSignature, "11ba6f99-d78b0f57-8");
    assert.equal(await readFile(path, "utf8"), "\uFEFF");
    assert.equal((await read()).text, "");
  }));

test("chunks are panel-bound, ordered and decoded once across UTF-8 boundaries", () =>
  editFixture(async ({ read, chunk, writes, path }) => {
    const { revision } = await read();
    const bytes = Buffer.from("a".repeat(36 * 1024 - 1) + "한글");
    const first = bytes.subarray(0, 36 * 1024),
      last = bytes.subarray(first.length);
    const key = { nonce: randomUUID(), size: bytes.length };
    const end = { ...key, offset: first.length };
    assert.deepEqual(await chunk(revision, first, key), { received: first.length });
    await assert.rejects(chunk(revision, last, end, "panel-two"), { code: "conflict" });
    await assert.rejects(chunk(revision, last, { ...end, offset: 2 }), { code: "conflict" });
    await assert.rejects(chunk(revision, last, { ...end, href: "other.md" }), { code: "conflict" });
    await assert.rejects(chunk(revision, first, key), { code: "conflict" });
    assert.equal(writes().length, 0);
    const final = await chunk(revision, last, end);
    assert.equal(final.received, bytes.length);
    assert.equal(writes()[0].worktree, "id:folder:group-folder");
    assert.deepEqual(await readFile(path), bytes);
    await assert.rejects(chunk(revision, last, end), { code: "conflict" });
    assert.equal(writes().length, 1);
  }, "folder"));

test("text revisions never authorize another URL, pane, session epoch or replacement inode", () =>
  editFixture(async ({ read, chunk, writes, path, page, agents }) => {
    const { revision } = await read();
    assert.notEqual((await read("a%20b.md")).revision, revision);
    await assert.rejects(chunk(revision, "new", {}, "panel-two"), { code: "conflict" });
    await assert.rejects(chunk(revision, "new", { href: "a%20b.md" }), { code: "conflict" });
    await assert.rejects(chunk(revision, "new", { href: "../outside.md" }), {
      code: "not_permitted",
    });
    page.epoch = "new";
    await assert.rejects(chunk(revision, "new"), { code: "conflict" });
    page.epoch = "a";
    agents[0].hostId = "ssh:example";
    await assert.rejects(chunk(revision, "new"), { code: "not_permitted" });
    agents[0].hostId = "local";
    await writeFile(path, "changed");
    await assert.rejects(chunk(revision, "new"), { code: "conflict" });
    await unlink(path);
    await assert.rejects(chunk(revision, "new"), { code: "conflict" });
    await writeFile(path, "sample");
    await assert.rejects(chunk(revision, "new"), { code: "conflict" });
    assert.equal(writes().length, 0);
  }));

test("mixed line endings, private files, symlinks and read-only files receive no edit grant", () =>
  editFixture(async ({ read, chunk, writes, path, root }) => {
    const { revision } = await read();
    for (const [name, data] of [
      [".env", "private"],
      ["one.md", "a\rb"],
      ["two.md", "a\r\nb\n"],
      ["binary.bin", "\0"],
      ["readonly.txt", "x"],
    ]) {
      await writeFile(join(root, name), data, { mode: name === "readonly.txt" ? 0o400 : 0o600 });
      assert.equal((await read(name)).revision, undefined);
      await assert.rejects(chunk(revision, "new", { href: name }), { code: "not_permitted" });
    }
    await symlink(path, join(root, "alias.md"));
    assert.equal((await read("alias.md")).revision, undefined);
    await assert.rejects(chunk(revision, "new", { href: "alias.md" }), { code: "not_permitted" });
    await link(path, join(root, "hard.md"));
    await assert.rejects(chunk(revision, "new"), { code: "not_permitted" });
    assert.equal(writes().length, 0);
  }));

test("malformed or cancelled saves and invalid UTF-8 cannot truncate original text", () =>
  editFixture(async ({ read, chunk, writes, path }) => {
    const { revision } = await read();
    for (const extra of [
      { content: "?" },
      { content: "" },
      { size: 1 },
      { revision: undefined },
      { href: 42 },
      { nonce: "abc" },
      { worktree: "active" },
    ])
      await assert.rejects(chunk(revision, "new", extra), { code: "invalid_params" });
    await assert.rejects(chunk(revision, "new", { size: 512 * 1024 + 1 }), { code: "too_large" });
    await assert.rejects(chunk(revision, "a".repeat(36 * 1024 + 1)), { code: "invalid_params" });
    await assert.rejects(chunk(revision, Buffer.from([255])), { code: "invalid_params" });
    await assert.rejects(chunk(revision, "\0"), { code: "not_permitted" });
    await assert.rejects(chunk(revision, "\ufeffnew"), { code: "invalid_params" });
    await assert.rejects(chunk(revision, "new\r\n"), { code: "invalid_params" });
    await assert.rejects(chunk(revision, "new", {}, undefined, AbortSignal.abort()), {
      code: "cancelled",
    });
    assert.equal(writes().length, 0);
    assert.equal(await readFile(path, "utf8"), "sample");
  }));

test("concurrent save and host disk conflict never fall back to an unconditional write", () =>
  editFixture(async ({ read, chunk, writes, path, result }) => {
    const { revision } = await read();
    let release, entered;
    const started = new Promise((resolve) => {
      entered = resolve;
    });
    result.write = () =>
      new Promise((resolve) => {
        release = resolve;
        entered();
      });
    const first = chunk(revision, "A");
    await started;
    await assert.rejects(chunk(revision, "B"), { code: "conflict" });
    release({ ok: false, diskConflict: "changed" });
    await assert.rejects(first, { code: "conflict" });
    result.write = async () => ({ ok: false });
    await assert.rejects(chunk(revision, "C"), { code: "action_failed" });
    result.write = async () => ({ ok: true });
    await assert.rejects(chunk(revision, "D"), { code: "conflict" });
    assert.equal(writes().length, 3);
    assert.equal(await readFile(path, "utf8"), "sample");
  }));

function localGit(root, ...args) {
  execFileSync(
    "/usr/bin/git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      ...args,
    ],
    {
      cwd: root,
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_ALLOW_PROTOCOL: "",
      },
      stdio: "pipe",
    },
  );
}

test("read Git HEAD for the selected workspace file, not index or current disk contents", () =>
  fixture(async ({ root, action, calls }) => {
    const get = () => action("head", "a b.md#L12");
    assert.deepEqual(await get(), { head: "unavailable" });
    localGit(root, "init", "-q", "-b", "main");
    assert.deepEqual(await get(), { head: "untracked", text: "" });
    const filename = join(root, "a b.md");
    await writeFile(filename, "\uFEFF# Original\r\n");
    localGit(root, "add", "--", "a b.md");
    localGit(root, "commit", "-qm", "Initial");
    await writeFile(filename, "Staged");
    localGit(root, "add", "--", "a b.md");
    await writeFile(filename, "Working copy");
    assert.deepEqual(await get(), { head: "tracked", text: "# Original\n" });
    localGit(root, "commit", "-qm", "Next");
    assert.deepEqual(await get(), { head: "tracked", text: "Staged" });
    assert.equal(await readFile(filename, "utf8"), "Working copy");
    const next = "other.txt";
    await writeFile(join(root, next), "new");
    assert.deepEqual(await action("head", next), { head: "untracked", text: "" });
    assert.ok(calls.every(([method]) => method === "worktree"));
  }));

test("Git preview handles literal paths in nested projects, refuses symlinks, private files and stale sessions", () =>
  fixture(async ({ root, action, page, base }) => {
    const sub = join(root, "nested");
    await mkdir(sub);
    localGit(sub, "init", "-q", "-b", "main");
    const name = "--다음 [문서]*.md";
    await writeFile(join(sub, name), "한글");
    await writeFile(join(sub, ".env.local"), "private");
    await writeFile(join(sub, "bytes"), Buffer.from([0, 1]));
    await writeFile(join(sub, "large"), Buffer.alloc(512 * 1024 + 1, 0x41));
    await writeFile(join(sub, "private.txt"), "-----BEGIN " + "PRIVATE KEY-----");
    localGit(sub, "add", "-f", "--", ".");
    localGit(sub, "commit", "-qm", "Initial");
    assert.deepEqual(await action("head", "nested/" + name), { head: "tracked", text: "한글" });
    for (const path of ["bytes", "private.txt", "large", ".env.local"]) {
      await writeFile(join(sub, path), "now text");
      assert.deepEqual(await action("head", "nested/" + path), { head: "unavailable" });
    }
    await symlink(join(sub, name), join(root, "alias"));
    assert.deepEqual(await action("head", "alias"), { head: "unavailable" });
    await assert.rejects(action("head", join(base, "other")), /file_outside/);
    page.epoch = "new";
    await assert.rejects(action("head", "nested/" + name), /conflict/);
  }, "folder"));

test("an explicit PDF open stays next to Grid and checks the PDF signature", () =>
  fixture(async ({ root, action, calls }) => {
    const path = join(root, "document.pdf");
    await writeFile(path, "<h1>not a PDF</h1>");
    await assert.rejects(action("browser", "document.pdf"), /file_unsupported/);
    await writeFile(path, "%PDF-1.7\n");
    assert.equal((await action("side", "document.pdf")).pdf, true);
    await action("browser", "document.pdf");
    assert.deepEqual(calls.at(-1), [
      "tab",
      "create",
      "--worktree",
      "id:folder:Grid",
      "--url=" + pathToFileURL(path).href,
      "--split",
      "right",
    ]);
  }));

test("Git comparisons respect the workspace root and accept only linked checkout metadata", () =>
  fixture(async ({ base, root, action }) => {
    const repository = join(base, "repo");
    await mkdir(repository);
    localGit(repository, "init", "-q", "-b", "main");
    await writeFile(join(repository, "a b.md"), "separate");
    localGit(repository, "add", "--", "a b.md");
    localGit(repository, "commit", "-qm", "Initial");
    await writeFile(join(root, ".git"), "gitdir: " + join(repository, ".git") + "\n");
    assert.deepEqual(await action("head", "a b.md"), { head: "unavailable" });
    await unlink(join(root, ".git"));
    await symlink(join(repository, ".git"), join(root, ".git"));
    assert.deepEqual(await action("head", "a b.md"), { head: "unavailable" });
    await unlink(join(root, ".git"));
    localGit(repository, "worktree", "add", "--detach", "-q", join(root, "linked"), "HEAD");
    assert.deepEqual(await action("head", "linked/a b.md"), { head: "tracked", text: "separate" });
    localGit(base, "init", "-q", "-b", "main");
    assert.deepEqual(await action("head", "a b.md"), { head: "unavailable" });
  }));
