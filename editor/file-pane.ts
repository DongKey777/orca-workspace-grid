import { snapshot, confirmFile } from "./file-edit";
import { storedPaths } from "./pane-recovery";
import { PaneDocument, matchesFile } from "./pane-document";
import { fileOptions, saveAs, paneActionsCss } from "./pane-actions";
import { fileEditor, type Surface, type EditorMode } from "./file-editor";
import { element as el } from "./markdown";
import { glyph, fileIcon } from "./glyph";
import { copyText } from "./clipboard";
import { openFileError } from "./file-links";
import {
  loadSideFile,
  renderSideFile,
  fileName,
  isMarkdown,
  isPreviewable,
  sidePreviewCss,
  type SideFile,
  type FileSource,
} from "./side-file";

const widthKey = "grid.side.width.v1";
const initialWidth = 38;
const closeIcon = "M6 6l12 12M18 6 6 18";
const autosaveKey = "grid.file.autosave.v1";
type Tab = PaneDocument & {
  mode: EditorMode | "preview";
  transient?: string;
  surface?: Surface;
  comparison?: Surface;
  noRich?: boolean;
  top: number;
  left: number;
};

function tool(label: string, icon: string, run: () => void) {
  const btn = el("button", "icon");
  btn.type = "button";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.append(glyph(icon));
  btn.onclick = (e) => {
    if (e.isTrusted) run();
  };
  return btn;
}

function resizePane(panel: HTMLElement, frame: HTMLElement) {
  const divider = el("div", "file-divider");
  divider.tabIndex = 0;
  divider.setAttribute("role", "separator");
  divider.setAttribute("aria-label", "파일 창 너비 조절");
  divider.setAttribute("aria-orientation", "vertical");
  divider.title = "드래그 또는 방향키로 조절 · 더블클릭으로 초기화";
  let width = initialWidth;
  let touched = false;
  let drag: { id: number; start: number; px: number } | undefined;
  function size(value: number, save = false) {
    const total = frame.clientWidth || 1;
    const rail = frame.querySelector<HTMLElement>(".session-rail");
    const space =
      total - (rail && getComputedStyle(rail).position !== "absolute" ? rail.offsetWidth : 0);
    const min = (Math.min(250, space * 0.48) * 100) / total;
    const max = Math.max(min, ((space - Math.min(280, space * 0.4)) * 100) / total);
    const pct = Math.min(max, Math.max(min, value));
    panel.style.flexBasis = pct + "%";
    divider.setAttribute("aria-valuemin", String(Math.round(min)));
    divider.setAttribute("aria-valuemax", String(Math.round(max)));
    divider.setAttribute("aria-valuenow", String(Math.round(pct)));
    if (save) {
      width = pct;
      touched = true;
      void orca.storage.set(widthKey, width).catch(() => {});
    }
  }
  void orca.storage
    .get(widthKey)
    .then((v) => {
      if (!touched && !drag && typeof v === "number" && v > 0 && v < 100) {
        width = v;
        size(width);
      }
    })
    .catch(() => {});
  const observer = new ResizeObserver(() => {
    if (!drag) size(width);
  });
  observer.observe(frame);
  const rail = frame.querySelector(".session-rail");
  if (rail) observer.observe(rail);
  divider.onpointerdown = (e) => {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    divider.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, start: e.clientX, px: panel.offsetWidth };
    divider.classList.add("drag");
  };
  divider.onpointermove = (e) => {
    if (drag?.id === e.pointerId)
      size(((drag.px + drag.start - e.clientX) * 100) / frame.clientWidth);
  };
  const finish = (event: PointerEvent, commit: boolean) => {
    if (drag?.id !== event.pointerId) return;
    drag = undefined;
    divider.classList.remove("drag");
    size(commit ? (panel.offsetWidth * 100) / frame.clientWidth : width, commit);
  };
  divider.onpointerup = (e) => finish(e, true);
  divider.onpointercancel = divider.onlostpointercapture = (e) => finish(e, false);
  divider.ondblclick = () => size(initialWidth, true);
  divider.onkeydown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    size((panel.offsetWidth * 100) / frame.clientWidth + (e.key === "ArrowLeft" ? 2 : -2), true);
  };
  panel.prepend(divider);
  size(width);
}

