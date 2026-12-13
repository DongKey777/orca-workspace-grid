import type { editor } from "./monaco-local.mjs";
import type { RichCommand } from "./rich-local.mjs";
import { element as el, webLink } from "./markdown";
import { documentLink, loadSideFile } from "./side-file";
import type { WorkingCopy, WorkspaceSource } from "./file-edit";

export type EditorMode = "source" | "rich" | "changes" | "git";
type Position = { line?: number; column?: number };
export type Surface = {
  node: HTMLElement;
  mode: EditorMode;
  notice?: string;
  focus: () => void;
  stopUndoGroup?: () => void;
  jump?: (position: Position) => void;
  dispose: () => void;
};

type Typography = {
  cssFontFamily: string;
  fontSize: number;
  lineHeight: number;
  fontWeight: string;
  fontLigatures: boolean;
  wordWrap: "off" | "on";
  minimap: boolean;
};
let prefs: editor.IEditorOptions = { fontSize: 13, wordWrap: "on", minimap: { enabled: false } };
const listeners = new Set<() => void>();
export function updateTypography(t: Typography) {
  prefs = {
    fontFamily: t.cssFontFamily,
    fontSize: t.fontSize,
    fontWeight: t.fontWeight,
    lineHeight: t.lineHeight,
    fontLigatures: t.fontLigatures,
    wordWrap: t.wordWrap,
    minimap: { enabled: !!t.minimap },
  };
  for (const apply of listeners) apply();
}

