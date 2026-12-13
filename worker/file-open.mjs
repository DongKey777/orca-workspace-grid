import { chatScope } from "./native-chat.mjs";
import { readSideFile } from "./side-file.mjs";
import { readGitHead } from "./git-head.mjs";
import { execFile } from "node:child_process";
import { realpath, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Orca only forwards its standard error codes. Keep path-free details in the message.
function refuse(code, message = code) {
  throw Object.assign(new Error(message), { code });
}
function check(signal) {
  if (signal?.aborted) refuse("cancelled");
}
const unsafe = /[\\\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const positive = (n) => Number.isSafeInteger(n) && n > 0;

export function parseFileLink(href, home = homedir()) {
  if (
    typeof href !== "string" ||
    !href ||
    href.length > 8192 ||
    href !== href.trim() ||
    unsafe.test(href)
  )
    refuse("invalid_params");

  // Do not let URL normalization erase a '..' before we can reject it.
  const raw = href.replace(/^file:\/\/(?=\/)/i, "");
  const mark = /(?:#L(\d+)(?:C(\d+))?(?:-L?(\d+))?|:(\d+)(?::(\d+))?)$/i.exec(raw);
  const encoded = mark ? raw.slice(0, mark.index) : raw;
  if (/[?#]|%2f/i.test(encoded)) refuse("invalid_params");
  let path;
  try {
    path = decodeURIComponent(encoded);
  } catch {
    refuse("invalid_params");
  }
  if (
    !path.trim() ||
    unsafe.test(path) ||
    path.includes(":") ||
    path.includes("//") ||
    path.endsWith("/") ||
    (path.startsWith("~") && !path.startsWith("~/"))
  )
    refuse("invalid_params");
  if (path.split("/").includes("..")) refuse("not_permitted", "file_outside");
  if (path.startsWith("~/")) path = join(home, path.slice(2));
  if (!mark) return { path };
  const line = Number(mark[1] ?? mark[4]);
  const column = Number(mark[2] ?? mark[5] ?? 1);
  const end = Number(mark[3] ?? line);
  if (!positive(line) || !positive(column) || !positive(end) || end < line)
    refuse("invalid_params");
  // Orca accepts one position. A range opens at its first line.
  return { path, line, ...(mark[2] || mark[5] ? { column } : {}) };
}

function selectorFor(worktree, id) {
  if (
    worktree?.id !== id ||
    typeof worktree.path !== "string" ||
    !isAbsolute(worktree.path) ||
    unsafe.test(worktree.path) ||
    (worktree.hostId != null && worktree.hostId !== "local") ||
    (worktree.identity && worktree.identity.executionHostId !== "local") ||
    worktree.runtimeOwnerEnvironmentId
  )
    refuse("not_permitted");
  if (id.startsWith("folder:")) return "id:" + id;
  // Folder projects may have several independent workspaces in one directory.
  const at = id.indexOf("::");
  const root = id.slice(at + 2).replace(/::workspace:[0-9a-f-]{36}$/, "");
  if (
    at < 1 ||
    !isAbsolute(root) ||
    resolve(root).normalize() !== resolve(worktree.path).normalize()
  )
    refuse("conflict");
  const { identity } = worktree;
  if (!identity) return "id:" + id;
  if (typeof identity.key !== "string" || !/^wt2:local:[A-Za-z0-9%_.~-]+$/.test(identity.key))
    refuse("not_permitted");
  return "identity:" + identity.key;
}

function inside(root, path) {
  const child = relative(root, path);
  return child !== ".." && !child.startsWith("../") && !isAbsolute(child);
}

// Default-app associations can run scripts. Only offer a small set of document
// and source types, and check the resolved file, not a symlink's label.
const documents = new Set([
  ".txt",
  ".md",
  ".mdx",
  ".markdown",
  ".rst",
  ".log",
  ".pdf",
  ".csv",
  ".tsv",
  ".json",
  ".jsonc",
  ".jsonl",
  ".xml",
  ".toml",
  ".yaml",
  ".yml",
  ".diff",
  ".patch",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".ts",
  ".tsx",
  ".java",
  ".kt",
  ".swift",
  ".go",
  ".rs",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
]);
const bundle =
  /\.(?:app|command|bundle|workflow|action|appex|plugin|scptd|xpc|framework|prefpane|pkg|kext|service|terminal|tool)\//i;

function fileError(error) {
  if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) refuse("action_failed", "file_missing");
  refuse("action_failed", "file_unavailable");
}

async function localFile(root, path) {
  const physical = await realpath(root).catch(fileError);
  const candidate = resolve(root, path);
  if (!inside(root, candidate) && !inside(physical, candidate))
    refuse("not_permitted", "file_outside");
  const file = await realpath(candidate).catch(fileError);
  if (!inside(physical, file) || /\/agent-session-attachments\//i.test(file))
    refuse("not_permitted", "file_outside");
  // Use the resolved relative name, so the CLI never follows a link supplied in chat.
  const name = relative(physical, file);
  if (name.includes(":")) refuse("invalid_params");
  return { name, file, root: physical, direct: candidate.normalize() === file.normalize() };
}

function launchMacFile(args, signal) {
  if (process.platform !== "darwin") refuse("unavailable");
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/open",
      args,
      {
        cwd: "/",
        env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
        shell: false,
        timeout: 12000,
        maxBuffer: 65536,
        signal,
      },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

// Internal only. The caller must first authorize this canonical path against
// the selected workspace or a stored attachment already granted to its panel.
export async function fileSystemAction(path, destination, signal, launch = launchMacFile) {
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    unsafe.test(path) ||
    !["info", "system", "finder"].includes(destination)
  )
    refuse("invalid_params");
  check(signal);
  if ((await realpath(path).catch(fileError)) !== path) refuse("not_permitted", "file_outside");
  const info = await lstat(path).catch(fileError);
  if (!info.isFile()) refuse("action_failed", "file_missing");
  check(signal);
  const extension = extname(path).toLowerCase();
  const inBundle = bundle.test(path);
  const system = !inBundle && !(info.mode & 0o111) && documents.has(extension);
  const html = !inBundle && (extension === ".html" || extension === ".htm");
  if (destination === "info") return { path, system, html };
  if (destination === "system" && !system) refuse("not_permitted", "file_unsupported");
  // Absolute paths never act as flags. Reveal only selects the file in its parent.
  try {
    await launch(destination === "finder" ? ["-R", path] : [path], signal);
  } catch {
    check(signal);
    // Child process errors contain local paths and stderr.
    refuse("action_failed", "file_unavailable");
  }
  return { opened: true };
}

// A changed document can belong to a different registered workspace. A
// containing workspace only determines routing; it never grants access itself.
async function changedOwner(path, cli, signal) {
  const list = await cli(["worktree", "list"], signal);
  const owners = (list?.worktrees ?? []).filter(
    (tree) =>
      typeof tree?.id === "string" &&
      tree.id &&
      !unsafe.test(tree.id) &&
      typeof tree.path === "string" &&
      isAbsolute(tree.path) &&
      !unsafe.test(tree.path) &&
      tree.hostId === "local" &&
      !tree.isArchived &&
      !tree.runtimeOwnerEnvironmentId &&
      inside(tree.path, path),
  );
  owners.sort(
    (a, b) =>
      b.path.length - a.path.length || a.id.length - b.id.length || a.id.localeCompare(b.id),
  );
  const owner = owners[0];
  if (!owner) refuse("not_permitted", "file_unregistered");
  check(signal);
  const { worktree } = await cli(["worktree", "show", "--worktree", "id:" + owner.id], signal);
  const selector = selectorFor(worktree, owner.id);
  if (worktree.isArchived || resolve(worktree.path).normalize() !== resolve(owner.path).normalize())
    refuse("conflict");
  const result = await localFile(worktree.path, path);
  if (!result.direct || bundle.test(result.file)) refuse("not_permitted", "file_outside");
  const stat = await lstat(result.file).catch(fileError);
  if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o111)
    refuse("not_permitted", "file_unsupported");
  return { ...result, selector, worktreeId: owner.id, external: true };
}

async function resolveChatFile(input, signal, targetFor, native, cli, caller, changes) {
  const { id, scope, href } = input;
  if (input.fromChange !== undefined && input.fromChange !== true) refuse("invalid_params");
  check(signal);
  if (typeof scope !== "string" || !/^[a-f0-9]{64}$/.test(scope)) refuse("invalid_params");
  const { path, line, column } = parseFileLink(href);
  const target = await targetFor(id, signal, true);
  const worktreeId = target?.worktreeId;
  if (!native || !cli || typeof worktreeId !== "string" || !worktreeId || unsafe.test(worktreeId))
    refuse("not_permitted");
  const { runtimeId, sessionId } = target;
  const history = await native(
    runtimeId,
    "agentSession.history",
    { sessionId, direction: "tail", limit: 1 },
    signal,
  );
  const page = history?.page;
  if (
    !history?.ok ||
    page?.sessionId !== sessionId ||
    typeof page.epoch !== "string" ||
    !page.epoch ||
    chatScope(target, page.epoch) !== scope
  )
    refuse("conflict");
  check(signal);
  const shown = await cli(["worktree", "show", "--worktree", "id:" + worktreeId], signal);
  const selector = selectorFor(shown?.worktree, worktreeId);
  check(signal);
  let local;
  try {
    local = await localFile(shown.worktree.path, path);
  } catch (error) {
    // Only a direct, exact change path can leave this root. Never retry a
    // workspace symlink, an encoded alias or a link from document content.
    if (
      error.message !== "file_outside" ||
      !isAbsolute(path) ||
      path !== href ||
      resolve(path) !== path ||
      inside(shown.worktree.path, path) ||
      !documents.has(extname(path).toLowerCase()) ||
      !(await changes?.verify(caller, input, target, signal))
    )
      throw error;
    check(signal);
    const owner = await changedOwner(path, cli, signal);
    check(signal);
    return { ...owner, runtimeId, line, column };
  }
  return { ...local, selector, runtimeId, line, column, worktreeId };
}

export async function readChatSide(input, signal, targetFor, native, cli, caller, changes) {
  const { file, name, direct, selector, runtimeId, line, column, root } = await resolveChatFile(
    input,
    signal,
    targetFor,
    native,
    cli,
    caller,
    changes,
  );
  if (unsafe.test(file)) refuse("invalid_params");
  const target = {
    path: file,
    relative: name,
    ...(line ? { line } : {}),
    ...(column ? { column } : {}),
  };
  const grant = direct &&
    typeof caller === "string" &&
    caller && [caller, input.id, input.scope, input.href, selector, runtimeId];
  const snapshot = await readSideFile(target, signal, grant).catch((error) => {
    check(signal);
    fileError(error);
  });
  check(signal);
  return { ...snapshot, selector, runtimeId, root, direct };
}

export async function openChatFile(
  input,
  signal,
  targetFor,
  native,
  cli,
  { gridWorkspace, launch = launchMacFile, caller, changes } = {},
) {
  const { destination = "editor" } = input;
  if (destination === "side" || destination === "head") {
    const { preview, root, direct } = await readChatSide(
      input,
      signal,
      targetFor,
      native,
      cli,
      caller,
      changes,
    );
    if (destination === "side") return preview;
    if (!direct || preview.kind !== "text") return { head: "unavailable" };
    return readGitHead(root, preview.path, signal);
  }
  if (!["editor", "system", "finder", "browser", "info"].includes(destination))
    refuse("invalid_params");
  const source = destination === "browser" ? await gridWorkspace?.() : undefined;
  const { name, file, selector, line, column, worktreeId, external } = await resolveChatFile(
    input,
    signal,
    targetFor,
    native,
    cli,
    caller,
    changes,
  );
  if (external) {
    // Info, Finder and browser launches must respect the same private file
    // checks as the side editor. Never execute scripts to produce a preview.
    const { preview } = await readSideFile({ path: file, relative: name }, signal).catch(fileError);
    if (preview.kind === "unsupported" && !preview.pdf) refuse("not_permitted", "file_unsupported");
    check(signal);
  }
  if (destination !== "browser" && destination !== "editor")
    return fileSystemAction(file, destination, signal, launch);
  const { html } = await fileSystemAction(file, "info", signal);
  if (destination === "browser") {
    let pdf = false;
    if (!html && !bundle.test(file) && /\.pdf$/i.test(file)) {
      const snapshot = await readSideFile({ path: file, relative: name }, signal).catch(fileError);
      pdf = snapshot.preview.pdf === true;
    }
    if ((!html && !pdf) || !source || typeof source !== "string")
      refuse("not_permitted", "file_unsupported");
    if (source !== (await gridWorkspace())) refuse("conflict");
    check(signal);
    // The chat owns the file, but its browser tab belongs beside the visible Grid.
    const workspace = source.startsWith("identity:") ? source : "id:" + source;
    const result = await cli(
      [
        "tab",
        "create",
        "--worktree",
        workspace,
        "--url=" + pathToFileURL(file).href,
        "--split",
        "right",
      ],
      signal,
    );
    if (typeof result?.browserPageId !== "string" || !result.browserPageId.trim())
      refuse("action_failed", "file_unavailable");
    return { opened: true };
  }
  // --path=value keeps even a filename starting with "--" in a single argument.
  const args = ["file", "open", "--worktree", selector, "--path=" + name, "--focus"];
  if (line) args.push("--line", String(line));
  if (column) args.push("--column", String(column));
  const result = await cli(args, signal);
  if (result?.opened !== true || result.worktree !== worktreeId || result.relativePath !== name)
    refuse("action_failed", "file_unavailable");
  return { opened: true };
}
