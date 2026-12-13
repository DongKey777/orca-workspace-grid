import { glyph } from "./glyph";
import { element as el } from "./markdown";

export type ImageRef = { key: string; alt?: string; width?: number; height?: number };
type ImageLoader = (ref: ImageRef, signal: AbortSignal) => Promise<string>;
let load: ImageLoader | undefined;

export function setImageLoader(loader: ImageLoader) {
  load = loader;
}

// The worker supplies bytes for an opaque key. Transcript text never becomes a URL.
function raster(source: string) {
  const type = /^data:image\/(png|jpeg|jpg|gif|webp|avif|bmp);base64,/i.exec(source);
  if (!type) return false;
  const head = atob(source.slice(type[0].length, type[0].length + 32));
  switch (type[1].toLowerCase()) {
    case "png":
      return head.startsWith("\x89PNG\r\n\x1a\n");
    case "jpeg":
    case "jpg":
      return head.startsWith("\xff\xd8\xff");
    case "gif":
      return /^GIF8[79]a/.test(head);
    case "webp":
      return head.startsWith("RIFF") && head.slice(8, 12) === "WEBP";
    case "avif":
      return /^ftypavi[fs]/.test(head.slice(4));
    case "bmp":
      return head.startsWith("BM");
  }
  return false;
}

function preview(opener: HTMLButtonElement) {
  const parent = opener.closest(".transcript") ?? opener.parentElement!;
  const images = Array.from(parent.querySelectorAll<HTMLImageElement>(".image-tile img"));
  let index = images.findIndex((img) => opener.contains(img));
  if (index < 0) return;
  const dialog = el("dialog", "image-viewer");
  const pane = el("div", "image-viewport");
  const picture = el("img");
  picture.draggable = false;
  pane.append(picture);
  const bar = el("div", "image-toolbar");
  const caption = el("span", "image-caption clip");
  caption.setAttribute("aria-live", "polite");
  const controls = el("div", "image-controls");
  const counter = el("span");
  function action(label: string, path: string, run: () => void) {
    const b = el("button");
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(glyph(path));
    b.onclick = run;
    controls.append(b);
    return b;
  }
  const prev = action("이전 이미지", "m15 6-6 6 6 6", () => show(index - 1));
  const next = action("다음 이미지", "m9 6 6 6-6 6", () => show(index + 1));
  controls.append(counter);
  prev.hidden = next.hidden = counter.hidden = images.length < 2;
  const magnifier = "M17 17l4 4M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0M7 10h6";
  const minus = action("축소", magnifier, () => zoom(scale / 1.25));
  const plus = action("확대", magnifier + "M10 7v6", () => zoom(scale * 1.25));
  const fit = action("화면에 맞추기", "M9 3H3v6m12-6h6v6M3 15v6h6m6 0h6v-6", () => zoom(1));
  const close = action("닫기", "M6 6l12 12M18 6 6 18", () => dialog.close());
  close.autofocus = true;
  bar.append(caption, controls);
  dialog.append(pane, bar);
  let scale = 1;
  function zoom(value: number) {
    const active = document.activeElement;
    const item = images[index];
    const ratio = Math.min(
      1,
      pane.clientWidth / item.naturalWidth,
      pane.clientHeight / item.naturalHeight,
    );
    const x = (pane.scrollLeft + pane.clientWidth / 2) / pane.scrollWidth;
    const y = (pane.scrollTop + pane.clientHeight / 2) / pane.scrollHeight;
    scale = Math.max(0.25, Math.min(16, value));
    picture.style.width = item.naturalWidth * ratio * scale + "px";
    picture.style.height = item.naturalHeight * ratio * scale + "px";
    picture.style.cursor = scale > 1 ? "grab" : "zoom-in";
    minus.disabled = scale <= 0.25;
    plus.disabled = scale >= 16;
    fit.disabled = scale === 1;
    if (active instanceof HTMLButtonElement && active.disabled && controls.contains(active))
      (fit.disabled ? plus : fit).focus({ preventScroll: true });
    pane.scrollLeft = (scale === 1 ? 0.5 : x) * pane.scrollWidth - pane.clientWidth / 2;
    pane.scrollTop = (scale === 1 ? 0.5 : y) * pane.scrollHeight - pane.clientHeight / 2;
  }
  function show(i: number) {
    if (!images[i]) return;
    index = i;
    const img = images[i];
    picture.src = img.src;
    picture.alt = img.alt;
    caption.textContent = img.alt;
    counter.textContent = i + 1 + " / " + images.length;
    dialog.setAttribute("aria-label", img.alt + " " + counter.textContent);
    const active = document.activeElement;
    prev.disabled = i === 0;
    next.disabled = i === images.length - 1;
    if (active === prev && prev.disabled) next.focus({ preventScroll: true });
    if (active === next && next.disabled) prev.focus({ preventScroll: true });
    zoom(1);
  }

  let drag: { id: number; x: number; y: number } | undefined;
  picture.onpointerdown = (e) => {
    if (e.button !== 0 || scale <= 1) return;
    picture.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX + pane.scrollLeft, y: e.clientY + pane.scrollTop };
  };
  picture.onpointermove = (e) => {
    if (drag?.id !== e.pointerId) return;
    pane.scrollTo(drag.x - e.clientX, drag.y - e.clientY);
  };
  picture.onlostpointercapture = () => {
    drag = undefined;
  };
  picture.ondblclick = () => zoom(scale === 1 ? 2 : 1);
  pane.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoom(scale * Math.exp(-Math.min(100, Math.max(-100, e.deltaY)) / 150));
    },
    { passive: false },
  );
  pane.onclick = (e) => {
    if (e.target === pane) dialog.close();
  };
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Escape") dialog.close();
    else if (e.altKey || e.metaKey || e.ctrlKey) return;
    else if (e.key === "ArrowLeft") show(index - 1);
    else if (e.key === "ArrowRight") show(index + 1);
    else if (e.key === "+" || e.key === "=") zoom(scale * 1.25);
    else if (e.key === "-") zoom(scale / 1.25);
    else if (e.key === "0") zoom(1);
    else return;
    e.preventDefault();
  };
  const size = new ResizeObserver(() => zoom(scale));
  dialog.onclose = () => {
    size.disconnect();
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
  show(index);
  size.observe(pane);
  return dialog;
}

