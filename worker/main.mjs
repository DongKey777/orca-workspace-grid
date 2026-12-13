import { createBackup } from "./backup.mjs";
import { createGrid } from "./grid.mjs";
import { callNative } from "./local.mjs";
import { runCLI, runLocalOrca } from "./cli.mjs";
import { createLive } from "./stream.mjs";
import { createNavigation } from "./navigation.mjs";
let live;
let navigation;
export function deactivate() {
  navigation?.dispose();
  navigation = undefined;
  live?.dispose();
  live = undefined;
}

export default function activate(orca) {
  createBackup(orca).register();
  navigation = createNavigation(orca);
  navigation.register();
  live = createLive(orca);
  const grid = createGrid(
    runCLI,
    callNative,
    live,
    runLocalOrca,
    async () => {
      const context = await orca.host.call("workspace.readContext");
      return context?.workspaceId;
    },
    orca.storage,
    async (workspaceId) => orca.host.call("workspace.open", { workspaceId }),
  );
  orca.panels.handle("grid.visible", (input, { panel }) => live.show(input, panel.id));
  orca.panels.handle("grid.welcome", (input, { panel }) => live.welcome(input, panel.id));
  for (const name of [
    "list",
    "read",
    "older",
    "image",
    "preview",
    "attachmentAction",
    "send",
    "answer",
    "slash",
    "historyDetail",
    "find",
    "sessionAction",
    "wait",
    "queue",
    "upload",
    "sendFiles",
    "stream",
    "options",
    "reveal",
    "openFile",
    "saveFile",
    "stop",
  ]) {
    orca.panels.handle("grid." + name, (input, { signal, panel }) =>
      grid[name](input, signal, panel.id),
    );
  }
}