const dark = () => document.documentElement.classList.contains("dark");
let themeInitialized = false;
async function codeSurface(
  copy: WorkingCopy,
  name: string,
  mode: Exclude<EditorMode, "rich">,
): Promise<Surface> {
  let baseline = copy.conflict?.text ?? copy.base.text;
  let notice: string | undefined;
  if (mode === "git") {
    const source = await orca.plugin.request("grid.openFile", {
      ...copy.source,
      destination: "head",
    });
    if (!("head" in source) || source.head === "unavailable") throw Error("git_unavailable");
    baseline = source.text;
    if (source.head === "untracked") notice = "HEAD에 없는 새 파일입니다.";
    else if (baseline === copy.text) notice = "마지막 커밋과 내용이 같습니다.";
  }
  const { editor, languages } = await import("./monaco-local.mjs");
  if (!themeInitialized) {
    const apply = () => {
      const styles = getComputedStyle(document.documentElement);
      const rgb = styles.getPropertyValue("--bg").trim();
      const colors: Record<string, string> = {};
      if (/^#[\da-f]{6}$/i.test(rgb)) colors["editor.background"] = rgb;
      editor.defineTheme("grid-editor", {
        base: dark() ? "vs-dark" : "vs",
        inherit: true,
        rules: [],
        colors,
      });
      editor.setTheme("grid-editor");
    };
    apply();
    new MutationObserver(apply).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    themeInitialized = true;
  }
  const node = el("div", "file-code-editor");
  const lower = name.toLowerCase();
  const language =
    languages
      .getLanguages()
      .find(
        (l) =>
          l.extensions?.some((extension) => lower.endsWith(extension)) ||
          l.filenames?.some((n) => lower === n.toLowerCase()),
      )?.id ?? "plaintext";
  const options: editor.IStandaloneEditorConstructionOptions = {
    ...prefs,
    automaticLayout: true,
    theme: "grid-editor",
    ariaLabel: name + " 편집",
    links: false,
    contextmenu: true,
    dragAndDrop: false,
    scrollBeyondLastLine: false,
    lineNumbersMinChars: 3,
    padding: { top: 12, bottom: 16 },
    glyphMargin: false,
    folding: true,
    renderLineHighlight: "line",
    overviewRulerBorder: false,
    stickyScroll: { enabled: false },
    scrollbar: { verticalScrollbarSize: 9, horizontalScrollbarSize: 9 },
    fixedOverflowWidgets: true,
    quickSuggestions: false,
    occurrencesHighlight: "off",
    unicodeHighlight: { nonBasicASCII: false },
  };
  const value = editor.createModel(copy.text, language);
  if (mode === "changes" || mode === "git") {
    const original = editor.createModel(baseline, language);
    const diff = editor.createDiffEditor(node, {
      ...options,
      readOnly: mode !== "git",
      renderSideBySide: false,
      originalEditable: false,
      renderOverviewRuler: false,
      enableSplitViewResizing: false,
    });
    diff.setModel({ original, modified: value });
    const change =
      mode === "git"
        ? value.onDidChangeContent(() => copy.update(value.getValue(editor.EndOfLinePreference.LF)))
        : undefined;
    return {
      node,
      mode,
      notice,
      focus: () => diff.getModifiedEditor().focus(),
      stopUndoGroup: () => diff.getModifiedEditor().pushUndoStop(),
      dispose() {
        change?.dispose();
        diff.dispose();
        original.dispose();
        value.dispose();
      },
    };
  }
  const view = editor.create(node, { ...options, model: value });
  const change = view.onDidChangeModelContent(() =>
    copy.update(value.getValue(editor.EndOfLinePreference.LF)),
  );
  const apply = () => view.updateOptions(prefs);
  listeners.add(apply);
  return {
    node,
    mode: "source",
    focus: () => view.focus(),
    stopUndoGroup: () => view.pushUndoStop(),
    jump: ({ line, column }) => {
      if (!line) return;
      const pos = value.validatePosition({ lineNumber: line, column: column ?? 1 });
      view.setPosition(pos);
      view.revealPositionInCenterIfOutsideViewport(pos);
    },
    dispose() {
      listeners.delete(apply);
      change.dispose();
      view.dispose();
      value.dispose();
    },
  };
}

const richActions: [RichCommand, string, string][] = [
  ["bold", "굵게", "B"],
  ["italic", "기울임꼴", "I"],
  ["strike", "취소선", "S"],
  ["code", "인라인 코드", "<>"],
  ["heading2", "제목", "H₂"],
  ["bulletList", "글머리 기호 목록", "• ≡"],
  ["orderedList", "번호 매기기 목록", "1. ≡"],
];
async function richSurface(
  copy: WorkingCopy,
  relative: string,
  follow: (src: WorkspaceSource) => void,
): Promise<Surface | null> {
  const { createRich } = await import("./rich-local.mjs");
  const node = el("div", "file-rich-editor");
  const bar = el("div", "rich-format");
  const viewport = el("div", "transcript rich-document");
  const host = el("div", "prose side-markdown");
  viewport.append(host);
  node.append(bar, viewport);
  const rich = createRich(host, copy.text, (value) => copy.update(value));
  if (!rich) return null;
  const buttons = richActions.map(([command, title, label]) => {
    const button = el("button", "", label);
    button.dataset.format = command;
    button.type = "button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.onmousedown = (e) => e.preventDefault();
    button.onclick = (e) => {
      if (e.isTrusted) rich.command(command);
    };
    bar.append(button);
    return { button, command };
  });
  const update = () => {
    if (!node.contains(document.activeElement)) return;
    for (const { button, command } of buttons)
      button.setAttribute("aria-pressed", String(rich.active(command)));
  };
  document.addEventListener("selectionchange", update);
  host.onclick = (e) => {
    if (!e.isTrusted || !(e.target instanceof Element) || !(e.metaKey || e.ctrlKey)) return;
    const link = e.target.closest<HTMLElement>("[data-local-link],[data-local-image]");
    const href = link?.dataset.localLink ?? link?.dataset.localImage;
    if (!href) return;
    e.preventDefault();
    const web = webLink(href);
    if (web) {
      void orca.shell?.openExternal(web).catch(() => {});
      return;
    }
    const target = documentLink(copy.source, relative, href);
    if (target && "href" in target) follow(target);
  };
  // Inert placeholders keep local image bytes out of the Markdown document.
  void (async () => {
    for (const item of [...host.querySelectorAll<HTMLElement>("[data-local-image]")].slice(0, 4)) {
      const href = item.dataset.localImage!;
      if (!/\.(?:png|jpe?g|gif|webp|bmp)$/i.test(href) || href.includes("..")) continue;
      const src = documentLink(copy.source, relative, href);
      if (!src) continue;
      try {
        const image = await loadSideFile(src);
        if (!host.contains(item)) return;
        if (image.kind !== "image") continue;
        const picture = new Image();
        picture.src = "data:" + image.mime + ";base64," + image.content;
        await picture.decode();
        item.classList.add("rich-picture");
        item.title = item.textContent ?? "";
        item.style.backgroundImage = "url(" + picture.src + ")";
        item.style.maxWidth = picture.naturalWidth + "px";
        item.style.aspectRatio = picture.naturalWidth + " / " + picture.naturalHeight;
      } catch {}
    }
  })();
  return {
    node,
    mode: "rich",
    focus: () => rich.focus(),
    dispose() {
      document.removeEventListener("selectionchange", update);
      rich.destroy();
    },
  };
}

export async function fileEditor(
  copy: WorkingCopy,
  relative: string,
  mode: EditorMode,
  follow: (src: WorkspaceSource) => void,
): Promise<Surface> {
  if (mode === "rich") {
    const rich = await richSurface(copy, relative, follow).catch(() => null);
    if (rich) return rich;
    const raw = await codeSurface(copy, relative.split("/").at(-1)!, "source");
    raw.notice =
      copy.text.length > 128 * 1024
        ? "긴 문서라 소스 편집기로 열었어요."
        : "원래 Markdown 서식을 그대로 유지하기 위해 소스로 열었어요.";
    return raw;
  }
  return codeSurface(copy, relative.split("/").at(-1)!, mode);
}