function imageIssue(error: unknown) {
  const issue = error as { code?: string; message?: string };
  if (issue?.message === "image_unavailable") return "원본 읽기 실패";
  if (issue?.message === "image_interrupted") return "전송 중단";
  if (issue?.code === "too_large") return "크기 초과";
  if (issue?.code === "not_permitted") return "접근 제한";
  if (issue?.code === "rate_limited") return "요청 제한";
  if (issue?.code === "timeout") return "응답 지연";
  return "열기 실패";
}

type Tile = {
  button: HTMLButtonElement;
  ref: ImageRef;
  request?: AbortController;
  failure?: { text: string; until: number };
};
const tag = "workspace-grid-images";
const strips = new WeakMap<HTMLElement, Tile[]>();

function attach(strip: HTMLElement) {
  const tiles = strips.get(strip)!;
  let dialog: HTMLDialogElement | undefined;
  let disposed = false;
  function unload(tile: Tile) {
    tile.request?.abort();
    tile.request = undefined;
    const b = tile.button;
    b.disabled = true;
    b.onclick = null;
    b.replaceChildren();
    b.removeAttribute("aria-busy");
    b.removeAttribute("title");
    b.setAttribute("aria-label", tile.ref.alt || "이미지");
  }
  function showIssue(tile: Tile, reason: string) {
    const { button: b, ref } = tile;
    const label = ref.alt || "이미지";
    b.removeAttribute("aria-busy");
    b.disabled = false;
    b.title = label + " · " + reason + " · 다시 시도";
    b.setAttribute("aria-label", b.title);
    b.replaceChildren(
      el("span", "clip", label),
      el("span", "clip", reason),
      el("span", "image-retry", "다시 시도"),
    );
    b.onclick = () => {
      tile.failure = undefined;
      unload(tile);
      void read(tile);
    };
  }
  async function read(tile: Tile) {
    if (!load || disposed || !strip.isConnected || document.hidden || tile.request) return;
    // Re-entering the viewport repeatedly should not hammer a missing file.
    if (tile.failure && performance.now() < tile.failure.until)
      return showIssue(tile, tile.failure.text);
    tile.failure = undefined;
    const { button: b, ref } = tile;
    const request = (tile.request = new AbortController());
    const label = ref.alt || "이미지";
    b.disabled = true;
    b.setAttribute("aria-busy", "true");
    b.replaceChildren(
      glyph("M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M15 9h.01"),
      el("span", "clip", label),
    );
    try {
      const src = await load(ref, request.signal);
      if (request.signal.aborted) return;
      if (!raster(src)) throw Error("image format");
      const img = el("img");
      img.alt = label;
      img.draggable = false;
      img.decoding = "async";
      img.src = src;
      await img.decode();
      if (request.signal.aborted || !b.isConnected) return;
      b.replaceChildren(img);
      b.title = label;
      b.setAttribute("aria-label", "이미지 보기 · " + label);
      b.onclick = () => {
        const current = (dialog = preview(b));
        current?.addEventListener(
          "close",
          () => {
            if (dialog === current) dialog = undefined;
          },
          { once: true },
        );
      };
      b.dispatchEvent(new Event("grid-image-size", { bubbles: true }));
    } catch (error) {
      if (request.signal.aborted || !b.isConnected) return;
      tile.failure = { text: imageIssue(error), until: performance.now() + 15000 };
      return showIssue(tile, tile.failure.text);
    }
    b.removeAttribute("aria-busy");
    b.disabled = false;
  }
  const observer = new IntersectionObserver((entries) => {
    if (disposed) return;
    for (const entry of entries) {
      const tile = tiles.find((t) => t.button === entry.target);
      if (!tile) continue;
      if (entry.isIntersecting && !document.hidden) void read(tile);
      else unload(tile);
    }
  });
  function watch() {
    observer.disconnect();
    for (const tile of tiles) {
      if (document.hidden) unload(tile);
      else observer.observe(tile.button);
    }
  }
  document.addEventListener("visibilitychange", watch);
  watch();
  return () => {
    disposed = true;
    observer.disconnect();
    document.removeEventListener("visibilitychange", watch);
    tiles.forEach(unload);
    dialog?.close();
  };
}

