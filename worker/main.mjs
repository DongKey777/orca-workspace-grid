import { createBackup } from "./backup.mjs";
import { createGrid } from "./grid.mjs";
import { callNative } from "./local.mjs";
import { runCLI, runLocalOrca } from "./cli.mjs";
import { createNavigation } from "./navigation.mjs";

let navigation;
export function deactivate() {
  navigation?.dispose();
  navigation = undefined;
}

export default async function activate(orca) {
  const cleanup = await Promise.allSettled([
    orca.secrets.delete("local-chat-v1"),
    orca.storage.delete("grid.live.remember"),
  ]);
  if (cleanup.some((result) => result.status === "rejected"))
    orca.log("이전 Grid 연결 정보를 삭제하지 못했어요. 다음 실행 때 다시 시도할게요.");

  createBackup(orca).register();
  navigation = createNavigation(orca);
  navigation.register();
  const grid = createGrid(
    runCLI,
    callNative,
    runLocalOrca,
    async () => {
      const context = await orca.host.call("workspace.readContext");
      return context?.workspaceId;
    },
    async (workspaceId) => orca.host.call("workspace.open", { workspaceId }),
  );
  for (const [name, handle] of Object.entries(grid)) {
    orca.panels.handle("grid." + name, (input, { signal, panel }) =>
      handle(input, signal, panel.id),
    );
  }
}
