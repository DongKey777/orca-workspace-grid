import type { Entry } from "./transcript";

export function neighbor(index: number, count: number, direction: string) {
  if (count < 2) return index;
  const top = count < 4 ? count : count === 4 ? 2 : 3;
  const first = index < top;
  const offset = first ? 0 : top;
  const width = first ? top : count - top;
  const col = index - offset;
  if (direction === "ArrowLeft") return offset + ((col + width - 1) % width);
  if (direction === "ArrowRight") return offset + ((col + 1) % width);
  if (count === top || (direction === "ArrowUp") === first) return index;
  const other = first ? count - top : top;
  return (first ? top : 0) + Math.floor(((col + 0.5) * other) / width);
}

// Find overlapping rows when the CLI drops old entries from its 100-item window.
export function firstNew(previous: Entry[], next: Entry[]) {
  if (!previous.length || !next.length) return undefined;
  if (next[0].itemId && previous[0].itemId) {
    const ids = new Set(previous.map((v) => v.itemId));
    const index = next.findIndex((v) => !ids.has(v.itemId));
    return index < 0 ? undefined : index;
  }
  const prior = previous.map((v) => JSON.stringify(v)),
    incoming = next.map((v) => JSON.stringify(v));
  for (let n = Math.min(prior.length, incoming.length); n > 0; n--) {
    if (incoming[0] !== prior[prior.length - n]) continue;
    if (incoming.slice(0, n).every((v, i) => v === prior[prior.length - n + i]))
      return n === next.length ? undefined : n;
  }
  // A status change on an existing tool alone isn't a new message.
  const idx = next.findIndex((row, i) => row.kind !== "tool" && incoming[i] !== prior[i]);
  return idx < 0 ? undefined : idx;
}

export function dragTitle(
  handle: HTMLButtonElement,
  owner: HTMLElement,
  exchange: (target: number) => void,
) {
  let drag:
    | { pointer: number; x: number; y: number; target?: HTMLElement; started: boolean }
    | undefined;
  let ignoreClick = false;
  const clear = () => {
    drag?.target?.classList.remove("drag-over");
    owner.classList.remove("drag-origin");
    owner.parentElement?.classList.remove("dragging");
    drag = undefined;
  };
  handle.addEventListener("pointerdown", (e) => {
    ignoreClick = false;
    if (e.button !== 0 || !e.isPrimary || handle.disabled || owner.classList.contains("zoomed"))
      return;
    drag = { pointer: e.pointerId, x: e.clientX, y: e.clientY, started: false };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pointer) return;
    if (!drag.started && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.started = true;
    owner.classList.add("drag-origin");
    owner.parentElement?.classList.add("dragging");
    const to = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-slot]");
    if (to !== drag.target) {
      drag.target?.classList.remove("drag-over");
      drag.target = to && to !== owner ? to : undefined;
      drag.target?.classList.add("drag-over");
    }
  });
  handle.addEventListener("pointerup", (e) => {
    if (drag?.pointer !== e.pointerId) return;
    const target = drag.target;
    ignoreClick = drag.started;
    clear();
    if (target?.isConnected) exchange(Number(target.dataset.slot));
  });
  handle.addEventListener(
    "click",
    (e) => {
      if (ignoreClick && e.detail) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      ignoreClick = false;
    },
    true,
  );
  handle.addEventListener("lostpointercapture", clear);
  handle.addEventListener("pointercancel", clear);
  return clear;
}
