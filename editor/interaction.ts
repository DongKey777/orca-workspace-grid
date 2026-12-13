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

// A marker belongs to the missed journal row, not to its index in a sliding tail.
function received(row: Entry) {
  return row.role !== "user" || (row.recallable === false && !row.steering);
}

function grew(before: Entry, after: Entry) {
  return (
    (after.text?.length ?? 0) > (before.text?.length ?? 0) ||
    (after.output?.length ?? 0) > (before.output?.length ?? 0) ||
    (after.detail?.length ?? 0) > (before.detail?.length ?? 0) ||
    (after.images?.length ?? 0) > (before.images?.length ?? 0)
  );
}

export function firstNew(previous: Entry[], next: Entry[], missed?: number) {
  if (!previous.length || !next.length) return undefined;
  const anchor = missed === undefined ? undefined : previous[missed];
  const first = (at: number) => {
    const idx = next.findIndex((row, i) => i >= at && received(row));
    return idx < 0 ? undefined : idx;
  };
  if (next[0].itemId && previous[0].itemId) {
    if (anchor?.itemId) {
      const index = next.findIndex((row) => row.itemId === anchor.itemId);
      if (index >= 0) return index;
      if (anchor.sequence != null) {
        const at = next.findIndex(
          (row) => row.sequence != null && row.sequence >= anchor.sequence!,
        );
        if (at >= 0) return first(at);
      }
      return first(0);
    }
    const known = new Map(previous.map((row) => [row.itemId, row]));
    const end = previous.at(-1)?.sequence;
    const idx = next.findIndex((row) => {
      if (!received(row)) return false;
      const prior = known.get(row.itemId);
      if (prior) return grew(prior, row);
      return row.sequence == null || end == null || row.sequence >= end;
    });
    return idx < 0 ? undefined : idx;
  }
  const prior = previous.map((v) => JSON.stringify(v)),
    incoming = next.map((v) => JSON.stringify(v));
  for (let n = Math.min(prior.length, incoming.length); n > 0; n--) {
    if (incoming[0] !== prior[prior.length - n]) continue;
    if (incoming.slice(0, n).every((v, i) => v === prior[prior.length - n + i]))
      return first(missed === undefined ? n : Math.max(0, missed + n - prior.length));
  }
  if (anchor) return first(0);
  // A state-only transition on a running tool is not a new message.
  const idx = next.findIndex(
    (row, i) =>
      received(row) &&
      (row.kind !== "tool" ? incoming[i] !== prior[i] : !!previous[i] && grew(previous[i], row)),
  );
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
