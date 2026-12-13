import { test, assert } from "orca/testing";
import { mkdtemp, mkdir, writeFile, readFile, symlink, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNavigation, launcher, ownKey } from "./navigation.mjs";

const folder = "/test/space/Grid",
  file = folder + "/Grid.workspace-grid";
function fixture() {
  const calls = [],
    saved = new Map();
  const previous = {
    id: "original",
    kind: "worktree",
    hostId: "local",
    path: "/user/work/project",
    projectId: "a",
  };
  const grid = {
    id: "grid-workspace",
    projectId: "grid-project",
    kind: "folder",
    hostId: null,
    path: folder,
  };
  const project = {
    id: "grid-project",
    kind: "folder",
    path: folder,
    hostId: "local",
    hidden: false,
  };
  const state = {
    active: previous.id,
    workspaces: [previous],
    projects: [],
    truncated: false,
    time: 0,
  };
  const orca = {
    commands: {
      register(id, handler) {
        assert.equal(id, "grid.toggle");
        state.command = handler;
      },
    },
    panels: {
      handle(id, handler) {
        assert.equal(id, "grid.toggle");
        state.panel = handler;
      },
    },
    storage: {
      get: async (key) => saved.get(key),
      set: async (key, v) => saved.set(key, v),
      delete: async (key) => saved.delete(key),
    },
    log: () => {},
    host: {
      async call(method, p) {
        if (method === "workspace.readContext")
          return state.active ? { workspaceId: state.active } : null;
        if (method === "workspace.list")
          return { workspaces: state.workspaces, truncated: state.truncated };
        if (method === "project.list")
          return { projects: state.projects, truncated: state.truncated };
        if (method === "statusBar.update") return { ok: true };
        calls.push([method, p]);
        if (method === "project.setHidden") {
          project.hidden = p.hidden;
          return { hidden: p.hidden };
        }
        if (method === "commands.run") {
          if (!state.blockBack) state.active = previous.id;
          return { ran: true };
        }
        if (method === "workspace.open") {
          state.active = p.workspaceId;
          return { opened: true };
        }
        throw Error("unexpected action");
      },
    },
  };
  const cli = async (args) => {
    calls.push(args);
    if (args[0] === "repo") {
      state.projects.push(project);
      state.workspaces.push(grid);
      if (state.switching) state.active = "other";
      return { repo: project };
    }
    if (!state.wrongOwner) state.active = grid.id;
    return { pluginKey: "local.workspace-grid", editorId: "workspace-grid", filePath: file };
  };
  const create = () =>
    createNavigation(orca, {
      cli,
      profile: "/test/profile",
      root: "/test/build",
      prepare: async () => ({ folder, file }),
      wait: async () => {},
      now: () => state.time,
    });
  return { create, state, grid, project, calls, saved };
}
test("first shortcut creates one private non-Git folder, hides only that project and coalesces double activation", async () => {
  const { create, state, calls, project, saved } = fixture();
  const nav = create();
  const command = nav.run();
  assert.equal(command, nav.run());
  assert.equal(await command, "opened");
  assert.equal(state.active, "grid-workspace");
  assert.deepEqual(calls, [
    ["repo", "add", "--path", folder, "--kind", "folder"],
    ["project.setHidden", { projectId: project.id, hostId: "local", hidden: true }],
    ["plugin", "open", "local.workspace-grid", "--editor", file],
  ]);
  assert.match([...saved.values()][0], /^[a-f0-9]{64}$/);
  assert.equal(await nav.run(), "busy");
  assert.equal(await create().run(), "returned");
  assert.equal(saved.size, 0);
  assert.equal(state.active, "original");
  assert.equal(await create().run(), "opened");
  assert.equal(calls.filter((x) => x[0] === "repo").length, 1);
});
test("a CLI response alone does not save an origin if the render window stayed elsewhere", async () => {
  const { state, create, saved } = fixture();
  state.wrongOwner = true;
  const nav = create();
  assert.match(await nav.run(), /확인하지 못/);
  assert.equal(saved.size, 0);
  nav.dispose();
});
test("a registered command and editor shortcut share one navigation owner and restore via history", async () => {
  const { create, state, saved, calls } = fixture();
  const nav = create();
  nav.register();
  const ctx = {
    signal: new AbortController().signal,
    panel: { surface: "editor", contributionId: "workspace-grid" },
  };
  await assert.rejects(state.panel({ path: "/another-dir" }, ctx), { code: "invalid_params" });
  await assert.rejects(state.panel({}, { ...ctx, panel: { surface: "panel" } }), {
    code: "invalid_params",
  });
  assert.equal(await state.command(undefined, ctx), null);
  assert.equal(state.active, "grid-workspace");
  assert.deepEqual(await state.panel({}, ctx), { outcome: "busy" });
  state.time += 450;
  assert.deepEqual(await state.panel({}, ctx), { outcome: "returned" });
  assert.equal(state.active, "original");
  assert.equal(saved.size, 0);
  assert.deepEqual(calls.at(-1), ["commands.run", { action: "worktree.history.back" }]);
  nav.dispose();
});
test("missing history never retries a navigation command automatically", async () => {
  const { create, state, grid, project, calls } = fixture();
  state.projects.push(project);
  state.workspaces.push(grid);
  state.active = grid.id;
  state.blockBack = true;
  const nav = create();
  assert.match(await nav.run(), /이전 작업/);
  assert.deepEqual(calls, [["commands.run", { action: "worktree.history.back" }]]);
  nav.dispose();
});
test("mismatched owners, duplicate roots, Git and truncated listings do not change a project", async () => {
  for (const scenario of ["git", "duplicate", "other", "unknown"]) {
    const { create, state, grid, project, calls } = fixture();
    state.projects = [project];
    state.workspaces.push(grid);
    if (scenario === "git") project.kind = "git";
    if (scenario === "duplicate") state.workspaces.push({ ...grid, id: "second" });
    if (scenario === "other") grid.projectId = "another";
    if (scenario === "unknown") state.truncated = true;
    const nav = create();
    assert.match(await nav.run(), /확인하지 못/);
    assert.deepEqual(calls, []);
    nav.dispose();
  }
});
test("cancellation and changed selection do not open the Grid over another workspace", async () => {
  const { create, state, calls } = fixture();
  const ctl = new AbortController();
  ctl.abort();
  const first = create();
  await first.run(ctl.signal);
  assert.equal(calls.length, 0);
  first.dispose();
  state.switching = true;
  const nav = create();
  assert.match(await nav.run(), /바뀌어/);
  assert.equal(calls.length, 1);
  nav.dispose();
});
test("development, installed and GitHub version keys bind to the executing plugin", () => {
  const hash = "a".repeat(64);
  assert.equal(ownKey("/dev/project", "/dev/home"), "local.workspace-grid");
  assert.equal(
    ownKey("/dev/home/plugins/publisher.workspace-grid/" + hash, "/dev/home"),
    "publisher.workspace-grid",
  );
  assert.equal(
    ownKey("/dev/home/plugins/other.plugin/" + hash, "/dev/home"),
    "local.workspace-grid",
  );
});
test("launcher is stable across updates, separate per profile and never overwrites a user's file", async () => {
  const home = await mkdtemp(join(tmpdir(), "orca-grid-"));
  try {
    await mkdir(join(home, "Library", "Application Support"), { recursive: true });
    const make = (profile = "/test/one") => launcher(home, profile, "local.workspace-grid");
    const first = await make();
    assert.deepEqual(await make(), first);
    assert.notEqual(first.folder, (await make("/test/two")).folder);
    assert.deepEqual(JSON.parse(await readFile(first.file, "utf8")).slots, [null, null, null]);
    await writeFile(first.file, "keep");
    await assert.rejects(make());
    assert.equal(await readFile(first.file, "utf8"), "keep");
    await unlink(first.file);
    const other = join(home, "unrelated");
    await writeFile(other, "other");
    await symlink(other, first.file);
    await assert.rejects(make());
    assert.equal(await readFile(other, "utf8"), "other");
    await unlink(first.file);
    await writeFile(join(first.folder, "mine"), "preserve");
    await assert.rejects(make());
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("a partial inventory may reuse a verified hidden folder, never create or hide a project", async () => {
  const { create, state, project, grid, calls } = fixture();
  project.hidden = true;
  state.projects.push(project);
  state.workspaces.push(grid);
  state.truncated = true;
  const nav = create();
  assert.equal(await nav.run(), "opened");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(0, 2), ["plugin", "open"]);
  nav.dispose();
});
