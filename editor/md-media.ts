import { fileHref, openFileError } from "./file-links";

type Chat = { id: string; scope?: string };
const owners = new WeakMap<HTMLElement, Chat>();

export function setMarkdownContext(container: HTMLElement, chat?: Chat) {
  if (chat) owners.set(container, chat);
  else owners.delete(container);
}

// Large pasted documents can hold thousands of tiny formulas. Preserve any
// overflow as plain source instead of blocking all chat panes on rendering.
const rendered = new WeakMap<Element, { math: number; diagram: number }>();
function canRender(node: HTMLElement, kind: "math" | "diagram") {
  if (!node.isConnected) return false;
  const container = node.closest(".prose,.ask-title,.request-body") ?? node;
  const count = rendered.get(container) ?? { math: 0, diagram: 0 };
  rendered.set(container, count);
  return ++count[kind] <= (kind === "math" ? 160 : 12);
}

const pendingLayout = new WeakSet<Element>();
function resized(node: HTMLElement) {
  const frame = node.closest(".transcript");
  if (!frame || pendingLayout.has(frame)) return;
  pendingLayout.add(frame);
  requestAnimationFrame(() => {
    pendingLayout.delete(frame);
    if (frame.isConnected) frame.dispatchEvent(new Event("grid-image-size"));
  });
}

// Keep file and document navigation in the owning cell. Only a deliberate
// first click asks its worker for a local raster. No Markdown URL becomes a src.
export function imageReference(button: HTMLButtonElement, href: string) {
  button.dataset.markdownImage = "";
  if (!/\.(?:png|jpe?g|gif|webp|bmp|ico)$/i.test(href) || !fileHref(href, "link")) return;
  button.title = "이미지 보기 · " + href;
  button.setAttribute("aria-label", button.title);
  button.onclick = async (event) => {
    if (!event.isTrusted || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey)
      return;
    const container = button.closest<HTMLElement>(".transcript");
    const owner = container && owners.get(container);
    if (!owner?.scope || !container) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.hasAttribute("aria-busy")) return;
    const { id, scope } = owner;
    const current = () =>
      button.isConnected &&
      container.contains(button) &&
      owners.get(container)?.id === id &&
      owners.get(container)?.scope === scope;
    button.setAttribute("aria-busy", "true");
    try {
      const result = await orca.plugin.request("grid.openFile", {
        id,
        scope,
        href,
        destination: "side",
      });
      if (!current()) return;
      if (!("kind" in result) || result.kind !== "image") throw Error("unsupported");
      const image = document.createElement("img");
      image.alt = button.textContent || href.split("/").pop() || "이미지";
      image.src = "data:" + result.mime + ";base64," + result.content;
      await image.decode();
      if (!current()) return;
      button.replaceChildren(image);
      button.classList.add("md-picture");
      button.title = "파일 열기 · " + href;
      button.setAttribute("aria-label", button.title);
      button.onclick = null;
    } catch (error) {
      if (!current()) return;
      button.title = (error as { code?: string })?.code
        ? openFileError(error)
        : "이 이미지를 미리 볼 수 없어요.";
      button.setAttribute("aria-label", button.title);
      button.append(" · 미리보기 불가");
      button.onclick = null;
    } finally {
      button.removeAttribute("aria-busy");
      if (current()) resized(button);
    }
  };
}

export function formulaBody(raw: string) {
  const bracket = raw.startsWith("\\[");
  const amount = raw.startsWith("$") && !raw.startsWith("$$");
  const length = amount ? 1 : 2;
  const value = raw.slice(length, -length).trim();
  if (
    !value ||
    value.length > 8192 ||
    (bracket && /^[\d\s,]+$/.test(value)) ||
    /\\(?:href|url|includegraphics|html(?:Class|Id|Style|Data))\b/.test(value)
  )
    return;
  // Two prices separated by prose, and shell variables, must stay text.
  if (
    amount &&
    /^\d[\d.,]*[\s!):;?]/.test(value) &&
    (!/[\\^_]/.test(value) || /\b[a-z]{3,}\b/i.test(value.replace(/\\[a-z]+/gi, "")))
  )
    return;
  return value;
}

export function formula(raw: string, display = false): HTMLElement {
  const node = document.createElement(display ? "div" : "span");
  node.textContent = raw;
  const value = formulaBody(raw);
  if (!value) return node;
  node.className = display ? "md-formula md-display" : "md-formula";
  node.title = raw;
  void import("./md-math.mjs")
    .then(({ render }) => {
      if (!canRender(node, "math")) return;
      // Chromium supports MathML, so the formula needs neither a remote font nor a DOM HTML sink.
      const target = document.createElement("span");
      render(value, target, {
        trust: false,
        displayMode: display,
        strict: "ignore",
        throwOnError: true,
        maxSize: 20,
        maxExpand: 1000,
        output: "mathml",
      });
      const math = target.querySelector("math");
      if (!math) return;
      node.replaceChildren(math);
      resized(node);
    })
    .catch(() => {
      /* A malformed or partial formula stays readable as source. */
    });
  return node;
}

