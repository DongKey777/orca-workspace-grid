// Orca denies the async Clipboard API in isolated frames. Copy during the click itself.
export function copyText(text: string): boolean {
  let supplied = false;
  const write = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.clipboardData) return;
    event.clipboardData.clearData();
    event.clipboardData.setData("text/plain", text);
    supplied = true;
  };
  document.addEventListener("copy", write, true);
  try {
    return document.execCommand("copy") && supplied;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", write, true);
  }
}
