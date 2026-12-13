// Boundaries in percent, left to right per row, then one shared horizontal boundary.
const columns: number[][] = [[], [1], [2], [3], [2, 2], [3, 2], [3, 3]];
const floor = 15;
const epsilon = 1e-8;

function boundaries(count: number) {
  const rows = columns[count] ?? [];
  const cuts = rows.flatMap((width, row) =>
    Array.from({ length: width - 1 }, (_, i) => ({
      row,
      width,
      initial: ((i + 1) * 100) / width,
      first: i === 0,
      last: i + 2 === width,
    })),
  );
  if (rows.length === 2) {
    cuts.push({ row: -1, width: 2, first: true, last: true, initial: 50 });
  }
  return cuts;
}

export function validSplits(count: number, input: unknown): number[] {
  const cuts = boundaries(count);
  if (
    !Array.isArray(input) ||
    input.length !== cuts.length ||
    !cuts.every(
      ({ first }, i) =>
        Number.isFinite(input[i]) &&
        input[i] >= floor - epsilon &&
        input[i] <= 100 - floor + epsilon &&
        (first || input[i] - input[i - 1] >= floor - epsilon),
    )
  ) {
    return cuts.map((cut) => cut.initial);
  }
  return [...input];
}

function clamp(n: number, low: number, high: number) {
  return Math.max(low, Math.min(n, high));
}

export function layoutGrid(
  root: HTMLElement,
  cells: HTMLElement[],
  splits: number[],
  commit: (cuts: number[]) => void,
): () => void {
  const rows = columns[cells.length];
  if (!rows?.length) return () => {};
  const cuts = boundaries(cells.length);
  let saved = validSplits(cells.length, splits);
  let drag: { id: number; index: number; offset: number; at: number | null } | null = null;
  let frame = 0;
  const handles = cuts.map(({ row }, i) => {
    const horizontal = row === -1;
    const h = root.ownerDocument.createElement("div");
    h.dataset.gridDivider = String(i + 1);
    h.tabIndex = 0;
    h.setAttribute("role", "separator");
    h.setAttribute(
      "aria-label",
      horizontal ? "행 높이 조절" : `${row + 1}행 분할 너비 조절 ${i + 1}`,
    );
    h.setAttribute("aria-orientation", horizontal ? "horizontal" : "vertical");
    h.title = "드래그 또는 방향키로 조절 · 더블클릭으로 초기화";
    h.style.cssText =
      `position:absolute;z-index:5;touch-action:none;user-select:none;display:grid;place-items:center;outline:none;cursor:${horizontal ? "row" : "col"}-resize;` +
      (horizontal
        ? "height:8px;left:0;width:100%;transform:translateY(-50%)"
        : "width:8px;transform:translateX(-50%)");
    const line = root.ownerDocument.createElement("span");
    line.style.cssText =
      "pointer-events:none;" + (horizontal ? "height:1px;width:100%" : "width:1px;height:100%");
    h.append(line);
    function highlight() {
      const lit = h.matches(":hover, :focus-visible") || drag?.index === i;
      h.style.background = lit ? "var(--hover)" : "transparent";
      line.style.background = lit ? "var(--accent)" : "var(--line)";
    }
    h.onpointerenter = h.onpointerleave = h.onfocus = h.onblur = highlight;
    const axis = (e: PointerEvent) => (horizontal ? e.clientY : e.clientX);
    h.onpointerdown = (e) => {
      if (drag || e.button !== 0) return;
      e.preventDefault();
      h.setPointerCapture(e.pointerId);
      const rect = h.getBoundingClientRect();
      drag = {
        index: i,
        id: e.pointerId,
        at: null,
        offset: axis(e) - (horizontal ? rect.top + rect.height / 2 : rect.left + rect.width / 2),
      };
      highlight();
    };
    h.onpointermove = (e) => {
      if (drag?.id !== e.pointerId || drag.index !== i) return;
      const rect = root.getBoundingClientRect();
      const extent = horizontal ? rect.height : rect.width;
      if (!extent) return;
      drag.at = ((axis(e) - drag.offset - (horizontal ? rect.top : rect.left)) / extent) * 100;
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          paint();
        });
    };
    function finish(e: PointerEvent, keep: boolean) {
      if (drag?.id !== e.pointerId || drag.index !== i) return;
      const { at } = drag;
      drag = null;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      highlight();
      if (keep && at !== null) save(i, at);
      else paint();
    }
    h.onpointerup = (e) => finish(e, true);
    h.onlostpointercapture = h.onpointercancel = (e) => finish(e, false);
    h.ondblclick = () => {
      if (!drag) save(i, cuts[i].initial);
    };
    h.onkeydown = (e) => {
      if (drag) return;
      const keys = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
      if (!keys.includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      save(i, geometry().values[i] + (e.key === keys[0] ? -2 : 2));
    };
    root.append(h);
    highlight();
    return h;
  });

  function geometry() {
    const xMin = Math.max(floor, 24000 / root.clientWidth);
    const yMin = Math.max(floor, 18000 / root.clientHeight);
    const values = [...saved];
    const minima = cuts.map((c) => Math.min(c.row === -1 ? yMin : xMin, 100 / c.width));
    cuts.forEach((cut, i) => {
      const left = cut.first ? 0 : values[i - 1];
      const remaining = cut.last ? 1 : 2;
      values[i] = clamp(values[i], left + minima[i], 100 - remaining * minima[i]);
    });
    const ranges = cuts.map((cut, i) => ({
      min: (cut.first ? 0 : values[i - 1]) + minima[i],
      max: (cut.last ? 100 : values[i + 1]) - minima[i],
    }));
    return { values, ranges };
  }

  function save(i: number, at: number) {
    const { values, ranges } = geometry();
    const next = clamp(at, ranges[i].min, ranges[i].max);
    if (Math.abs(next - values[i]) <= epsilon) {
      paint();
      return;
    }
    values[i] = next;
    saved = saved.map((value, j) => (cuts[i].row === cuts[j].row ? values[j] : value));
    paint();
    commit([...saved]);
  }

  function paint() {
    const { values, ranges } = geometry();
    if (drag && drag.at !== null) {
      const { min, max } = ranges[drag.index];
      values[drag.index] = clamp(drag.at, min, max);
    }
    const y = rows.length === 1 ? 100 : values[values.length - 1];
    let k = 0;
    let cell = 0;
    rows.forEach((width, row) => {
      let left = 0;
      for (let col = 0; col < width; col++) {
        const right = col === width - 1 ? 100 : values[k++];
        Object.assign(cells[cell++].style, {
          position: "absolute",
          left: left + "%",
          top: (row ? y : 0) + "%",
          width: right - left + "%",
          height: (row ? 100 - y : y) + "%",
        });
        left = right;
      }
    });
    handles.forEach((h, i) => {
      const { row } = cuts[i];
      if (row === -1) h.style.top = y + "%";
      else
        Object.assign(h.style, {
          left: values[i] + "%",
          top: (row ? y : 0) + "%",
          height: (row ? 100 - y : y) + "%",
        });
      h.setAttribute("aria-valuemin", String(Math.round(ranges[i].min)));
      h.setAttribute("aria-valuemax", String(Math.round(ranges[i].max)));
      h.setAttribute("aria-valuenow", String(Math.round(values[i])));
    });
  }

  paint();
  const observer = new ResizeObserver(paint);
  observer.observe(root);
  return () => {
    drag = null;
    if (frame) cancelAnimationFrame(frame);
    observer.disconnect();
    for (const h of handles) h.remove();
  };
}
