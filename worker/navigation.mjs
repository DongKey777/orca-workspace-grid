import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, lstat, open, readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, dirname, relative, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { runLocalOrca } from "./cli.mjs";

const command = "grid.toggle";
const label = "⊞ Grid";
const title = "Workspace Grid 열기 / 돌아가기 · ⌘⌥G";
const lastKey = "grid.navigation.origin.v1";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const normalize = (path) => resolve(path).normalize("NFC");
const same = (a, b) => typeof a === "string" && !!a && normalize(a) === normalize(b);

export function ownKey(root, profile) {
  const parts = relative(join(profile, "plugins"), root).split("/");
  if (
    parts.length === 2 &&
    /^[a-z0-9_-]+\.workspace-grid$/i.test(parts[0]) &&
    /^[a-f0-9]{64}$/i.test(parts[1])
  )
    return parts[0];
  return "local.workspace-grid";
}

const seed = '{"version":1,"slots":[null,null,null],"splits":{}}\n';
const filename = "Grid.workspace-grid";

export async function launcher(home, profile, key) {
  if (!profile || !isAbsolute(profile) || !isAbsolute(home)) fail("directory");
  const parent = await realpath(join(home, "Library", "Application Support"));
  let folder = parent;
  for (const leaf of [
    "Workspace Grid",
    hash(JSON.stringify([normalize(profile), key])).slice(0, 20),
    "Grid",
  ]) {
    folder = join(folder, leaf);
    try {
      await mkdir(folder, { mode: 0o700 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const dir = await lstat(folder);
    if (!dir.isDirectory() || dir.uid !== process.getuid() || dir.mode & 0o022) fail("directory");
  }
  const file = join(folder, filename);
  const files = await readdir(folder);
  if (files.some((name) => name !== filename && name !== ".DS_Store")) fail("directory");
  if (!files.includes(filename)) {
    const handle = await open(file, "wx", 0o600);
    try {
      await handle.writeFile(seed);
    } finally {
      await handle.close();
    }
  } else {
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      if (
        !info.isFile() ||
        info.uid !== process.getuid() ||
        info.nlink !== 1 ||
        info.size !== Buffer.byteLength(seed) ||
        (await handle.readFile("utf8")) !== seed
      )
        fail("directory");
    } finally {
      await handle.close();
    }
  }
  return { folder, file };
}

function only(list, folder) {
  const matches = list.filter(
    (w) => (w.hostId === "local" || w.hostId == null) && same(w.path, folder),
  );
  if (matches.length > 1 || matches.some((w) => w.kind !== "folder" || !w.id)) fail("identity");
  return matches[0];
}

const explanations = {
  directory: "Grid 전용 폴더나 시작 파일이 변경됐어요. 기존 파일은 그대로 뒀어요.",
  identity: "이 Mac의 Grid 전용 작업 공간을 확인하지 못했어요.",
  partial:
    "목록 일부가 빠져 Grid 전용 작업 공간을 확인하지 못했어요. 기존 프로젝트는 그대로 뒀어요.",
  moved: "작업 공간이 바뀌어 전환을 멈췄어요.",
  no_return: "이전 작업 공간이 없어요. 왼쪽에서 프로젝트를 선택하세요.",
  cancelled: "Grid 전환이 취소됐어요.",
};

export function createNavigation(
  orca,
  {
    cli = runLocalOrca,
    home = homedir(),
    profile = process.env.ORCA_USER_DATA_PATH,
    root = dirname(dirname(fileURLToPath(import.meta.url))),
    prepare = launcher,
    wait = delay,
    now = Date.now,
  } = {},
) {
  let pending,
    finished = -Infinity,
    last,
    timer;
  const key = () => ownKey(root, profile);
  async function active() {
    const current = await orca.host.call("workspace.readContext");
    if (current && !current.workspaceId) fail("identity");
    return current?.workspaceId ?? null;
  }
  async function inventory(folder) {
    const [projects, spaces] = await Promise.all([
      orca.host.call("project.list"),
      orca.host.call("workspace.list"),
    ]);

    const project = only(projects.projects, folder);
    const workspace = only(spaces.workspaces, folder);
    if (
      (projects.truncated || spaces.truncated) &&
      !(project?.hidden && workspace && workspace.projectId === project.id)
    )
      fail("partial");
    if (workspace && (!project || workspace.projectId !== project.id)) fail("identity");
    return { project, workspace, spaces: spaces.workspaces };
  }
  async function unchanged(id, signal) {
    if (signal?.aborted) fail("cancelled");
    if ((await active()) !== id) fail("moved");
    if (signal?.aborted) fail("cancelled");
  }
  async function leave(origin, spaces, signal) {
    const prior = last || (await orca.storage.get(lastKey));
    const target = spaces.find((x) => x.id !== origin && hash(x.id) === prior);
    await unchanged(origin, signal);
    if (!last && target) {
      await orca.host.call("workspace.open", { workspaceId: target.id });
    } else {
      await orca.host.call("commands.run", { action: "worktree.history.back" });
    }
    for (const ms of [100, 200, 400, 650]) {
      await wait(ms);
      const next = await active();
      if (next && next !== origin) {
        last = undefined;
        await orca.storage.delete(lastKey);
        return "returned";
      }
    }
    last = undefined;
    fail("no_return");
  }
  async function toggle(signal) {
    if (!profile || !isAbsolute(profile)) fail("directory");
    const pluginKey = key();
    const [origin, { folder, file }] = await Promise.all([
      active(),
      prepare(home, profile, pluginKey),
    ]);
    let state = await inventory(folder);
    if (state.workspace && origin === state.workspace.id)
      return leave(origin, state.spaces, signal);
    if (!state.project) {
      await unchanged(origin, signal);
      const { repo } = await cli(["repo", "add", "--path", folder, "--kind", "folder"], signal);
      if (!repo?.id || repo.kind !== "folder" || !same(repo.path, folder)) fail("identity");
      for (const ms of [0, 120, 300, 650]) {
        if (ms) await wait(ms);
        state = await inventory(folder);
        if (state.project && state.workspace) break;
      }
      if (state.project?.id !== repo.id || !state.workspace) fail("identity");
    }
    if (!state.workspace) fail("identity");
    if (!state.project.hidden) {
      await unchanged(origin, signal);
      await orca.host.call("project.setHidden", {
        projectId: state.project.id,
        hostId: "local",
        hidden: true,
      });
    }
    await unchanged(origin, signal);
    const result = await cli(["plugin", "open", pluginKey, "--editor", file], signal);
    if (
      result.pluginKey !== pluginKey ||
      result.editorId !== "workspace-grid" ||
      !same(result.filePath, file)
    )
      fail("identity");
    let confirmed = false;
    for (const ms of [0, 100, 200, 400, 650]) {
      if (ms) await wait(ms);
      const next = await active();
      if (next === state.workspace.id) {
        confirmed = true;
        break;
      }
      if (next && next !== origin) fail("moved");
    }
    if (!confirmed) fail("identity");
    last = origin ? hash(origin) : undefined;
    if (last) await orca.storage.set(lastKey, last);
    else await orca.storage.delete(lastKey);
    return "opened";
  }
  async function status(tone, tooltip) {
    try {
      await orca.host.call("statusBar.update", { id: "grid", tone, tooltip, text: label });
    } catch {}
  }
  function run(signal) {
    if (pending) return pending;
    if (now() - finished < 350) return Promise.resolve("busy");
    clearTimeout(timer);
    pending = toggle(signal)
      .then(async (result) => {
        await status("neutral", title);
        return result;
      })
      .catch(async (error) => {
        const message =
          explanations[error?.code] ||
          "Grid를 열지 못했어요. Orca의 플러그인 권한과 작업 공간을 확인하세요.";
        await status("warning", message);
        orca.log("Grid: " + message);
        timer = setTimeout(() => void status("neutral", title), 10000);
        timer.unref?.();
        return message;
      })
      .finally(() => {
        pending = undefined;
        finished = now();
      });
    return pending;
  }
  function register() {
    orca.commands.register(command, async (_args, { signal }) => {
      const outcome = await run(signal);
      return ["returned", "opened", "busy"].includes(outcome) ? null : outcome;
    });
    orca.panels.handle("grid.toggle", async (input, { panel, signal }) => {
      if (
        panel.surface !== "editor" ||
        panel.contributionId !== "workspace-grid" ||
        !input ||
        Object.keys(input).length
      )
        fail("invalid_params");
      const outcome = await run(signal);
      return { outcome };
    });
  }
  return { run, register, dispose: () => clearTimeout(timer) };
}