const graphics = new Set([
  "svg",
  "title",
  "desc",
  "defs",
  "marker",
  "g",
  "line",
  "polyline",
  "polygon",
  "path",
  "rect",
  "text",
  "tspan",
  "ellipse",
  "circle",
  "linearGradient",
  "radialGradient",
  "stop",
  "pattern",
  "clipPath",
  "mask",
  "symbol",
  "use",
  "textPath",
]);

// Pele is configured without links or images. Restrict its output to SVG shapes,
// embedded in an inert image rather than in the editor's document.
export function diagramSource(svg: string) {
  if (svg.length > 2_000_000 || /<!doctype|<\?xml/i.test(svg)) throw Error("invalid diagram");
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  if (root.localName !== "svg") throw Error("invalid diagram");
  for (const node of doc.querySelectorAll("*")) {
    if (!graphics.has(node.localName) || node.namespaceURI !== "http://www.w3.org/2000/svg")
      throw Error("unsupported shape");
    for (const attr of [...node.attributes]) {
      const name = attr.localName.toLowerCase();
      const value = attr.value.replace(/url\(#[\w.-]+\)/gi, "");
      if (
        name.startsWith("on") ||
        name === "src" ||
        name === "base" ||
        (name === "href" && !/^#[\w.-]+$/.test(value)) ||
        (name !== "xmlns" && /(?:url\s*\(|@|\\|\/\*|javascript:|data:|https?:)/i.test(value))
      )
        node.removeAttributeNode(attr);
    }
  }
  const style = doc.createElementNS(root.namespaceURI, "style");
  style.textContent =
    "@media(prefers-color-scheme:dark){svg{--pele-bg:#202123;--pele-fg:#eee;--pele-muted:#bbb;--pele-line:#ccc;--pele-surface:#33363b;--pele-surface-alt:#454950;--pele-border:#888;--pele-accent:#89a3da}}";
  root.prepend(style);
  return (
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(new XMLSerializer().serializeToString(root))
  );
}

function expand(image: HTMLImageElement) {
  const dialog = document.createElement("dialog");
  dialog.className = "md-zoom";
  dialog.setAttribute("aria-label", "다이어그램 확대");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "닫기";
  close.onclick = () => dialog.close();
  dialog.onclick = (e) => {
    if (e.target === dialog) dialog.close();
  };
  dialog.onkeydown = (e) => e.stopPropagation();
  dialog.onclose = () => dialog.remove();
  dialog.append(close, image.cloneNode());
  document.body.append(dialog);
  dialog.showModal();
}

export async function diagram(
  section: HTMLElement,
  bar: HTMLElement,
  pre: HTMLElement,
  text: string,
) {
  if (!text.trim() || text.length > 50000) return;
  const engine = await import("./md-diagram.mjs");
  if (!canRender(section, "diagram")) return;
  let source: string;
  try {
    const output = engine.render(text, {
      links: false,
      images: false,
      fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, sans-serif",
      maxEdges: 500,
      limit: 50000,
      outputLimit: 2_000_000,
      idPrefix: "grid",
    });
    if (
      !(
        output.width > 0 &&
        output.height > 0 &&
        output.width <= 16384 &&
        output.height <= 16384 &&
        output.width * output.height <= 32 * 1024 * 1024
      )
    )
      return;
    source = diagramSource(output.svg);
  } finally {
    engine.forgetTextWidths();
  }
  const image = document.createElement("img");
  image.alt = "Mermaid 다이어그램";
  image.src = source;
  await image.decode();
  if (!section.isConnected) return;
  const picture = document.createElement("button");
  picture.className = "md-diagram";
  picture.type = "button";
  picture.title = "다이어그램 확대";
  picture.append(image);
  picture.onclick = (e) => {
    if (e.isTrusted) expand(image);
  };
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.textContent = "소스 보기";
  toggle.onclick = () => {
    picture.hidden = !picture.hidden;
    pre.hidden = !picture.hidden;
    toggle.textContent = picture.hidden ? "다이어그램 보기" : "소스 보기";
    resized(section);
  };
  pre.hidden = true;
  bar.insertBefore(toggle, bar.lastChild);
  section.append(picture);
  resized(section);
}

export const markdownCss = `
.transcript button.md-picture{display:block;max-width:100%;margin:6px 0;overflow:hidden;cursor:zoom-in}
.md-picture img{display:block;max-height:min(370px,50vh);max-width:100%;object-fit:contain}
.transcript [data-markdown-image][aria-busy]{cursor:progress}
.md-formula{display:inline-block;vertical-align:middle;max-width:100%;overflow-x:auto;scrollbar-width:thin}
.md-formula math{font-size:1.11em}
.md-formula.md-display{display:block;padding:4px 0;margin:8px auto;text-align:center}
.transcript .md-bar>span:first-child{margin-right:auto}
.transcript .md-diagram{display:flex;width:100%;background:transparent;cursor:zoom-in;padding:8px}
.md-diagram img{display:block;max-width:100%;height:auto}
.md-zoom{width:calc(100vw - 40px);height:calc(100vh - 40px);padding:12px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--fg);overflow:auto}
.md-zoom::backdrop{background:#0008}
.md-zoom button{display:block;margin-left:auto}
.md-zoom img{display:block;width:100%;height:calc(100% - 28px);object-fit:contain}
`;