export function createFilePane(frame: HTMLElement, reveal: () => void, writable: () => boolean) {
  const panel = el("aside", "file-pane");
  panel.setAttribute("aria-label", "파일 편집기");
  panel.hidden = true;
  const header = el("div", "file-head");
  const tabs = el("div", "file-tabs");
  const pathBar = el("div", "file-path");
  const path = el("span", "clip");
  const actions = el("div", "file-tools");
  const body = el("div", "transcript file-content");
  body.tabIndex = 0;
  const note = el("div", "file-note");
  note.hidden = true;
  note.setAttribute("role", "status");
  const documents: Tab[] = [];
  let selected: Tab | undefined;
  let ticket = 0;
  let owner: HTMLElement | undefined;
  let closing = false;
  const title = (tab: Tab) => tab.file.relative.split("/").at(-1)!;
  const busy = (tab: Tab) => tab.busy;
  const dirty = (tab: Tab) => tab.dirty;
  let boardKey = "";
  let loading = Promise.resolve();
  const scopes = new Map<string, string>();
  let autosave = false,
    disposed = false;
  const life = new AbortController();

  function makeTab(source: FileSource, file: SideFile, mode: Tab["mode"]): Tab {
    const tab: Tab = Object.assign(
      new PaneDocument(source, file, {
        notify: () => {
          tab.transient = undefined;
          status(tab);
        },
        reload: () => {
          if (!documents.includes(tab)) return;
          dispose(tab);
          if (selected === tab) activate(tab, false, false);
          else paintTabs();
        },
        save: () => void saveTab(tab),
        autosave: () => autosave && !closing && !disposed && writable(),
      }),
      { mode, top: 0, left: 0 },
    );
    return tab;
  }
  async function restore(scope: string) {
    if (disposed || !writable() || !scope || boardKey === scope) return;
    boardKey = scope;
    loading = (async () => {
      const paths = await storedPaths(scope).catch(() => []);
      for (const name of paths) {
        if (disposed || boardKey !== scope || !writable()) return;
        if (documents.some((tab) => "href" in tab.source && tab.file.path === name)) continue;
        const tab = makeTab(
          { id: "", scope: "", href: "" },
          { path: name, relative: name.split("/").at(-1)!, kind: "text", text: "" },
          "source",
        );
        if (!(await tab.recover(scope))) continue;
        if (disposed || boardKey !== scope || !writable()) return;
        documents.push(tab);
        const active = tab.draft && scopes.get(tab.draft.source.id);
        if (active) void tab.check(active);
      }
      if (!documents.length || disposed || boardKey !== scope) return;
      if (!selected && !panel.hasAttribute("aria-busy")) activate(documents.at(-1)!, false, false);
      else paintTabs();
    })();
    return loading;
  }
  async function flush() {
    await Promise.all(documents.map((tab) => tab.flush()));
  }
  function resume(id: string, scope: string) {
    scopes.set(id, scope);
    for (const tab of documents) if (tab.draft?.source.id === id) void tab.check(scope);
  }
  function observe() {
    if (
      disposed ||
      closing ||
      document.hidden ||
      panel.hidden ||
      !selected ||
      !writable() ||
      panel.hasAttribute("aria-busy") ||
      document.querySelector("dialog[open]")
    )
      return;
    if (selected.draft) {
      const scope = scopes.get(selected.draft.source.id);
      if (scope) void selected.check(scope);
    } else void selected.check();
  }
  async function saveCopy(tab: Tab) {
    const text = tab.text;
    const result = await saveAs(title(tab), text);
    if (result === "failed" && selected === tab)
      report("사본을 저장하지 못했어요. 내용을 복사해 보관하세요.");
    return result === "saved" && text === tab.text;
  }

  function report(message = "") {
    note.classList.remove("tip");
    note.replaceChildren(message);
    note.hidden = !message;
  }
  function status(tab: Tab) {
    const copy = tab.copy;
    const strip = tabs.children[documents.indexOf(tab)];
    strip?.classList.toggle("dirty", dirty(tab));
    strip?.classList.toggle("saving", busy(tab));
    if (selected !== tab) return;
    const button = (label: string, run: () => void) => {
      const item = el("button", "", label);
      item.type = "button";
      item.disabled = busy(tab);
      item.onclick = (e) => {
        if (e.isTrusted) run();
      };
      note.append(item);
    };
    if (tab.draft) {
      report(tab.problem || "복구본입니다. 원본 파일을 확인하거나 사본으로 저장하세요.");
      button("사본 저장", () => void saveCopy(tab));
      return;
    }
    if (!copy) return;
    const save = actions.querySelector<HTMLButtonElement>(".file-save");
    if (save) save.disabled = !copy.canSave || !writable();
    const warning = copy.error || tab.warning;
    report(warning || tab.transient);
    if (!warning && tab.transient) note.classList.add("tip");
    if (copy.conflict) {
      report("디스크에서 파일이 변경됐어요.");
      button("비교", () => switchMode(tab, "changes"));
      button("다시 로드", () => void reload(tab));
      button("덮어쓰기", async () => {
        if (
          (await confirmFile(
            "디스크의 변경사항을 덮어쓸까요?",
            title(tab) + " 파일에 현재 편집한 내용을 저장합니다.",
            "덮어쓰기",
          )) === "ok"
        ) {
          await saveTab(tab, true);
        }
      });
    } else if (warning && copy.dirty) {
      button("사본 저장", () => void saveCopy(tab));
    }
  }
  async function saveTab(tab: Tab, overwrite = false) {
    if (!tab.copy || !writable() || !documents.includes(tab)) return false;
    tab.cancelAutosave();
    tab.surface?.stopUndoGroup?.();
    const saved = await tab.copy.save(overwrite);
    if (selected === tab && tab.mode === "changes") {
      if (saved) switchMode(tab, tab.surface?.mode ?? "source");
      else if (tab.copy.conflict) activate(tab);
    }
    return saved;
  }
  async function allowClose(tab: Tab) {
    if (busy(tab)) await tab.copy!.pending;
    if (!dirty(tab)) return true;
    const copyOnly = !tab.copy || !!(tab.problem || tab.copy.error || tab.copy.conflict);
    const choice = await confirmFile(
      "저장되지 않은 변경사항",
      "‘" + title(tab) + "’에 저장되지 않은 변경사항이 있습니다. 닫기 전에 저장하시겠습니까?",
      copyOnly ? "사본 저장" : "저장",
      "저장하지 않음",
    );
    if (choice === "ok") {
      if (copyOnly ? await saveCopy(tab) : await saveTab(tab)) return true;
      activate(tab);
      return false;
    }
    return choice === "discard";
  }
  function dispose(tab: Tab) {
    tab.surface?.dispose();
    tab.surface = undefined;
    tab.comparison?.dispose();
    tab.comparison = undefined;
  }
  async function close(tab?: Tab) {
    if (closing || (tab && !documents.includes(tab))) return;
    ++ticket;
    panel.removeAttribute("aria-busy");
    closing = true;
    try {
      const targets = tab ? [tab] : [...documents];
      const allowed = new Map<Tab, string | undefined>();
      for (const target of targets) {
        if (!(await allowClose(target))) return;
        allowed.set(target, target.copy?.text);
      }
      if (targets.some((t) => t.copy?.text !== allowed.get(t) || busy(t))) return;
      for (const target of targets) {
        if (dirty(target)) void target.discard();
        target.stop();
        dispose(target);
        documents.splice(documents.indexOf(target), 1);
      }
      if (selected && documents.includes(selected)) {
        paintTabs();
        return;
      }
      selected = undefined;
      if (documents.length) {
        activate(documents.at(-1)!);
        return;
      }
      body.replaceChildren();
      actions.replaceChildren();
      tabs.replaceChildren();
      path.textContent = path.title = "";
      panel.hidden = true;
      if (owner?.isConnected) owner.focus({ preventScroll: true });
      owner = undefined;
    } finally {
      closing = false;
    }
  }
  function paintTabs() {
    tabs.replaceChildren();
    for (const tab of documents) {
      const strip = el("div", "file-tab");
      const name = title(tab);
      const select = el("button", "file-select");
      select.type = "button";
      select.title = tab.file.path;
      select.append(glyph(fileIcon), el("span", "clip", name));
      select.setAttribute("aria-pressed", String(tab === selected));
      select.onclick = () => {
        activate(tab);
        observe();
      };
      strip.append(
        select,
        tool(name + " 닫기", closeIcon, () => void close(tab)),
      );
      tabs.append(strip);
      strip.classList.toggle("active", tab === selected);
      strip.classList.toggle("dirty", dirty(tab));
      strip.classList.toggle("saving", busy(tab));
    }
    const current = tabs.querySelector<HTMLElement>(".active");
    if (current) tabs.scrollLeft = current.offsetLeft + current.offsetWidth - tabs.clientWidth;
  }
  function remember() {
    if (!selected) return;
    selected.top = body.scrollTop;
    selected.left = body.scrollLeft;
  }
  async function reload(tab: Tab) {
    if (busy(tab)) return;
    if (
      dirty(tab) &&
      (await confirmFile(
        "디스크에서 다시 로드할까요?",
        "‘" + title(tab) + "’의 저장하지 않은 변경사항이 사라집니다.",
        "다시 로드",
      )) !== "ok"
    )
      return;
    if (selected === tab) void open(tab.source, undefined, tab);
  }
  function switchMode(tab: Tab, mode: Tab["mode"]) {
    if (tab !== selected || mode === tab.mode) return;
    tab.mode = mode;
    activate(tab);
  }
  function toolbar(tab: Tab) {
    const { file, copy, source } = tab;
    const md = isMarkdown(file.relative);
    const previewable = isPreviewable(file.relative);
    actions.replaceChildren();
    const mode = (name: Tab["mode"], label: string, shape: string) => {
      const control = tool(label, shape, () => switchMode(tab, name));
      control.setAttribute("aria-pressed", String(tab.mode === name));
      control.dataset.mode = name;
      return control;
    };
    const code = "m8 6-6 6 6 6m8-12 6 6-6 6";
    const eye = "M2 12Q12-5 22 12Q12 29 2 12M15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0";
    if (copy) {
      const group = el("div", "file-modes");
      group.append(mode("source", md ? "소스" : "편집", md ? code : fileIcon));
      if (md && !tab.noRich)
        group.append(mode("rich", "리치 에디터", "m4 16 13-13 4 4-13 13-5 1zM14 6l4 4"));
      group.append(mode("git", "변경 사항 · Git HEAD", "M4 3h16v18H4zM8 8h8M12 5v6M8 16h8"));
      actions.append(group);
      if (previewable) actions.append(mode("preview", "미리보기", eye));
      const save = tool(
        "저장 (⌘S)",
        "M4 3h13l4 4v14H3V3zM7 3v6h9V3M7 21v-8h10v8",
        () => void saveTab(tab),
      );
      save.classList.add("file-save");
      actions.append(save);
    } else if (file.kind === "text" && previewable) {
      const preview = tab.mode === "preview";
      actions.append(
        tool(preview ? "소스 보기" : "미리보기", preview ? code : eye, () =>
          switchMode(tab, preview ? "source" : "preview"),
        ),
      );
    }
    if (file.kind === "text") {
      const duplicate = tool("내용 복사", "M9 9h12v12H9zM15 6V3H3v12h3", () => {
        if (copyText(copy?.text ?? file.text)) {
          duplicate.replaceChildren(glyph("M20 6 9 17l-5-5"));
          setTimeout(() => duplicate.replaceChildren(glyph("M9 9h12v12H9zM15 6V3H3v12h3")), 1400);
        } else if (!copy) window.getSelection()?.selectAllChildren(body);
      });
      duplicate.classList.add("file-copy");
      actions.append(duplicate);
    }
    const refresh = tool("새로고침", "M20 11a8 8 0 1 0-2 6 M20 4v7h-7", () => void reload(tab));
    refresh.classList.add("pane-reload");
    if (!tab.draft) actions.append(refresh);
    const openInOrca = async () => {
      if (!("href" in tab.source) || busy(tab) || tab.draft) return;
      if (dirty(tab)) {
        if (
          (await confirmFile(
            "변경사항을 저장할까요?",
            "저장한 다음 원본 편집기로 이동합니다.",
            "저장 후 열기",
          )) !== "ok" ||
          !(await saveTab(tab))
        )
          return;
      }
      if (selected !== tab) return;
      try {
        await orca.plugin.request("grid.openFile", { ...tab.source, destination: "editor" });
      } catch (e) {
        if (tab === selected) report(openFileError(e));
      }
    };
    if ("href" in source && !tab.draft) {
      const external = tool(
        "원본 편집기에서 열기 · 작업 공간으로 이동",
        "M14 3h7v7m0-7L10 14m0-9H4v16h15v-7",
        () => void openInOrca(),
      );
      external.classList.add("pane-external");
      actions.append(external);
    }
    const more = tool("파일 옵션", "M5 12h.1M12 12h.1M19 12h.1", () => {
      fileOptions(more, [
        ...(copy ? [{ name: "저장 전 변경", run: () => switchMode(tab, "changes") }] : []),
        ...(file.kind === "text"
          ? [
              { name: "사본 저장…", run: () => void saveCopy(tab) },
              { name: "내용 복사", run: () => copyText(tab.text) },
            ]
          : []),
        ...(!tab.draft ? [{ name: "새로고침", run: () => void reload(tab) }] : []),
        ...("href" in source && !tab.draft
          ? [{ name: "원본 편집기에서 열기", run: () => void openInOrca() }]
          : []),
        ...(copy
          ? [
              {
                name: "Grid 파일 자동 저장",
                checked: autosave,
                run: () => {
                  autosave = !autosave;
                  if (!autosave) documents.forEach((t) => t.cancelAutosave());
                  void orca.storage
                    .set(autosaveKey, autosave)
                    .catch(() => report("자동 저장 설정을 기억하지 못했어요."));
                },
              },
            ]
          : []),
      ]);
    });
    more.classList.add("file-more-options");
    more.setAttribute("aria-haspopup", "menu");
    actions.append(more);
    status(tab);
  }
  async function mount(tab: Tab, jump: boolean, takeFocus: boolean, seq: number) {
    const { copy, mode, file, source } = tab;
    const editing = copy && mode !== "preview";
    body.classList.toggle("transcript", !editing);
    body.classList.toggle("editing-file", !!editing);
    if (copy && mode !== "preview") {
      const before = document.activeElement;
      // Comparing should not discard the editor's selection or undo stack.
      if (tab.surface && mode !== "changes" && tab.surface.mode !== mode) dispose(tab);
      let activeSurface = mode === "changes" ? undefined : tab.surface;
      if (!activeSurface) {
        body.replaceChildren(el("div", "side-info", "편집기 여는 중…"));
        try {
          const surface = await fileEditor(copy, file.relative, mode, (child) => void open(child));
          if (seq !== ticket || selected !== tab) {
            surface.dispose();
            return;
          }
          if (mode !== surface.mode) {
            tab.noRich = true;
            tab.mode = surface.mode;
            toolbar(tab);
          }
          tab.transient = surface.notice ?? tab.transient;
          status(tab);
          if (mode === "changes") tab.comparison = surface;
          else tab.surface = surface;
          activeSurface = surface;
        } catch {
          if (seq !== ticket) return;
          if (mode === "git") {
            switchMode(tab, "changes");
            tab.transient = "Git 기준을 읽지 못해 저장 전 변경을 표시합니다.";
            status(tab);
            return;
          }
          if (mode === "changes") {
            switchMode(tab, tab.surface?.mode ?? "source");
            report("변경 사항을 비교할 수 없어요.");
            return;
          }
          report("편집기를 열 수 없어 텍스트로 표시합니다.");
          const plain = el("textarea", "file-plain");
          plain.setAttribute("aria-label", title(tab) + " 편집");
          plain.value = copy.text;
          plain.oninput = () => copy.update(plain.value);
          tab.mode = "source";
          activeSurface = tab.surface = {
            mode: "source",
            node: plain,
            focus: () => plain.focus(),
            dispose: () => plain.remove(),
          };
        }
      }
      body.replaceChildren(activeSurface.node);
      if (jump) activeSurface.jump?.(file);
      if (
        takeFocus &&
        (before === document.activeElement || document.activeElement === document.body)
      )
        activeSurface.focus();
    } else {
      const content = copy && file.kind === "text" ? { ...file, text: copy.text } : file;
      body.replaceChildren(
        renderSideFile(content, mode === "preview", source, jump, (child) => void open(child)),
      );
      body.scrollTo(tab.left, tab.top);
      if (takeFocus) body.focus({ preventScroll: true });
    }
  }
  function activate(tab: Tab, jump = false, takeFocus = true) {
    const seq = ++ticket;
    remember();
    if (selected?.comparison) {
      selected.comparison.dispose();
      selected.comparison = undefined;
    }
    selected = tab;
    tab.transient = tab.mode === "changes" ? "저장 전 변경" : undefined;
    report();
    panel.hidden = false;
    panel.removeAttribute("aria-busy");
    paintTabs();
    const { file } = tab;
    path.textContent =
      file.relative.split("/").join("  ›  ") +
      (file.line ? "  ·  " + file.line + ":" + (file.column ?? 1) : "");
    path.title = file.path;
    toolbar(tab);
    void mount(tab, jump, takeFocus, seq);
  }
  async function open(source: FileSource, anchor?: HTMLElement, refresh?: Tab) {
    if (closing) return;
    const turn = ++ticket;
    const focusBefore = document.activeElement;
    const refreshText = refresh?.text;
    if (anchor) owner = anchor;
    panel.hidden = false;
    panel.setAttribute("aria-busy", "true");
    report();
    if (!selected) {
      path.textContent = fileName(source);
      body.replaceChildren(el("div", "side-info", "불러오는 중…"));
    }
    reveal();
    try {
      const [file] = await Promise.all([loadSideFile(source), loading]);
      if (turn !== ticket) return;
      const match = documents.findIndex((t) =>
        matchesFile(source, t.source, file.path, t.file.path),
      );
      const existing = documents[match];
      if (refresh && (refresh !== existing || refresh.text !== refreshText || busy(refresh))) {
        panel.removeAttribute("aria-busy");
        report("편집 중인 내용이 바뀌어 새로고침을 멈췄어요.");
        return;
      }
      const takeFocus =
        document.activeElement === focusBefore && !(focusBefore instanceof HTMLTextAreaElement);
      const editable = !!snapshot(file) && "href" in source && writable();
      const mode: Tab["mode"] =
        isMarkdown(file.relative) && !file.line
          ? editable
            ? "rich"
            : "preview"
          : !file.line && !editable && isPreviewable(file.relative)
            ? "preview"
            : "source";
      if (existing) {
        if (busy(existing)) {
          activate(existing, false, takeFocus);
          return;
        }
        if (editable && (existing.copy || existing.draft)) {
          const recovering = !!existing.draft;
          const state = existing.update(source, file, !!refresh);
          if (state === "reload") {
            dispose(existing);
            existing.noRich = false;
            if (recovering || existing.mode === "changes") existing.mode = mode;
          }
          if (file.line && !refresh) existing.mode = "source";
          activate(existing, !!file.line && !refresh, takeFocus);
          return;
        }
        if (dirty(existing)) {
          activate(existing, false, takeFocus);
          report("원본 파일을 확인할 수 없어 편집한 내용을 유지했어요.");
          return;
        }
      }
      remember();
      const tab = makeTab(
        source,
        file,
        refresh?.mode === "changes" ? mode : (refresh?.mode ?? mode),
      );
      tab.top = refresh?.top ?? 0;
      tab.left = refresh?.left ?? 0;
      if (editable) await tab.start(boardKey);
      if (turn !== ticket || disposed) {
        tab.stop();
        return;
      }
      if (match >= 0) {
        if (dirty(existing) || busy(existing)) {
          tab.stop();
          activate(existing, false, takeFocus);
          return;
        }
        existing.stop();
        dispose(existing);
        documents[match] = tab;
      } else {
        if (documents.length >= 10) {
          const i = documents.findIndex((t) => !dirty(t) && !busy(t));
          if (i < 0) {
            tab.stop();
            panel.removeAttribute("aria-busy");
            report("열려 있는 파일을 저장하거나 닫은 뒤 다시 시도하세요.");
            return;
          }
          documents[i].stop();
          dispose(documents[i]);
          documents.splice(i, 1);
        }
        documents.push(tab);
      }
      activate(tab, !refresh, takeFocus);
    } catch (error) {
      if (turn !== ticket) return;
      panel.removeAttribute("aria-busy");
      const message = "key" in source ? "이 첨부 파일을 미리 볼 수 없어요." : openFileError(error);
      if (selected) report(message);
      else body.replaceChildren(el("div", "side-info", message));
    }
  }
  header.append(
    tabs,
    tool("파일 창 닫기", closeIcon, () => void close()),
  );
  pathBar.append(path, actions);
  panel.append(header, pathBar, note, body);
  frame.append(panel);
  resizePane(panel, frame);
  void orca.storage
    .get(autosaveKey)
    .then((value) => {
      autosave = value === true;
    })
    .catch(() => {});
  panel.addEventListener("compositionstart", () => selected?.composition(true), true);
  panel.addEventListener("compositionend", () => selected?.composition(false), true);
  window.addEventListener("focus", observe, { signal: life.signal });
  document.addEventListener("visibilitychange", observe, { signal: life.signal });
  const watcher = setInterval(observe, 12000);
  panel.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted || e.isComposing || e.keyCode === 229) return;
      if (selected?.copy && (e.metaKey || e.ctrlKey) && !e.altKey) {
        if (e.shiftKey && e.code === "KeyS") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) void saveCopy(selected);
          return;
        }
        if (!e.shiftKey && e.code === "KeyS") {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) void saveTab(selected);
        }
        if (e.shiftKey && e.code === "KeyV" && isPreviewable(selected.file.relative)) {
          e.preventDefault();
          e.stopPropagation();
          switchMode(
            selected,
            selected.mode === "preview" ? (selected.surface?.mode ?? "source") : "preview",
          );
        }
      }
    },
    true,
  );
  panel.onkeydown = (e) => {
    if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented && !selected?.copy) {
      e.stopPropagation();
      e.preventDefault();
      void close(selected);
    }
  };
  return {
    open,
    restore,
    resume,
    flush,
    dispose() {
      disposed = true;
      life.abort();
      clearInterval(watcher);
      ++ticket;
      documents.forEach((tab) => {
        tab.stop();
        dispose(tab);
      });
    },
  };
}

