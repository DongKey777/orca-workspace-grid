import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { contents, maxBytes } from "./side-file.mjs";

const run = promisify(execFile);
const unavailable = { head: "unavailable" };
const untracked = { head: "untracked", text: "" };

async function marker(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) return;
    const data = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead >= data.length) return;
    const text = data.toString("utf8", 0, bytesRead).replace(/\r?\n$/, "");
    if (!/[\0\r\n]/.test(text)) return text;
  } finally {
    await handle.close();
  }
}

// A linked checkout points to Git metadata elsewhere. Require the reciprocal
// checkout pointer before looking up objects in a different directory.
async function linkedCheckout(dir) {
  const file = join(dir, ".git");
  const value = await marker(file);
  if (!value?.startsWith("gitdir: ")) return false;
  const meta = await realpath(resolve(dir, value.slice(8)));
  if (basename(dirname(meta)) !== "worktrees") return false;
  const back = await marker(join(meta, "gitdir"));
  return !!back && (await realpath(resolve(meta, back))) === file;
}

// A folder workspace may contain a Git checkout. Never discover a parent
// repository above the workspace or use a .git symlink.
async function repository(root, file) {
  let dir = dirname(file);
  while (true) {
    const entry = await lstat(join(dir, ".git")).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (entry)
      return entry.isDirectory() || (entry.isFile() && (await linkedCheckout(dir))) ? dir : null;
    if (dir === root || dirname(dir) === dir) return null;
    dir = dirname(dir);
  }
}

// Only Git plumbing, with literal pathspecs and the raw object by ID. This
// avoids external diff helpers, textconv, checkout filters and network fetches.
async function git(dir, args, signal, maxBuffer = 32768) {
  const { stdout } = await run(
    "/usr/bin/git",
    [
      "--no-pager",
      "--literal-pathspecs",
      "--no-replace-objects",
      "--git-dir=" + join(dir, ".git"),
      "--work-tree=" + dir,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.allow=never",
      ...args,
    ],
    {
      signal,
      cwd: dir,
      shell: false,
      timeout: 4000,
      encoding: "buffer",
      maxBuffer,
      env: {
        PATH: "/usr/bin:/bin",
        LC_ALL: "C",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_NO_LAZY_FETCH: "1",
        GIT_OPTIONAL_LOCKS: "0",
        GIT_ALLOW_PROTOCOL: "",
        GIT_TERMINAL_PROMPT: "0",
      },
    },
  );
  return stdout;
}

export async function readGitHead(root, path, signal) {
  try {
    if (!path.startsWith(root === "/" ? "/" : root + "/") || resolve(path) !== path)
      return unavailable;
    const dir = await repository(root, path);
    if (!dir) return unavailable;
    const file = relative(dir, path);
    const tree = await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD^{tree}"], signal).catch(
      (e) => {
        if (e.code !== 1) throw e;
        return null;
      },
    );
    if (!tree) {
      // An unborn branch has no previous content. A corrupt HEAD is not an empty tree.
      const branch = (await git(dir, ["symbolic-ref", "--quiet", "HEAD"], signal))
        .toString()
        .trim();
      if (!branch.startsWith("refs/heads/")) return unavailable;
      return await git(dir, ["show-ref", "--verify", "--quiet", branch], signal).then(
        () => unavailable,
        (e) => (e.code === 1 ? untracked : unavailable),
      );
    }
    const id = tree.toString().trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) return unavailable;
    const row = await git(dir, ["ls-tree", "-lz", "--full-tree", id, "--", file], signal);
    if (!row.length) return untracked;
    const entry = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64}) +(\d+)\t([^\0]+)\0$/.exec(
      row.toString(),
    );
    if (!entry || entry[3].normalize() !== file.normalize() || Number(entry[2]) > maxBytes)
      return unavailable;
    const raw = await git(dir, ["cat-file", "blob", entry[1]], signal, maxBytes);
    if (raw.length !== Number(entry[2])) return unavailable;
    const data = contents(raw);
    if (data.kind !== "text") return unavailable;
    const answer = { head: "tracked", text: data.text.replace(/\r\n?/g, "\n") };
    return Buffer.byteLength(JSON.stringify(answer)) < 850000 ? answer : unavailable;
  } catch {
    // Child process errors can include the full path and stderr.
    if (signal?.aborted) throw Object.assign(Error("cancelled"), { code: "cancelled" });
    return unavailable;
  }
}
