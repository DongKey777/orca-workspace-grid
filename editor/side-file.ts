import { element as el, fileButton, markdown } from "./markdown";
import { fileHref } from "./file-links";
import { highlight } from "./syntax";

export type FileSource =
  | { id: string; scope: string; href: string }
  | { key: string; name: string };

export type SideFile = {
  path: string;
  relative: string;
  line?: number;
  column?: number;
} & (
  | { kind: "text"; text: string; revision?: string }
  | { kind: "image"; mime: string; content: string }
  | { kind: "unsupported"; reason: "private" | "large" | "binary" }
);

export async function loadSideFile(source: FileSource): Promise<SideFile> {
  if ("key" in source) {
    const { text } = await orca.plugin.request("grid.preview", { key: source.key });
    return { kind: "text", path: source.name, relative: source.name, text };
  }
  const page = await orca.plugin.request("grid.openFile", { ...source, destination: "side" });
  if (!("kind" in page)) throw Error("unavailable");
  return page;
}

export function fileName(source: FileSource) {
  if ("key" in source) return source.name;
  const leaf = source.href
    .split("/")
    .at(-1)!
    .replace(/(?:#L[\dLC-]+|:\d+(?::\d+)?)$/i, "");
  try {
    return decodeURIComponent(leaf);
  } catch {
    return leaf;
  }
}

export function documentLink(
  source: FileSource,
  relative: string,
  href: string,
): FileSource | undefined {
  if ("key" in source) return;
  if (/^(?:file:\/\/\/|\/|~\/)/i.test(href)) return { ...source, href };
  const dir = relative.split("/").slice(0, -1).map(encodeURIComponent);
  while (href.startsWith("../")) {
    if (!dir.length) return;
    dir.pop();
    href = href.slice(3);
  }
  if (!href || /^(?:\/|~|file:)/i.test(href) || !fileHref(href, "link")) return;
  return { ...source, href: [...dir, href].join("/") };
}

export function isMarkdown(path: string) {
  return /\.(?:md|markdown|mdown|mdx)$/i.test(path);
}

function sourceView(text: string, file: SideFile, jump: boolean) {
  const pre = el("pre", "side-source");
  const body = el("code");
  // One text node per token, rather than one DOM row per line in a large source file.
  const source = text.replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const numbers = el(
    "span",
    "side-numbers",
    Array.from({ length: lines.length }, (_, i) => i + 1).join("\n"),
  );
  numbers.setAttribute("aria-hidden", "true");
  highlight(body, source, file.relative.split(".").pop() ?? "");
  pre.append(numbers, body);
  if (file.line) {
    const row = Math.min(file.line, lines.length) - 1;
    const column = Math.min((file.column ?? 1) - 1, lines[row].length);
    const selected = el("span", "side-selected");
    selected.setAttribute("aria-hidden", "true");
    selected.style.top = row + "lh";
    selected.dataset.line = String(row + 1);
    selected.dataset.column = String(column + 1);
    pre.prepend(selected);
    requestAnimationFrame(() => {
      const viewport = pre.parentElement;
      if (!viewport || !pre.isConnected) return;
      if (jump) viewport.scrollTop = selected.offsetTop - viewport.clientHeight / 3;
      // Let the browser measure tabs, surrogate pairs and wide characters.
      let offset = lines.slice(0, row).join("\n").length + (row ? 1 : 0) + column;
      const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (offset > length) {
          offset -= length;
          continue;
        }
        const range = document.createRange();
        range.setStart(node, offset);
        range.collapse(true);
        const x = range.getBoundingClientRect().left - pre.getBoundingClientRect().left;
        if (x > 0) {
          const marker = el("span", "side-column");
          marker.style.left = x + "px";
          selected.append(marker);
          if (jump) viewport.scrollLeft = Math.max(0, x - viewport.clientWidth * 0.55);
        }
        break;
      }
    });
  }
  return pre;
}

const messages = {
  private: "이 파일은 Grid에서 미리 볼 수 없어요.",
  large: "파일이 커서 미리 볼 수 없어요.",
  binary: "미리보기를 지원하지 않는 파일 형식이에요.",
};

export function renderSideFile(
  file: SideFile,
  formatted: boolean,
  source: FileSource,
  jump: boolean,
  follow: (child: FileSource) => void,
) {
  if (file.kind === "unsupported") return el("div", "side-info", messages[file.reason]);
  if (file.kind === "image") {
    const image = el("img", "side-image");
    image.alt = file.relative;
    image.src = "data:" + file.mime + ";base64," + file.content;
    image.onerror = () => image.replaceWith(el("div", "side-info", "이미지를 표시할 수 없어요."));
    return image;
  }
  if (!file.text) return el("div", "side-info", "빈 파일입니다.");
  if (!formatted) return sourceView(file.text, file, jump);
  const prose = el("div", "prose side-markdown");
  markdown(prose, file.text);
  // A document provides a base directory for parent links. Chat itself does not.
  for (const link of prose.querySelectorAll<HTMLSpanElement>('span[title^="../"]')) {
    if (documentLink(source, file.relative, link.title))
      link.replaceWith(fileButton(link.textContent ?? link.title, link.title));
  }
  const pictures: { button: HTMLButtonElement; ref: FileSource }[] = [];
  for (const button of prose.querySelectorAll<HTMLButtonElement>("button[data-file-href]")) {
    const href = button.dataset.fileHref!;
    const child = documentLink(source, file.relative, href);
    if (!child) {
      button.replaceWith(button.textContent ?? "");
      continue;
    }
    const prefix = button.previousSibling;
    if (
      prefix?.nodeType === Node.TEXT_NODE &&
      prefix.textContent?.endsWith("!") &&
      !/^(?:~|\/|file:)/i.test(href) &&
      /\.(?:png|jpe?g|gif|webp|bmp)$/i.test(href)
    ) {
      prefix.textContent = prefix.textContent.slice(0, -1);
      if (pictures.length < 4) pictures.push({ button, ref: child });
    }
    button.removeAttribute("aria-haspopup");
    button.onclick = (e) => {
      if (e.isTrusted) follow(child);
    };
  }
  if (pictures.length)
    queueMicrotask(async () => {
      for (const { button, ref } of pictures) {
        if (!button.isConnected) return;
        try {
          const pic = await loadSideFile(ref);
          if (!button.isConnected || pic.kind !== "image") continue;
          const img = el("img");
          img.alt = button.textContent ?? "";
          img.src = "data:" + pic.mime + ";base64," + pic.content;
          await img.decode();
          button.classList.add("side-picture");
          button.replaceChildren(img);
        } catch {
          // Keep the explicit file link when an embedded local image is unavailable.
        }
      }
    });
  return prose;
}
