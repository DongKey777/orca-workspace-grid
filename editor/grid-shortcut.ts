export function isGridShortcut(
  event: Pick<
    KeyboardEvent,
    "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "code" | "isComposing" | "keyCode"
  >,
) {
  return (
    event.metaKey &&
    event.altKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    event.code === "KeyG" &&
    !event.isComposing &&
    event.keyCode !== 229
  );
}

export function registerGridShortcut(onError: (message: string) => void) {
  let pending = false;
  document.addEventListener("keydown", async (event) => {
    if (
      !event.isTrusted ||
      event.defaultPrevented ||
      !isGridShortcut(event) ||
      document.hidden ||
      document.querySelector("dialog[open],.picker,.layout-menu,.session-options,.file-menu")
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || pending) return;
    pending = true;
    try {
      const { outcome } = await orca.plugin.request("grid.toggle", {}, { timeoutMs: 30000 });
      if (!["opened", "returned", "busy"].includes(outcome)) onError(outcome);
    } catch {
      if (!document.hidden) onError("Grid 전환을 확인할 수 없어요. 하단 Grid 버튼을 확인하세요.");
    } finally {
      pending = false;
    }
  });
}
