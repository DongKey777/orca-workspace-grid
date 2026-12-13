import { imageReference, diagram, formula } from "./md-media";
export { setMarkdownContext, markdownCss } from "./md-media";
import { copyText } from "./clipboard";
import { highlight } from "./syntax";
import { fileHref } from "./file-links";

export function webLink(raw: string) {
  if (!/^https?:\/\//i.test(raw) || /[\s\u0000-\u001f\u007f\\]/.test(raw)) return null;
  try {
    const parsed = new URL(raw);
    return parsed.hostname && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

export function fileButton(label: string, href: string) {
  const button = element("button", "md-link md-file", label);
  button.type = "button";
  button.dataset.fileHref = href;
  button.title = href;
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("role", "link");
  return button;
}

function linkLabel(label: string, url: string) {
  const target = webLink(url);
  const href = !target && fileHref(url, "link");
  if (href) return fileButton(label, href);
  if (!target || !globalThis.orca?.shell?.openExternal) {
    const plain = element("span", "", label);
    plain.title = url;
    return plain;
  }
  const link = element("button", "md-link", label);
  link.type = "button";
  link.title = target;
  link.setAttribute("role", "link");
  link.onclick = async (event) => {
    if (!event.isTrusted) return;
    try {
      await orca.shell?.openExternal(target);
    } catch {
      link.title = "외부 브라우저를 열 수 없습니다. " + target;
      window.getSelection()?.selectAllChildren(link);
    }
  };
  return link;
}

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function prose(el: HTMLElement, text: string) {
  if (!/[./]/.test(text)) {
    el.append(text);
    return;
  }
  const tokens = /(?:^|[\s([{"'“‘])([^\s\x60<>"'“”‘’()[\]{}]+)/gu;
  let cursor = 0;
  for (const match of text.matchAll(tokens)) {
    const word = match[1].replace(/[.,;!?。！？，、；：]+$/u, "");
    if (!word || !/[./]/.test(word)) continue;
    const href = fileHref(word, "prose");
    if (!href) continue;
    const start = match.index! + match[0].length - match[1].length;
    el.append(text.slice(cursor, start), fileButton(word, href));
    cursor = start + word.length;
  }
  el.append(text.slice(cursor));
}

function inline(el: HTMLElement, text: string) {
  const patterns =
    /`([^`\n]+)`|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|!?\[([^\]\n]{0,300})\]\(((?:[^()\n]|\([^()\n]*\)){1,4096})\)|\*([^*\n]+)\*|(\bhttps?:\/\/[^\s<>"'\x60]+)|((?<![\\$])(?:\$\$[^$\n]+\$\$|\$(?![\s$])(?:\\.|[^$\\\n])+(?<!\s)\$(?![\d$]))|(?<!\\)\\\([^\n]+?\\\)|(?<!\\)\\\[[^\n]+?\\\])/gi;
  let cursor = 0;
  for (const match of text.matchAll(patterns)) {
    prose(el, text.slice(cursor, match.index));
    const [raw, code, bold, strike, label, url, italic, plain, math] = match;
    if (math) el.append(formula(math));
    else if (plain) {
      const target = plain
        .replace(/[.,;!?\]}。]+$/, "")
        .replace(/\)$/, plain.includes("(") ? ")" : "");
      el.append(linkLabel(target, target), plain.slice(target.length));
    } else if (url !== undefined) {
      const name = label.replace(/^\x60([^\x60]+)\x60$/, "$1");
      const link = linkLabel(name || url.split("/").at(-1) || "이미지", url);
      if (raw.startsWith("!") && link instanceof HTMLButtonElement && link.dataset.fileHref)
        imageReference(link, link.dataset.fileHref);
      el.append(link);
    } else {
      const tag = code ? "code" : bold ? "strong" : strike ? "s" : "em";
      const child = element(tag);
      if (code) {
        const href = fileHref(code, "code");
        child.append(href ? fileButton(code, href) : code);
      } else inline(child, bold || strike || italic);
      el.append(child);
    }
    cursor = match.index! + raw.length;
  }
  prose(el, text.slice(cursor));
}

function codeBlock(text: string, language: string, closed: boolean) {
  if (closed && language.toLowerCase() === "math") return formula("$$" + text + "$$", true);
  const section = element("div", "md-block");
  const bar = element("div", "md-bar");
  const copy = element("button", "", "복사");
  copy.type = "button";
  copy.setAttribute("aria-label", "코드 복사");
  const pre = element("pre");
  const code = element("code");
  highlight(code, text, language);
  copy.onmousedown = (e) => e.preventDefault();
  copy.onclick = (e) => {
    if (!e.isTrusted) return;
    if (copyText(text)) {
      copy.textContent = "복사됨";
    } else {
      const selection = window.getSelection();
      selection?.selectAllChildren(code);
      copy.textContent = selection ? "선택됨 · 복사 키 사용" : "직접 선택해 주세요";
    }
    setTimeout(() => {
      copy.textContent = "복사";
    }, 2000);
  };
  bar.append(element("span", "", language || "코드"), copy);
  pre.append(code);
  section.append(bar, pre);
  if (closed && language.toLowerCase() === "mermaid")
    void diagram(section, bar, pre, text).catch(() => {
      /* Keep invalid diagrams in source mode. */
    });
  return section;
}

function cells(line: string) {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((s) => s.trim());
}

function table(lines: string[], index: number) {
  const wrap = element("div", "md-table");
  const node = element("table");
  function add(parent: HTMLElement, tag: "th" | "td", line: string) {
    const row = element("tr");
    for (const value of cells(line)) {
      const cell = element(tag);
      inline(cell, value);
      row.append(cell);
    }
    parent.append(row);
  }
  add(node.createTHead(), "th", lines[index]);
  index += 2;
  const body = node.createTBody();
  while (
    index < lines.length &&
    lines[index].includes("|") &&
    !/^\s*(?:```|~~~)/.test(lines[index])
  ) {
    add(body, "td", lines[index++]);
  }
  wrap.append(node);
  return { wrap, index };
}

export function markdown(el: HTMLElement, text: string) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  if (text.length > 100000 || lines.length > 1600 || lines.some((line) => line.length > 10000)) {
    el.append(element("p", "plain-block", text));
    return;
  }
  let i = 0;
  while (i < lines.length) {
    const line = lines[i++];
    if (!line.trim()) continue;
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})\s*([^\s]*)/);
    if (fence) {
      const start = i;
      while (i < lines.length && !lines[i].trimStart().startsWith(fence[1])) i++;
      el.append(codeBlock(lines.slice(start, i).join("\n"), fence[2], i < lines.length));
      i++;
      continue;
    }
    const mathOpener = /^ {0,3}(\$\$|\\\[)/.exec(line)?.[1];
    if (mathOpener) {
      const closer = mathOpener === "$$" ? "$$" : "\\]";
      let end = i - 1;
      const stop = Math.min(lines.length, end + 150);
      while (end < stop && !lines[end].trimEnd().endsWith(closer)) end++;
      if (end === i - 1 && line.trim() === mathOpener) {
        end++;
        while (end < stop && !lines[end].trimEnd().endsWith(closer)) end++;
      }
      if (end < stop) {
        const raw = lines
          .slice(i - 1, end + 1)
          .join("\n")
          .trim();
        if (!raw.slice(2, -2).includes(closer)) {
          el.append(formula(raw, true));
          i = end + 1;
          continue;
        }
      }
    }
    const heading = line.match(/^ {0,3}(#{1,6})\s+(.+)/);
    if (heading) {
      const title = element(("h" + heading[1].length) as "h1" | "h2" | "h3" | "h4" | "h5" | "h6");
      inline(title, heading[2]);
      el.append(title);
      continue;
    }
    if (/^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      el.append(element("hr"));
      continue;
    }
    if (
      line.includes("|") &&
      lines[i]?.includes("|") &&
      cells(lines[i]).every((v) => /^:?-{2,}:?$/.test(v))
    ) {
      const result = table(lines, i - 1);
      el.append(result.wrap);
      i = result.index;
      continue;
    }
    const list = line.match(/^\s*([-+*]|\d+[.)])\s+(.+)/);
    if (list) {
      const tag = list[1].length === 1 ? "ul" : "ol";
      const prev = el.lastElementChild;
      const group = prev?.localName === tag && lines[i - 2]?.trim() ? prev : element(tag);
      if (group !== prev) {
        if (tag === "ol") group.setAttribute("start", String(parseInt(list[1], 10)));
        el.append(group);
      }
      const item = element("li");
      inline(item, list[2].replace(/^\[ \] /, "☐ ").replace(/^\[[xX]\] /, "☑ "));
      group.append(item);
      continue;
    }
    const quote = /^\s*>\s?/.test(line);
    const tag = quote ? "blockquote" : "p";
    const body = quote ? line.replace(/^\s*>\s?/, "") : line;
    const prev = el.lastElementChild;
    if (prev instanceof HTMLElement && prev.localName === tag && lines[i - 2]?.trim()) {
      const content = quote ? prev.querySelector("p")! : prev;
      content.append(element("br"));
      inline(content, body);
    } else {
      const block = element(tag);
      const content = quote ? element("p") : block;
      if (quote) block.append(content);
      inline(content, body);
      el.append(block);
    }
  }
}