export function imageStrip(refs: ImageRef[], role?: string): HTMLElement {
  // Transcript updates remove rows without a teardown callback.
  if (!customElements.get(tag))
    customElements.define(
      tag,
      class extends HTMLElement {
        release?: () => void;
        connectedCallback() {
          this.release = attach(this);
        }
        disconnectedCallback() {
          this.release?.();
          this.release = undefined;
        }
      },
    );
  const strip = document.createElement(tag);
  strip.className = "image-strip" + (role === "tool" ? " tool-images" : "");
  strips.set(
    strip,
    refs.map((ref) => {
      const button = el("button", "image-tile");
      button.type = "button";
      button.disabled = true;
      button.setAttribute("aria-label", ref.alt || "이미지");
      strip.append(button);
      return { ref, button };
    }),
  );
  return strip;
}

export const imagesCss = `
.image-strip{display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.image-strip:has(+ :not(:empty)){margin-bottom:8px}
.transcript .tool-images{margin-block:4px 0}
.image-strip .image-tile{flex:none;max-width:100%;width:80px;height:80px;border:1px solid var(--line);border-radius:8px;padding:0;overflow:hidden;background:var(--chat-canvas);color:var(--muted);cursor:zoom-in;flex-direction:column;gap:4px;font-size:12px}
.image-tile:enabled:hover{border-color:var(--orca-ring,var(--accent))}
.image-strip .image-tile:enabled:not(:has(img)){cursor:pointer}
.image-strip .image-tile:disabled{opacity:1;cursor:default}
.image-tile span{max-width:94%;line-height:16px}
.image-tile .image-retry{color:var(--fg);font-weight:500}
.image-tile img{width:100%;height:100%;object-fit:cover}
.image-viewer{position:fixed;margin:0;inset:0;width:100%;height:100%;max-width:none;max-height:none;border:0;padding:0;background:transparent;overflow:hidden;color:var(--fg)}
.image-viewer::backdrop{background:rgb(0 0 0 / 80%)}
.image-viewport{position:absolute;inset:0;display:flex;overflow:auto;overscroll-behavior:contain}
.image-viewport img{flex:none;margin:auto;user-select:none;touch-action:none}
.image-toolbar{pointer-events:none;position:absolute;inset:12px 12px auto;display:flex;flex-wrap:wrap;align-items:start;gap:8px}
.image-controls,.image-caption{pointer-events:auto;border:1px solid var(--line);border-radius:8px;background:var(--bg);box-shadow:0 1px 2px #0001}
.image-caption{margin-right:auto;padding:4px 8px;max-width:100%;font-size:14px}
.image-controls{display:flex;align-items:center;gap:2px;padding:2px;margin-left:auto;flex-wrap:wrap}
.image-controls button{width:30px;height:30px;padding:0}
.image-controls span{padding-inline:6px;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
`;