export const filePaneCss =
  paneActionsCss +
  sidePreviewCss +
  `
.file-more-options svg{stroke-width:4}

.file-pane{display:flex;flex-direction:column;position:relative;min-width:0;min-height:0;flex:0 0 38%;background:var(--bg);border-left:1px solid var(--line)}
.file-divider{position:absolute;left:-5px;top:0;bottom:0;width:9px;cursor:col-resize;z-index:9;touch-action:none;outline:none}
.file-divider:is(:hover,.drag,:focus-visible)::after{content:"";position:absolute;inset:0 3px;background:var(--accent);opacity:.55}
.file-head,.file-path,.file-tabs,.file-tab,.file-tools{display:flex;align-items:center;min-width:0}
.file-pane :is(.file-head,.file-tools,.file-note) button{font-size:12px}
.file-head,.file-path{flex:none;gap:4px;padding:0 6px;border-bottom:1px solid var(--line)}
.file-head{height:36px}
.file-pane[aria-busy=true] .file-head{cursor:progress}
.file-pane[aria-busy=true] .file-path{box-shadow:inset 0 -2px var(--line)}
.file-tabs{flex:1;overflow-x:auto;scrollbar-width:none;gap:3px;position:relative}
.file-tab{padding-right:3px;flex:none;max-width:min(190px,100%);color:var(--muted);height:28px;border-radius:6px;gap:1px}
.file-tab.active,.file-tab:hover{color:var(--fg);background:var(--hover)}
.file-select{padding:4px 3px 4px 7px;min-width:0;justify-content:start}
.file-select svg{height:14px;width:14px}
.file-tab .icon{padding:2px}
.file-tab .icon svg{width:13px;height:13px}
.file-path{height:32px;font-size:12px;letter-spacing:0;color:var(--muted);padding-left:12px}
.file-path>.clip{flex:1;direction:rtl;text-align:left;unicode-bidi:plaintext}
.file-tools{flex:none;gap:1px}
.file-tools .icon svg{width:14px;height:14px}
.file-note{padding:6px 12px;color:var(--danger);font-size:12px;overflow-wrap:anywhere}
.file-pane .file-content{flex:1;width:100%;min-height:0;height:auto;max-width:none;overflow:auto;background:var(--bg);padding:0;outline:none;scrollbar-width:thin}
.file-pane .side-markdown{padding:18px clamp(16px,5%,42px) 42px;max-width:52rem;margin:auto;line-height:1.65}
.file-pane .side-markdown button.side-picture{display:block;max-width:100%;margin:10px 0;cursor:zoom-in}
.file-pane .side-picture img{display:block;max-width:100%;max-height:55vh;object-fit:contain}
.file-pane .side-markdown h1{font-size:1.75em;margin:0 0 16px;padding-bottom:8px;border-bottom:1px solid var(--line)}
.file-pane .side-markdown h2{font-size:1.36em;margin:24px 0 10px}
.file-pane .side-markdown h3{font-size:1.1em}
.file-pane .side-info{padding:32px 16px;text-align:center;color:var(--muted);overflow-wrap:anywhere}
.file-pane .side-image{display:block;max-width:100%;max-height:100%;margin:auto;object-fit:contain}
.file-pane .file-content .side-source{display:flex;align-items:flex-start;position:relative;width:max-content;min-width:100%;margin:12px 0;padding:0;overflow:visible;line-height:21px;font:13px/21px var(--code-font);tab-size:4;text-align:left;white-space:pre}
.file-pane .file-content .side-source code{padding:0 18px;line-height:inherit;font-size:inherit;position:relative;user-select:text}
.file-pane .side-numbers{position:sticky;left:0;z-index:1;min-width:42px;padding:0 10px;color:var(--muted);text-align:right;user-select:none;background:var(--bg);border-right:1px solid var(--line)}
.file-pane .side-selected{position:absolute;left:0;right:0;height:1lh;background:color-mix(in srgb,var(--fg) 7%,transparent);pointer-events:none}
.file-pane .side-column{position:absolute;height:100%;width:2px;background:var(--fg);opacity:.75}

.file-pane{container-type:inline-size}
.file-content.editing-file{display:flex;flex-direction:column;position:relative;overflow:hidden;margin:0}
.file-code-editor,.file-rich-editor{flex:1;min-height:0;min-width:0;height:100%;width:100%;overflow:hidden}
.file-code-editor .monaco-editor textarea{min-height:0;max-height:none}
.file-plain{flex:1;padding:12px;font:13px/1.6 var(--code-font);max-height:none}
.file-tab.dirty:not(:hover):not(:focus-within) .icon svg{visibility:hidden}
.file-tab.dirty .icon{position:relative}
.file-tab.dirty:not(:hover):not(:focus-within) .icon::after{content:"";position:absolute;width:6px;height:6px;border-radius:50%;background:currentColor}
.file-tab.saving .icon{animation:pulse 1s linear infinite}
.file-modes{display:flex;border:1px solid var(--line);border-radius:6px;overflow:hidden;gap:0}
.file-modes .icon{height:22px;width:24px;border-radius:0;padding:0}
.file-tools [aria-pressed=true]{background:color-mix(in srgb,var(--fg) 10%,transparent);color:var(--fg)}
.file-tools .file-save:enabled{color:var(--fg)}
.file-note{display:flex;align-items:center;flex-wrap:wrap;gap:4px}
.file-note button{text-decoration:underline;color:var(--fg)}
.file-rich-editor{display:flex;flex-direction:column}
.file-rich-editor .rich-document{flex:1;min-height:0;width:100%;max-width:none;overflow:auto;padding:0;margin:0;caret-color:var(--fg);background:var(--bg)}
.rich-format{display:flex;flex:none;align-items:center;gap:2px;min-height:32px;border-bottom:1px solid var(--line);padding:3px 8px;overflow-x:auto;scrollbar-width:none}
.rich-format button{font-size:13px;height:24px;min-width:24px;padding:2px 5px;letter-spacing:-.02em}
.rich-format button[aria-pressed=true]{background:var(--hover)}
.rich-format [data-format=bold]{font-weight:700}
.rich-format [data-format=italic]{font:italic 600 15px Georgia}
.rich-format [data-format=strike]{text-decoration:line-through}
.rich-format [data-format=code]{font-family:var(--code-font)}
.rich-document .ProseMirror{position:relative;user-select:text;min-height:12rem!important}
.rich-document [data-local-link]{color:var(--orca-chat-link,light-dark(#205fa5,#8abafa));text-decoration:underline;text-underline-offset:3px}
.rich-document [data-local-image],.rich-document [data-remote-image]{display:block;color:var(--muted);margin:10px 0}
.rich-document span.rich-picture{width:100%;background-size:contain;background-position:left center;background-repeat:no-repeat;font-size:0;color:transparent}
.rich-document pre{white-space:pre-wrap;background:var(--code-bg);padding:12px;border-radius:8px}
.rich-document .ProseMirror-selectednode{outline:2px solid var(--accent)}
.file-confirm{width:min(388px,calc(100vw - 26px));border:1px solid var(--line);color:var(--fg);background:var(--bg);border-radius:12px;padding:20px;box-shadow:0 14px 42px #0002}
.file-confirm::backdrop{background:#0005}
.file-confirm strong{font-size:15px;font-weight:600}
.file-confirm p{margin:10px 0 20px;color:var(--muted);overflow-wrap:anywhere}
.file-confirm>div{display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap}
.file-confirm button{padding:5px 10px}
.file-confirm [data-action=ok]{color:var(--bg);background:var(--fg)}
.file-confirm [data-action=discard]{color:var(--danger)}
@container(max-width:340px){.file-tools .file-copy{display:none}.file-path{gap:1px;padding:0 3px}.file-tools .icon{width:21px}}
`;
