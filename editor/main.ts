import { createWorkerDock, workerDockCss, refreshWorkerClocks } from "./worker-dock";
import { createFind, findCss } from "./find";
import { restoreChat, backUpChat, flushChat } from "./chat-recovery";
import { visualEdge, recallItems, protectPaste, textWarning } from "./composer-input";
import { createQuestions, questionCss, type QuestionPrompt } from "./questions";
import { layoutGrid, validSplits } from "./layout";
import { element as el, markdownCss } from "./markdown";
import { openFileError } from "./file-links";
import { readWithRetry, requestSlot, errorCode } from "./requests";
import { fileMenu, fileMenuCss, loadFilePreference, type FileDestination } from "./file-menu";
import { previewStyles } from "./attachment-preview";
import { createFilePane, filePaneCss } from "./file-pane";
import { renderTranscript, refreshElapsed, type Entry } from "./transcript";
import { imagesCss, setImageLoader } from "./images";
import { loadChatImage } from "./image-loader";
import { createQueue, queueCss } from "./queue";
import { registerGridShortcut } from "./grid-shortcut";
import {
  type Session,
  type QueueView,
  type OlderPage,
  describeError,
  recent,
  statusLabel,
} from "./protocol";
import {
  type Board,
  type Slot,
  parseBoard,
  resize,
  start,
  newId,
  layoutKey,
  restore,
  createWriter,
  followLayout,
} from "./sync";
import { button, dot, icon, style, subtitle, title } from "./view";
import { picker, pickerCss } from "./picker";
import { createRail, railCss } from "./rail";
import { appearance, openLayout, menuCss } from "./menu";
import { neighbor, dragTitle, firstNew } from "./interaction";
import { createReply, replyCss } from "./reply";
import { createDraftStore, hasDraft, canSendDraft, type Draft } from "./drafts";

setImageLoader(loadChatImage);
style(
  pickerCss +
    menuCss +
    railCss +
    queueCss +
    workerDockCss +
    questionCss +
    findCss +
    markdownCss +
    imagesCss +
    fileMenuCss +
    filePaneCss +
    previewStyles +
    replyCss,
);
void appearance();
void loadFilePreference();
document.documentElement.lang = "ko";
const sync = button("다시 시도", "icon", "sync");
const notice = el("div", "status");
const noticeText = el("span");
notice.append(noticeText, sync);
notice.setAttribute("role", "status");
notice.hidden = true;
const stage = el("div", "stage");
const root = el("main", "grid");
const frame = el("div", "grid-frame");
const railButton = button("그리드 세션 목록 열기", "icon grid-toggle", "grid");
const compact = matchMedia("(max-width: 759px)");
const railKey = "grid.rail.open.v1";
let partial = false;
const rail = createRail(
  (s) => {
    if (!writeable() || !lookup.has(s.id)) return;
    if (compact.matches) showRail(false);
    select(active, s);
  },
  closeRail,
  () => poll(true),
);
rail.node.id = "grid-sessions";
rail.node.hidden = true;
railButton.title = "그리드 세션 목록 열기 (⌃⌥B)";
railButton.setAttribute("aria-controls", rail.node.id);
railButton.setAttribute("aria-expanded", "false");
// Opening the list from the first header must not select the first pane.
railButton.onpointerdown = (e) => e.stopPropagation();
railButton.addEventListener("focusin", (e) => e.stopPropagation());
railButton.onclick = () => showRail(true);
compact.addEventListener("change", () => {
  if (compact.matches && !rail.node.hidden) showRail(false, false);
});
stage.append(root);
frame.append(rail.node, stage);
document.body.replaceChildren(notice, frame);
const filesPane = createFilePane(
  frame,
  () => {
    requestAnimationFrame(() =>
      cells[active]?.node.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  },
  () => valid && !doc.readOnly && !muted,
);

const doc = await start();
let board: Board = { version: 1, slots: [null], splits: {} };
let valid = false;
let muted = false;
let storageKey = "";
const write = createWriter(orca.storage);
let sharedLayout: ReturnType<typeof followLayout> | undefined;
let saving = false;
let saveNumber = 0;
let revision = 0;
let active = 0;
let zoomed = false;
let wantFocus: Cell | undefined;
let menuClose: (() => void) | undefined;
const focusKey = () => storageKey + ".focus";
const menuOpen = () => !!document.querySelector(".layout-menu,.picker,.file-menu,dialog[open]");
function filesPaneFocused() {
  return !!document.activeElement?.closest(".file-pane");
}
function rememberFocus() {
  if (valid && !doc.readOnly && storageKey)
    void orca.storage.set(focusKey(), active).catch(() => {});
}

let disposeLayout = () => {};
let dismissPicker: (() => void) | undefined;
let sessions: Session[] = [];
let lookup = new Map<string, Session>();
let lastList = 0;
let online = false;
let listFlight: Promise<void> | undefined;
let cells: Cell[] = [];
const draftFor = createDraftStore();
const sending = new Set<string>();
const ids = () => board.slots;
const writeable = () => valid && !doc.readOnly;
function updateRail() {
  rail.update(sessions, ids(), active, writeable(), partial, sending);
}
function closeRail() {
  showRail(false);
  giveFocus(active);
}
function showRail(open: boolean, interactive = true) {
  rail.node.hidden = !open;
  railButton.hidden = open;
  railButton.setAttribute("aria-expanded", String(open));
  updateRail();
  if (!interactive) return;
  if (!compact.matches) void orca.storage.set(railKey, open).catch(() => {});
  if (open) rail.search.focus({ preventScroll: true });
}
let saveError = "",
  connectionError = "",
  operationError = "";
function announce() {
  const text =
    saveError ||
    connectionError ||
    operationError ||
    (cells.some((c) => c.stale) ? "일부 대화를 갱신하지 못했어요." : "") ||
    (!valid
      ? "잘못된 그리드 파일입니다. Source에서 내용을 확인하세요."
      : doc.readOnly
        ? "읽기 전용입니다. 변경하려면 편집 가능한 파일로 여세요."
        : "");
  noticeText.textContent = text;
  sync.hidden = !(saveError || connectionError || cells.some((c) => c.stale));
  notice.hidden = !text;
}
function controls() {
  sync.disabled = !!listFlight;
  for (const cell of cells) cell.update();
  updateRail();
  announce();
}
function focus(index: number) {
  if (index < 0 || index >= cells.length) return;
  const changed = active !== index;
  active = index;
  if (changed) {
    rememberFocus();
    updateRail();
  }
  const current = cells[index];
  if (current.following && current.unreadFrom !== undefined && !document.hidden)
    current.clearUnread();

  cells.forEach((c, i) => c.node.classList.toggle("selected", i === index));
}
function persist() {
  if (!valid || doc.readOnly) return;
  const gen = revision;
  const seq = ++saveNumber;
  saving = true;
  void write(storageKey, board).then(
    () => {
      if (gen === revision && seq === saveNumber) {
        saving = false;
        saveError = "";
        sharedLayout?.refresh();
        announce();
      }
    },
    () => {
      if (gen === revision && seq === saveNumber) {
        saving = false;
        saveError = "배치 자동 저장 실패 · 새로고침 버튼으로 다시 시도하세요.";
        announce();
      }
    },
  );
}
function assign(changes: Map<number, Session>, index: number) {
  if (!writeable()) return;
  const slots = board.slots.slice();
  for (const [pos, s] of changes) {
    if (!lookup.has(s.id) || pos >= slots.length) return;
    slots[pos] = s.id;
  }
  setSlots(slots, index);
}
function giveFocus(index: number) {
  const c = cells[index];
  if (!c) return;
  if (zoomed && index !== active) {
    zoomed = false;
    position();
  }
  focus(index);
  c.node.scrollIntoView({ block: "nearest", inline: "nearest" });
  wantFocus = undefined;
  if (!c.id || !lookup.has(c.id)) {
    c.change.focus({ preventScroll: true });
    return;
  }
  if (c.questions.blocking()) {
    c.questions.node.focus({ preventScroll: true });
    return;
  }
  if (c.input.disabled) {
    wantFocus = c;
    c.change.focus({ preventScroll: true });
    return;
  }
  c.input.focus({ preventScroll: true });
  const pos = c.draft.position;
  if (pos) c.input.setSelectionRange(...pos);
}
function select(index: number, session: Session) {
  const other = ids().indexOf(session.id);
  if (other !== -1) {
    giveFocus(other);
    return;
  }
  assign(new Map([[index, session]]), index);
  if (ids()[index] === session.id) giveFocus(index);
}
function choose(index: number, anchor: HTMLElement) {
  if (!writeable()) return;
  const toggle = anchor.getAttribute("aria-expanded") === "true";
  dismissPicker?.();
  menuClose?.();
  if (toggle) return;
  const gen = revision;
  dismissPicker = picker(
    sessions,
    ids(),
    (s) => {
      if (gen === revision && writeable()) select(index, s);
    },
    anchor,
    partial,
  );
}
function fillRecent() {
  if (!writeable()) return;
  const available = recent(sessions, ids());
  const picks = new Map<number, Session>();
  board.slots.forEach((ref, i) => {
    if (!ref && available.length) picks.set(i, available.shift()!);
  });
  if (picks.size) assign(picks, active);
  else {
    operationError = "더 불러올 채팅이 없어요. Orca에서 새 채팅을 열어 주세요.";
    announce();
  }
}
function setSlots(slots: Slot[], index: number, splits = board.splits) {
  if (!writeable()) return;
  if ([...sending].some((id) => board.slots.includes(id) && !slots.includes(id))) {
    operationError = "전송 중인 칸은 전송이 끝나면 닫을 수 있어요.";
    announce();
    position();
    return;
  }
  board.splits = splits;
  board.slots = slots;
  active = Math.max(0, Math.min(index, slots.length - 1));
  operationError = "";
  draw();
  persist();
  rememberFocus();
}
function close(index: number) {
  if (!writeable()) return;
  const id = board.slots[index];
  if (id && sending.has(id)) return;
  if (id) rail.remember(id);
  zoomed = false;
  const slots = board.slots.slice();
  slots.splice(index, 1);
  setSlots(slots.length ? slots : [null], index < active ? active - 1 : active);
}
function changeCount(count: number) {
  if (!writeable()) return;
  zoomed = false;
  if (count === board.slots.length) {
    position();
    return;
  }
  const next = resize(board.slots, count, active);
  const selected = board.slots[active];
  setSlots(next, selected ? next.indexOf(selected) : active);
}
function toggleZoom(index: number) {
  if (cells.length < 2) return;
  dismissPicker?.();
  menuClose?.();
  focus(index);
  zoomed = !zoomed;
  position();
  const cell = cells[index];
  cell.node.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (!cell.input.disabled) giveFocus(index);
}
function layoutMenu(cell: Cell) {
  const trigger = cell.layout;
  const toggle = trigger.getAttribute("aria-expanded") === "true";
  dismissPicker?.();
  menuClose?.();
  if (toggle) return;
  menuClose = openLayout(trigger, {
    board,
    active,
    writable: writeable(),
    recent: writeable() && online && !!sessions.length && board.slots.includes(null),
    resize: changeCount,
    fill: fillRecent,
    reset: () => {
      if (writeable()) {
        zoomed = false;
        delete board.splits[cells.length];
        position();
        persist();
      }
    },
    apply: (saved, index) => {
      if (writeable()) {
        zoomed = false;
        setSlots(saved.slots, index, saved.splits);
      }
    },
  });
}
function swap(from: number, to: number) {
  if (zoomed || !writeable() || from === to || !cells[to]) return;
  const slots = board.slots.slice();
  [slots[from], slots[to]] = [slots[to], slots[from]];
  setSlots(slots, to);
  giveFocus(to);
}
document.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229 || menuOpen() || !cells[active]) return;
  if (e.key === "Escape" && cells[active].reply.active() && !cells[active].input.disabled) {
    e.preventDefault();
    cells[active].reply.clear();
    cells[active].input.focus({ preventScroll: true });
    return;
  }
  if (e.key === "Escape" && zoomed) {
    e.preventDefault();
    toggleZoom(active);
    return;
  }
  if (
    e.isTrusted &&
    e.metaKey &&
    e.shiftKey &&
    !e.altKey &&
    !e.ctrlKey &&
    e.code === "KeyT" &&
    !e.repeat &&
    writeable() &&
    !filesPaneFocused()
  ) {
    e.preventDefault();
    void rail.reopen();
    return;
  }
  if (!e.ctrlKey || !e.altKey || e.metaKey || e.shiftKey) return;
  if (e.code.startsWith("Arrow")) giveFocus(neighbor(active, cells.length, e.code));
  else if (e.code === "KeyB") {
    if (rail.node.hidden) showRail(true);
    else closeRail();
  } else if (e.code === "Enter") toggleZoom(active);
  else if (e.code === "KeyK") choose(active, cells[active].change);
  else if (e.code === "KeyL") layoutMenu(cells[active]);
  else return;
  e.preventDefault();
  e.stopPropagation();
});
document.addEventListener(
  "pointerdown",
  (e) => {
    wantFocus = undefined;
    if (compact.matches && !rail.node.hidden && !rail.node.contains(e.target as Node))
      showRail(false);
  },
  true,
);

class Cell {
  node = el("section", "pane");
  draft: Draft = { text: "" };
  input = el("textarea");
  question?: QuestionPrompt;
  compose = el("div", "compose");
  questions = createQuestions(() => this.openOriginal());
  head = el("div", "pane-head");
  change = button("세션 변경", "choose");
  zoom = button("확대", "icon maximize", "zoom");
  layout = button("분할 및 배치", "icon layout-trigger", "panels");
  recentButton = button("최근 채팅 열기", "recent");
  cancelDrag: () => void;
  version?: string;
  entries: Entry[] = [];
  scope?: string;
  older?: string;
  private olderRequest?: AbortController;
  private historyStatus = el("div", "history-status");
  expandedHistory = false;
  renderState: Parameters<typeof renderTranscript>[2] = { state: "", truncated: false };
  workspaceLabel = el("span", "clip");
  workspaceButton = button("원본 작업 공간 열기", "context-workspace", "branch");
  get canOpenWorkspace() {
    return !!(
      this.id &&
      lookup.has(this.id) &&
      this.scope &&
      this.queueView?.key &&
      valid &&
      online &&
      !this.disposed &&
      !this.stale &&
      !this.node.hidden
    );
  }
  async openOriginal() {
    const id = this.id;
    const key = this.queueView?.key;
    if (!id || !key || !this.canOpenWorkspace) throw Error("unavailable");
    await orca.plugin.request("grid.reveal", { id, key });
  }
  fileNotice = "";
  openingFile = false;
  openFile(event: MouseEvent) {
    if (!event.isTrusted || this.disposed || this.openingFile || !(event.target instanceof Element))
      return;
    if (event.type === "auxclick" && event.button !== 1) return;
    const selector = "button[data-file-href],button[data-attachment-key]";
    const button = event.target.closest<HTMLButtonElement>(selector);
    const { id, scope } = this;
    if (!button || !id || !(this.stream.contains(button) || this.questions.node.contains(button)))
      return;
    event.preventDefault();
    const { fileHref: href, attachmentKey: key, attachmentName: name } = button.dataset;
    const container = this.stream.contains(button) ? this.stream : this.questions.node;
    const changedRow = ".changed-files .file-row";
    const fromChange =
      container === this.stream && href?.startsWith("/") && button.matches(changedRow);
    const source =
      href && scope
        ? { id, scope, href, ...(fromChange ? { fromChange: true as const } : {}) }
        : undefined;
    const currentLink = () => {
      if (this.disposed || this.id !== id || this.scope !== scope) return;
      if (container.contains(button) && (!fromChange || button.matches(changedRow))) return button;
      return Array.from(container.querySelectorAll<HTMLButtonElement>(selector)).find((candidate) =>
        href
          ? candidate.dataset.fileHref === href && (!fromChange || candidate.matches(changedRow))
          : !!key && candidate.dataset.attachmentKey === key,
      );
    };
    const fail = (error: unknown) => {
      if (!currentLink()) return;
      const message = scope ? openFileError(error) : "로컬 채팅에 연결된 뒤 파일을 열 수 있어요.";
      this.fileNotice = message;
      this.update();
      setTimeout(() => {
        if (!this.disposed && this.fileNotice === message) {
          this.fileNotice = "";
          this.update();
        }
      }, 5000);
    };
    const request = async (destination: FileDestination | "info") => {
      if (!scope || !currentLink()) throw Error("unavailable");
      if (source) return orca.plugin.request("grid.openFile", { ...source, destination });
      if (key && destination !== "editor" && destination !== "browser")
        return orca.plugin.request("grid.attachmentAction", { key, destination });
      throw Error("unavailable");
    };
    const open = async (destination: FileDestination) => {
      const anchor = currentLink();
      if (this.openingFile || !anchor) return;
      if (destination === "editor") {
        if (!scope) return fail(Error("unavailable"));
        if (key && name) return filesPane.open({ key, name }, anchor);
        if (source) return filesPane.open(source, anchor);
        return;
      }
      this.openingFile = true;
      anchor.setAttribute("aria-busy", "true");
      try {
        await request(destination);
      } catch (error) {
        fail(error);
      } finally {
        this.openingFile = false;
        anchor.removeAttribute("aria-busy");
      }
    };
    if (this.fileNotice) {
      this.fileNotice = "";
      this.update();
    }
    const html = !!href && /\.html?(?:#|:|$)/i.test(href);
    if (button.classList.contains("file-row") && event.type !== "contextmenu") {
      void open(html ? "browser" : "editor");
      return;
    }
    fileMenu(event, button, {
      html,
      currentLink,
      attachment: !!key,
      open,
      fail,
      info: async () => {
        const result = await readWithRetry(() => request("info"));
        if (!("system" in result) || !currentLink()) throw Error("unavailable");
        return result;
      },
    });
  }
  recalled?: { items: string[]; index: number };
  unreadFrom?: number;
  editing = false;
  remove = button("분할에서 빼기", "icon close", "close");
  pick = button("세션 선택", "pick");
  empty = el("div", "empty");
  body = el("div", "body");
  stream = el("div", "transcript");
  workerDock = createWorkerDock(this.stream);
  finder = createFind(
    this.stream,
    () => ({
      id: this.id,
      scope: this.scope,
      entries: this.entries,
      older: !!this.older,
      active: active === this.index && !this.node.hidden,
    }),
    () => {
      this.following = false;
    },
  );
  restoring = false;
  backupWarning = "";
  backup(owner = this.draft) {
    if (this.restoring || !valid || doc.readOnly) return;
    backUpChat(owner, (message) => {
      if (!this.disposed && owner === this.draft && this.backupWarning !== message) {
        this.backupWarning = message;
        this.update();
      }
    });
  }
  bottom = button("최신 메시지", "latest", "down");
  foot = el("div", "foot");
  queueView?: QueueView;
  reply = createReply(
    () => {
      const agent = this.id && lookup.get(this.id)?.agent;
      return agent ? agent[0].toUpperCase() + agent.slice(1) : "Agent";
    },
    () => {
      if (!this.id || this.disposed || this.restoring) return;
      this.draft.reply = this.reply.snapshot() ?? undefined;
      this.backup();
      this.update();
    },
  );
  queue = createQueue(() => this.openOriginal());
  where = el("span", "where clip");
  state = el("span", "state clip");
  send = button("메시지 전송", "send", "send");
  observedState?: string;
  note = el("div", "note");
  noteText = el("span");
  acknowledge = el("button", "ack");
  index: number;
  stale = "";
  stamp = "";
  lastRead = 0;
  readPending = false;
  again = false;
  loaded = false;
  following = true;
  private previousTop = 0;
  disposed = false;
  lastLabel = "";
  observer: ResizeObserver;
  constructor(
    index: number,
    readonly id: Slot,
  ) {
    this.index = index;
    this.node.dataset.slot = String(index);
    this.node.onpointerdown = () => focus(this.index);
    this.node.addEventListener("focusin", () => focus(this.index));
    this.change.onclick = () => choose(this.index, this.change);
    this.remove.onclick = () => close(this.index);
    this.pick.onclick = () => choose(this.index, this.pick);
    this.pick.prepend(icon("plus"));
    this.cancelDrag = dragTitle(this.change, this.node, (target) => swap(this.index, target));
    this.head.title = "빈 곳을 두 번 클릭해 확대 또는 복원";
    this.head.ondblclick = (e) => {
      if (e.target === this.head) toggleZoom(this.index);
    };
    this.zoom.onclick = () => toggleZoom(this.index);
    this.layout.onclick = () => layoutMenu(this);
    this.layout.setAttribute("aria-haspopup", "dialog");
    this.layout.title = "분할 및 배치 (⌃⌥L)";
    this.head.append(this.change, this.finder.button, this.zoom, this.layout, this.remove);
    const inner = el("div", "empty-inner");
    this.recentButton.onclick = fillRecent;
    inner.append(this.pick, this.recentButton);
    this.empty.append(inner);

    this.historyStatus.setAttribute("role", "status");
    this.historyStatus.hidden = true;
    this.body.append(
      this.finder.bar,
      this.stream,
      this.bottom,
      this.workerDock.node,
      this.historyStatus,
    );
    this.stream.tabIndex = 0;
    for (const type of ["click", "auxclick", "contextmenu"] as const)
      this.stream.addEventListener(type, (event) => this.openFile(event));
    this.stream.addEventListener("grid-image-size", () => this.end());
    this.stream.setAttribute("aria-label", "대화 기록");
    // At the upper edge (including a pane too short to scroll), an upward
    // wheel gesture fires no scroll event. Leave native scrolling untouched.
    this.stream.addEventListener(
      "wheel",
      (event) => {
        if (
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.defaultPrevented ||
          event.deltaY >= 0 ||
          Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
          this.stream.scrollTop > (this.historyStatus.hidden ? 1 : 600) ||
          !this.older
        )
          return;
        for (
          let node = event.target as Element | null;
          node && node !== this.stream;
          node = node.parentElement
        ) {
          if (node.scrollHeight <= node.clientHeight) continue;
          const style = getComputedStyle(node);
          if (
            /^(auto|scroll)$/.test(style.overflowY) &&
            (node.scrollTop > 0 || style.overscrollBehaviorY !== "auto")
          )
            return;
        }
        void this.fetchOlder();
      },
      { passive: true },
    );
    this.stream.addEventListener("keydown", (event) => {
      if (
        event.target === this.stream &&
        this.stream.scrollTop <= 1 &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        ["PageUp", "ArrowUp", "Home"].includes(event.key)
      )
        void this.fetchOlder();
    });
    this.stream.onscroll = () => {
      if (this.node.hidden || !this.stream.clientHeight) return;
      const top = this.stream.scrollTop;
      const gap = this.stream.scrollHeight - this.stream.clientHeight - top;
      if (gap <= 4) this.following = true;
      else if (top < this.previousTop) this.following = false;
      this.bottom.hidden = gap < 48 && this.unreadFrom === undefined;
      if (
        this.historyStatus.hidden &&
        top < this.previousTop &&
        top < 600 &&
        (!this.following || top <= 1)
      )
        void this.fetchOlder();
      if (!this.olderRequest && (top > 600 || this.following)) this.historyStatus.hidden = true;
      this.previousTop = top;
      if (
        this.following &&
        this.unreadFrom !== undefined &&
        !this.node.hidden &&
        active === this.index &&
        !document.hidden
      ) {
        this.clearUnread();
      }
    };
    this.bottom.hidden = true;
    this.bottom.onclick = () => {
      this.following = true;
      this.clearUnread();
      this.end();
    };
    this.observer = new ResizeObserver(() => this.end());
    this.observer.observe(this.stream);
    for (const type of ["click", "auxclick", "contextmenu"] as const)
      this.questions.node.addEventListener(type, (event) => this.openFile(event));
    const compose = this.compose;
    const meta = el("div", "meta");
    this.note.setAttribute("role", "status");
    this.acknowledge.type = "button";
    this.acknowledge.onclick = (event) => {
      if (!event.isTrusted || this.disposed || this.acknowledge.hidden || !writeable()) return;
      this.draft.uncertain = undefined;
      this.draft.reviewAttachments = undefined;
      this.draft.note = undefined;
      this.backup();
      this.update();
      this.input.focus({ preventScroll: true });
    };
    this.note.append(this.noteText, this.acknowledge);
    protectPaste(this.input, compose, (message) => {
      this.draft.note = message;
      this.update();
    });
    meta.append(this.workspaceButton, this.where, this.state, this.send);
    compose.append(this.reply.node, this.input, meta);
    this.workspaceButton.append(this.workspaceLabel);
    this.workspaceButton.onclick = (e) => {
      if (!e.isTrusted || e.detail > 1 || this.disposed || !this.id) return;
      const draft = this.draft;
      void this.openOriginal().catch(() => {
        if (!this.disposed && draft === this.draft) {
          draft.note = "원본 작업 공간을 열지 못했어요.";
          this.update();
        }
      });
    };
    this.foot.append(this.questions.node, this.queue.node, this.note, compose);
    this.node.append(this.head, this.empty, this.body, this.foot);
    this.input.rows = 1;
    this.input.placeholder = "무엇이든 물어보세요.";
    const remember = () => {
      if (this.loaded) this.draft.position = [this.input.selectionStart, this.input.selectionEnd];
    };
    const syncInput = () => {
      this.recalled = undefined;
      remember();
      if (this.id) {
        this.draft.text = this.input.value;
        this.draft.note = undefined;
        this.backup();
        this.update();
        this.grow();
      }
    };
    this.input.addEventListener("compositionstart", () => {
      this.editing = true;
    });
    const finishComposition = () => {
      if (!this.editing) return;
      this.editing = false;
      syncInput();
      if (this.stale) void this.refresh(true);
    };
    this.input.addEventListener("compositionend", finishComposition);
    this.input.onblur = () => {
      finishComposition();
      remember();
      void flushChat(this.draft);
    };
    this.input.onselect = remember;
    this.input.oninput = syncInput;
    this.input.onkeydown = (e) => {
      if (
        e.key === "Enter" &&
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        !this.editing &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        !menuOpen()
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (e.isTrusted && !e.repeat) void this.submit(true);
        return;
      }
      if (
        !this.editing &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        (e.key === "ArrowUp" || e.key === "ArrowDown") &&
        (this.recalled || (!this.input.value && e.key === "ArrowUp")) &&
        visualEdge(this.input, e.key === "ArrowUp" ? "start" : "end")
      ) {
        const items = this.recalled?.items ?? recallItems(this.entries);
        if (items.length) {
          e.preventDefault();
          const index = Math.min(
            items.length - 1,
            (this.recalled?.index ?? -1) + (e.key === "ArrowUp" ? 1 : -1),
          );
          this.input.value = items[index] ?? "";
          this.input.setSelectionRange(this.input.value.length, this.input.value.length);
          this.input.dispatchEvent(new InputEvent("input"));
          if (index >= 0) this.recalled = { items, index };
          return;
        }
      }
      if (
        this.editing ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.key !== "Enter" ||
        e.shiftKey ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey
      )
        return;
      e.preventDefault();
      if (e.isTrusted && !e.repeat) void this.submit();
    };
    this.send.onclick = (e) => {
      if (e.isTrusted && e.detail < 2) void this.submit();
    };
    this.update();
  }
  grow() {
    this.input.style.height = "auto";
    this.input.style.height = this.input.scrollHeight + "px";
  }
  end() {
    if (this.following && !this.disposed) {
      this.stream.scrollTop = this.stream.scrollHeight;
      this.previousTop = this.stream.scrollTop;
      this.bottom.hidden = true;
    }
  }
  clearUnread() {
    this.unreadFrom = undefined;
    this.node.removeAttribute("data-unread");
    this.bottom.classList.remove("has-unread");
    this.bottom.replaceChildren(icon("down"));
    this.stream.querySelector(".unread")?.remove();
  }
  rememberDraft() {
    if (!this.loaded) return;
    this.draft.position = [this.input.selectionStart, this.input.selectionEnd];
    if (!this.node.hidden)
      this.draft.scroll = { following: this.following, top: this.stream.scrollTop };
  }
  restoreDraft(next: Draft) {
    this.rememberDraft();
    if (hasDraft(this.draft) && !hasDraft(next) && !next.note)
      next.note = "대화가 바뀌어 이전 초안을 분리했어요.";
    this.restoring = true;
    this.backupWarning = "";
    this.draft = next;
    this.input.value = next.text;
    if (next.position) this.input.setSelectionRange(...next.position);
    if (next.reply) this.reply.set(next.reply.author, next.reply.text);
    else this.reply.clear();
    this.restoring = false;
    this.following = next.scroll?.following ?? true;
    this.previousTop = next.scroll?.top ?? 0;
    this.grow();
  }
  dispose() {
    this.rememberDraft();
    void flushChat(this.draft);
    this.finder.dispose();
    this.workerDock.dispose();
    this.cancelOlder();
    this.cancelDrag();
    if (wantFocus === this) wantFocus = undefined;
    this.disposed = true;
    this.observer.disconnect();
    this.node.remove();
  }
  update() {
    const id = this.id;
    const s = id && lookup.get(id);
    const info = s ? title(s) : this.id ? "세션 다시 선택" : "세션 선택";
    const label = info + "\n" + (s ? subtitle(s) + " · 드래그로 위치 교환" : "");
    const signature = label + (s ? s.state : "");
    if (signature !== this.lastLabel) {
      this.lastLabel = signature;
      this.change.title = label;
      this.change.replaceChildren(
        ...(s ? [dot(s.state)] : []),
        el("span", "clip", info),
        icon("swap"),
      );
      this.input.setAttribute("aria-label", info + " 메시지 입력");
      const location = s ? subtitle(s) : "";
      this.where.textContent = this.workspaceLabel.textContent = location;
      this.where.title = location;
      this.workspaceButton.title = location + " · 원본 작업 공간 열기";
    }
    const working = s && (this.observedState ?? s.state) === "working";
    this.state.textContent =
      s && !this.loaded && !this.stale
        ? "불러오는 중…"
        : s &&
            (this.observedState ?? s.state) !== "done" &&
            (this.observedState ?? s.state) !== "idle"
          ? statusLabel(this.observedState ?? s.state)
          : "";
    this.state.title = "저장된 대화 자동 갱신";
    const canOpen = this.canOpenWorkspace;
    this.workspaceButton.hidden = !this.queueView?.key;
    this.workspaceButton.disabled = !canOpen;
    this.where.hidden = !this.workspaceButton.hidden;
    this.recentButton.hidden =
      this.index !== board.slots.indexOf(null) || !online || !sessions.length;
    this.recentButton.disabled = !writeable();
    this.send.title = working
      ? "대기열에 추가 (Enter) · 즉시 전달 (⌘+Enter 또는 Ctrl+Enter)"
      : "전송 (Enter) · 줄바꿈 (Shift+Enter)";
    const mode = working ? "queued" : "send";
    if (this.send.dataset.mode !== mode) {
      this.send.dataset.mode = mode;
      this.send.setAttribute("aria-label", working ? "대기열에 추가" : "메시지 전송");
      this.send.replaceChildren(icon("send"));
    }
    this.finder.button.hidden = !s;
    this.change.disabled =
      this.remove.disabled =
      this.pick.disabled =
        !writeable() || !!(id && sending.has(id));
    this.remove.hidden = board.slots.length === 1 && !this.id;
    this.empty.hidden = !!s;
    this.body.hidden = this.foot.hidden = !s;
    const blocked = !s || doc.readOnly || !this.loaded || !!(id && sending.has(id));
    this.questions.update(this.question, canOpen);
    this.queue.update(this.queueView, canOpen);
    this.compose.hidden = this.questions.blocking();
    this.input.disabled = blocked || this.compose.hidden;
    this.reply.setDisabled(this.input.disabled);
    const issue = textWarning(this.reply.value(this.input.value));
    this.send.disabled =
      this.input.disabled ||
      !online ||
      !!this.stale ||
      !!issue ||
      !canSendDraft(this.draft, this.scope);
    if (wantFocus === this && !this.input.disabled) {
      wantFocus = undefined;
      if (this.index === active && !menuOpen() && document.activeElement === this.change)
        giveFocus(this.index);
    }
    const review = [
      this.draft.uncertain ? "전송 여부가 불확실해요. 기록을 확인한 후 다시 보내세요." : "",
      this.draft.reviewAttachments
        ? "이전 초안에서 텍스트만 복원했어요. 파일은 원본 Orca에서 첨부하세요."
        : "",
    ]
      .filter(Boolean)
      .join(" ");
    const message =
      this.stale ||
      review ||
      this.fileNotice ||
      issue ||
      this.draft.note ||
      (this.draft.scope !== this.scope
        ? "대화 연결을 확인 중이에요. 초안은 그대로 유지돼요."
        : "") ||
      (this.queueView?.cards.length ? "" : this.waitNotice);
    const warning = [message, this.backupWarning].filter(Boolean).join(" ");
    this.note.hidden = !warning;
    this.note.classList.toggle("error", !!this.stale || !!review || !!issue);
    if (this.noteText.textContent !== warning) this.noteText.textContent = warning;
    this.acknowledge.hidden = !id || !review || message !== review;
    if (!this.acknowledge.hidden) {
      const label = this.draft.uncertain ? "기록 확인함" : "내용 확인함";
      if (this.acknowledge.textContent !== label) this.acknowledge.textContent = label;
    }
  }
  async refresh(force = false) {
    const id = this.id;
    const s = id && lookup.get(id);
    if (!id || !s || this.disposed || !online || this.node.hidden) return;
    if (this.readPending) {
      this.again = this.again || force;
      return;
    }
    const stamp = s.updatedAt + "-" + s.state;
    const age = Date.now() - this.lastRead;
    const interval =
      s.state === "working" || this.observedState === "working" || this.queueView?.cards.length
        ? 440
        : this.question
          ? 800
          : this.scope
            ? 12500
            : 5000;
    if (!force && this.loaded && stamp === this.stamp && age < interval) return;
    if (!force && this.stale && age < 6500) return;
    this.readPending = true;
    try {
      const data = await readWithRetry(async () => {
        await requestSlot();
        if (this.disposed || this.id !== id || !lookup.has(id)) throw { code: "cancelled" };
        this.again = false;
        return orca.plugin.request(
          "grid.read",
          { id, limit: 100, ...(this.version ? { ifVersion: this.version } : {}) },
          { timeoutMs: 30000 },
        );
      });
      if (this.disposed || data.id !== this.id || !lookup.has(id)) return;
      this.lastRead = Date.now();
      this.stamp = stamp;
      this.stale = "";
      if (data.unchanged) return;
      if (this.editing && data.scope && this.draft.scope !== data.scope) {
        this.stale = "대화가 바뀌었어요. 입력 조합을 마치면 새 대화를 불러와요.";
        this.version = undefined;
        return;
      }
      const nextDraft = draftFor(id, data.scope);
      const first = !this.loaded || this.draft !== nextDraft;
      if (first && data.scope && data.draftKey && !doc.readOnly) {
        await restoreChat(nextDraft, JSON.stringify([storageKey, id, data.draftKey]));
        if (this.disposed || !lookup.has(id)) {
          this.again = true;
          return;
        }
      }
      if (this.scope !== data.scope) {
        this.fileNotice = "";
        this.expandedHistory = false;
        this.cancelOlder();
        this.unreadFrom = undefined;
        this.recalled = undefined;
      }
      if (first) {
        this.receipt = undefined;
        this.waitNotice = "";
        this.clearUnread();
        this.restoreDraft(nextDraft);
      }
      this.scope = data.scope;
      if (data.scope) void filesPane.resume(id, data.scope);
      if (this.expandedHistory && data.entries.length) {
        const firstId = data.entries[0].itemId;
        const overlap = firstId ? this.entries.findIndex((row) => row.itemId === firstId) : -1;
        if (overlap >= 0) data.entries = [...this.entries.slice(0, overlap), ...data.entries];
        else this.expandedHistory = false;
      }
      if (!this.expandedHistory) this.older = data.older;
      const scroll = this.stream.scrollTop;
      const edge = this.stream.getBoundingClientRect().top;
      const anchor =
        !this.following && !first
          ? Array.from(this.stream.children).find(
              (n) => n.getBoundingClientRect().bottom > edge + 1,
            )
          : undefined;
      const offset = anchor?.getBoundingClientRect().top;

      const away = !this.following || document.hidden || this.node.hidden || active !== this.index;
      if (away && !first) {
        const before = this.unreadFrom;
        this.unreadFrom = firstNew(this.entries, data.entries, before);
        if (before !== undefined && this.unreadFrom === undefined) this.clearUnread();
        if (this.unreadFrom !== undefined) {
          this.node.dataset.unread = "true";
          this.bottom.classList.add("has-unread");
          this.bottom.replaceChildren(icon("down"), document.createTextNode("새 메시지"));
        }
      }
      this.entries = data.entries;
      this.question = data.question;
      this.observedState = data.state;
      this.queueView = data.queue;
      this.version = data.version;
      this.loaded = true;
      this.renderState = {
        state: data.state ?? s.state,
        activeTurn: data.activeTurn,
        truncated: data.truncated && !this.expandedHistory,
        startedAt: data.startedAt,
        activity: data.activity,
      };
      this.renderHistory();
      this.workerDock.update(data.workers ?? [], data.scope);
      if (!this.following) {
        if (anchor?.isConnected && offset !== undefined) {
          this.stream.scrollTop += anchor.getBoundingClientRect().top - offset;
        } else this.stream.scrollTop = first ? (this.draft.scroll?.top ?? 0) : scroll;
        this.bottom.hidden =
          this.unreadFrom === undefined &&
          this.stream.scrollHeight - this.stream.scrollTop - this.stream.clientHeight < 48;
      } else this.end();
    } catch (e) {
      if (this.disposed) return;
      this.lastRead = Date.now();
      if (errorCode(e) === "cancelled" || (errorCode(e) === "rate_limited" && this.loaded)) return;
      if (errorCode(e) === "conflict" && !this.stale) this.again = true;
      this.stale = describeError(e);
      this.version = undefined;
      announce();
    } finally {
      this.readPending = false;
      if (!this.disposed) {
        this.update();
        if (!this.stale) announce();
        if (this.again) {
          this.again = false;
          void this.refresh(true);
        }
      }
    }
  }
  renderHistory() {
    renderTranscript(this.stream, this.entries, {
      ...this.renderState,
      context: this.id && this.scope ? { id: this.id, scope: this.scope } : undefined,
      onReply:
        doc.readOnly || this.draft.scope !== this.scope
          ? undefined
          : (author, text, row) => {
              if (
                this.disposed ||
                this.input.disabled ||
                !this.id ||
                !online ||
                this.stale ||
                !valid
              )
                return;
              this.reply.set(author, text, row);
              this.input.focus({ preventScroll: true });
            },
      unreadFrom: this.unreadFrom,
      older: !!this.older,
    });
    this.finder.update();
    this.observer.disconnect();
    this.observer.observe(this.stream);
    for (const row of Array.from(this.stream.children)) this.observer.observe(row);
  }
  private cancelOlder() {
    this.olderRequest?.abort();
    this.olderRequest = undefined;
    this.historyStatus.hidden = true;
  }

  private prependHistory(entries: Entry[]) {
    const stream = this.stream;
    const edge = stream.getBoundingClientRect().top;
    const anchor = Array.from(stream.children).find(
      (node) => !node.hasAttribute("hidden") && node.getBoundingClientRect().bottom > edge,
    );
    const offset = anchor?.getBoundingClientRect().top;
    const height = stream.scrollHeight,
      top = stream.scrollTop;
    this.entries = [...entries, ...this.entries];
    this.expandedHistory = true;
    this.renderState.truncated = false;
    if (this.unreadFrom !== undefined) this.unreadFrom += entries.length;
    this.renderHistory();
    if (this.following) this.end();
    else {
      if (anchor?.isConnected && offset !== undefined)
        stream.scrollTop += anchor.getBoundingClientRect().top - offset;
      else stream.scrollTop = top + stream.scrollHeight - height;
      this.previousTop = stream.scrollTop;
      this.bottom.hidden =
        this.unreadFrom === undefined &&
        stream.scrollHeight - stream.scrollTop - stream.clientHeight < 48;
    }
  }

  async fetchOlder() {
    const id = this.id,
      scope = this.scope;
    if (
      !id ||
      !scope ||
      !this.older ||
      this.olderRequest ||
      this.disposed ||
      this.node.hidden ||
      !online ||
      document.hidden ||
      muted
    )
      return;
    const controller = new AbortController();
    this.olderRequest = controller;
    const active = () =>
      !controller.signal.aborted &&
      !this.disposed &&
      !this.node.hidden &&
      !document.hidden &&
      !muted &&
      this.scope === scope &&
      this.id === id;
    this.following = false;
    this.historyStatus.textContent = "이전 대화 불러오는 중…";
    this.historyStatus.hidden = false;
    let failed = false;
    const seen = new Set<string>();
    try {
      // Some pages consist entirely of bookkeeping or records already displayed.
      // Skip them, but bound the work done for a single gesture.
      while (active() && this.older && seen.size < 8) {
        const token: string = this.older;
        if (seen.has(token)) {
          this.older = undefined;
          break;
        }
        seen.add(token);
        const result: OlderPage | undefined = await readWithRetry(
          async (): Promise<OlderPage | undefined> => {
            await requestSlot();
            if (!active() || this.older !== token) return;
            return orca.plugin.request("grid.older", { id, token }, { signal: controller.signal });
          },
        );
        if (!active()) return;
        if (this.older !== token) continue;
        if (!result || result.id !== id || result.scope !== scope) return;
        const ids = new Set(this.entries.map((entry) => entry.itemId));
        const rows = result.entries.filter(({ itemId }) => {
          if (!itemId || ids.has(itemId)) return false;
          ids.add(itemId);
          return true;
        });
        this.older = result.older && !seen.has(result.older) ? result.older : undefined;
        if (rows.length || !this.older) {
          this.prependHistory(rows);
          break;
        }
        this.expandedHistory = true;
        if (this.following) break;
      }
    } catch {
      if (active() && this.older && seen.has(this.older)) {
        failed = true;
        this.historyStatus.textContent =
          "이전 대화를 불러오지 못했어요. 위로 스크롤하면 다시 시도합니다.";
      }
    } finally {
      if (this.olderRequest === controller) {
        this.olderRequest = undefined;
        this.historyStatus.hidden = !failed;
        if (this.stream.scrollHeight <= this.stream.clientHeight) this.following = true;
      }
    }
  }
  receipt?: string;
  waitNotice = "";
  async followTurn(id: string, requestId: string) {
    this.receipt = requestId;
    try {
      while (
        !this.disposed &&
        !this.node.hidden &&
        !document.hidden &&
        this.receipt === requestId
      ) {
        const status = await orca.plugin.request(
          "grid.wait",
          { id, requestId },
          { timeoutMs: 15000 },
        );
        if (
          this.disposed ||
          this.node.hidden ||
          document.hidden ||
          this.receipt !== requestId ||
          status.id !== id
        )
          return;
        if (status.done) {
          this.receipt = undefined;
          if (!sending.has(id) && !this.draft.uncertain) {
            this.draft.note =
              status.outcome === "success"
                ? undefined
                : status.outcome === "failure"
                  ? "작업 실패 · 원본 채팅을 확인하세요."
                  : "작업이 취소됐어요.";
          }
          void this.refresh(true);
          void poll(true);
          return;
        }
        if (!sending.has(id) && !this.draft.uncertain) {
          const note = status.blockedOn
            ? "원본 채팅에서 응답이 필요해요."
            : status.stage === "queued"
              ? "대기열에서 기다리는 중"
              : "";
          this.waitNotice = note;
          this.update();
        }
      }
    } catch {
      // Older hosts and expired receipts fall back to the ordinary snapshot loop.
    } finally {
      if (!this.disposed && (!this.receipt || this.receipt === requestId)) {
        this.waitNotice = "";
        this.update();
      }
    }
  }
  async submit(steer = false) {
    const id = this.id;
    const owner = this.draft;
    const draft = this.input.value;
    if (
      !id ||
      this.disposed ||
      this.editing ||
      this.send.disabled ||
      !writeable() ||
      !online ||
      this.stale ||
      !lookup.has(id) ||
      sending.has(id) ||
      !canSendDraft(owner, this.scope)
    )
      return;
    const text = this.reply.value(draft);
    if (!draft.trim() || textWarning(text)) return;
    const wasFocused =
      this.input === document.activeElement || this.send === document.activeElement;
    this.receipt = undefined;
    this.waitNotice = "";
    sending.add(id);
    owner.note = "전송 중…";
    controls();
    try {
      const response = await orca.plugin.request(
        "grid.send",
        {
          id,
          text,
          nonce: newId(),
          ...(owner.scope !== undefined ? { scope: owner.scope } : {}),
          ...(steer ? { steer: true } : {}),
        },
        { timeoutMs: 32000 },
      );
      if (!response.accepted || response.id !== id) throw Error();
      owner.text = "";
      owner.reply = undefined;
      owner.note = undefined;
      owner.position = undefined;
      this.backup(owner);
      if (owner !== this.draft || this.disposed) return;
      this.reply.clear();
      this.recalled = undefined;
      if (this.input.value === draft) this.input.value = "";
      const receipt =
        response.delivery === "admitted_queued"
          ? steer
            ? "전달 요청됨"
            : "대기열에 추가했어요."
          : "전송됨";
      owner.note = receipt;
      if (response.requestId) void this.followTurn(id, response.requestId);
      this.clearUnread();
      this.following = true;
      setTimeout(() => {
        if (owner.note === receipt) {
          owner.note = undefined;
          controls();
        }
      }, 3500);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (["invalid_params", "not_permitted", "too_large"].includes(code || ""))
        owner.note = describeError(e);
      else {
        owner.uncertain = true;
        owner.note = undefined;
        this.backup(owner);
      }
    } finally {
      sending.delete(id);
      controls();
      if (!this.disposed) {
        this.grow();
        if (
          wasFocused &&
          owner === this.draft &&
          active === this.index &&
          !menuOpen() &&
          !rail.node.contains(document.activeElement)
        )
          this.input.focus({ preventScroll: true });
      }
      void poll(true);
    }
  }
}

function position() {
  disposeLayout();
  cells.forEach((cell, i) => {
    const hidden = cell.node.hidden;
    cell.node.hidden = zoomed && i !== active;
    if (hidden && !cell.node.hidden) void cell.refresh(true);
    cell.node.classList.toggle("zoomed", zoomed && i === active);
    cell.zoom.hidden = cells.length === 1;
    const name = zoomed ? "원래 크기로 복원" : "확대";
    cell.zoom.setAttribute("aria-label", name);
    cell.zoom.title = name + " (⌃⌥Enter)";
    cell.zoom.replaceChildren(icon(zoomed ? "shrink" : "zoom"));
  });
  const shown = cells.filter((c) => !c.node.hidden);
  const n = shown.length;
  if (!n) return;
  if (railButton.parentElement !== shown[0].head) shown[0].head.prepend(railButton);
  root.style.minWidth = (n === 4 ? 2 : Math.min(3, n)) * 190 + "px";
  root.style.minHeight = (n > 3 ? 2 : 1) * 185 + "px";
  disposeLayout = layoutGrid(
    root,
    shown.map((c) => c.node),
    validSplits(n, board.splits[n]),
    (cuts) => {
      if (!valid || doc.readOnly) return;
      board.splits[n] = cuts;
      persist();
    },
  );
}
function draw() {
  menuClose?.();
  dismissPicker?.();
  dismissPicker = undefined;
  const previous = new Set(cells);
  cells = board.slots.map((ref, index) => {
    const old = Array.from(previous).find((c) => c.id === ref);
    const cell = old ?? new Cell(index, ref);
    previous.delete(cell);
    cell.node.dataset.slot = String(index);
    cell.index = index;
    if (!old) root.append(cell.node);
    return cell;
  });
  previous.forEach((c) => c.dispose());
  position();
  focus(Math.min(active, cells.length - 1));
  controls();
  for (const c of cells) {
    c.grow();
    void c.refresh();
  }
}
function receiveLayout(next: Board) {
  const selected = cells[active];
  const index = selected?.id ? next.slots.indexOf(selected.id) : -1;
  if (index < 0 && selected && document.hasFocus() && selected.input === document.activeElement)
    return false;
  if (index < 0) zoomed = false;
  active = index >= 0 ? index : Math.min(active, next.slots.length - 1);
  board = next;
  draw();
  return true;
}

function canReceiveLayout() {
  return (
    valid &&
    !muted &&
    !saving &&
    !saveError &&
    !document.hidden &&
    !sending.size &&
    !menuOpen() &&
    !root.matches(".dragging") &&
    !root.querySelector("[data-grid-divider]:active, .choose:active") &&
    !cells.some((c) => c.editing)
  );
}

async function load(text: string) {
  const gen = ++revision;
  sharedLayout?.dispose();
  sharedLayout = undefined;
  saving = false;
  zoomed = false;
  menuClose?.();
  valid = false;
  dismissPicker?.();
  dismissPicker = undefined;
  disposeLayout();
  cells.forEach((c) => c.dispose());
  cells = [];
  saveError = "";
  operationError = "";
  const seed = parseBoard(text);
  if (!seed) {
    controls();
    return;
  }
  try {
    const restored = await restore(orca.storage, seed);
    if (gen !== revision) return;
    storageKey = layoutKey(seed);
    board = restored;
    const index = await orca.storage.get(focusKey()).catch(() => null);
    if (gen !== revision) return;
    active =
      typeof index === "number" &&
      Number.isInteger(index) &&
      index >= 0 &&
      index < board.slots.length
        ? index
        : 0;
  } catch {
    if (gen !== revision) return;
    saveError = "저장된 배치를 읽지 못했어요. 새로고침 버튼으로 다시 시도하세요.";
    controls();
    return;
  }
  valid = true;
  if (!doc.readOnly) void filesPane.restore(storageKey);
  draw();
  if (!seed.slots.some(Boolean)) {
    sharedLayout = followLayout(
      orca.storage,
      storageKey,
      canReceiveLayout,
      () => board,
      receiveLayout,
    );
    sharedLayout.refresh();
  }
}
function poll(force = false): Promise<void> {
  if (listFlight) return listFlight;
  listFlight = (async () => {
    try {
      const data = await readWithRetry(async () => {
        await requestSlot();
        return orca.plugin.request("grid.list", force ? { fresh: true } : {}, {
          timeoutMs: 16000,
        });
      });
      partial = !!data.partial;
      sessions = data.sessions;
      lookup = new Map(sessions.map((x) => [x.id, x]));
      online = true;
      lastList = Date.now();
      connectionError = "";
    } catch (e) {
      lastList = Date.now();
      if (online && errorCode(e) === "rate_limited") return;
      online = false;
      connectionError = describeError(e);
    } finally {
      listFlight = undefined;
      controls();
    }
    for (const c of cells) void c.refresh(force);
  })();
  return listFlight;
}
sync.onclick = () => {
  if (saveError) {
    if (valid) persist();
    else void load(doc.value);
  }
  void poll(true);
};
registerGridShortcut((message) => {
  operationError = message;
  announce();
  setTimeout(() => {
    if (operationError === message) {
      operationError = "";
      announce();
    }
  }, 6000);
});
doc.onReplace((value) => void load(value));
async function tick() {
  if (muted) return;
  if (!document.hidden && valid) {
    sharedLayout?.resume();
    for (const c of cells) {
      if (c.node.hidden) continue;
      refreshElapsed(c.stream);
      refreshWorkerClocks(c.body);
    }
    if (Date.now() - lastList >= (online ? 3500 : 12000)) void poll();
    else for (const c of cells) void c.refresh();
  }
  if (!muted)
    setTimeout(
      tick,
      document.hidden
        ? 4500
        : cells.some(
              (c) =>
                c.id &&
                !c.node.hidden &&
                ((c.observedState ?? lookup.get(c.id)?.state) === "working" ||
                  !!(c.queueView?.pause && c.queueView.cards.length)),
            )
          ? 450
          : 1850,
    );
}
async function flushDrafts() {
  await Promise.allSettled([filesPane.flush(), ...cells.map((c) => flushChat(c.draft))]);
}
const draftFlush = orca.on?.("editor.flush", flushDrafts);
window.addEventListener("blur", () => void flushDrafts());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) void flushDrafts();
  else {
    sharedLayout?.refresh();
    void poll(true);
  }
});
window.addEventListener("focus", () => sharedLayout?.refresh());
window.addEventListener(
  "pagehide",
  () => {
    void flushDrafts();
    draftFlush?.dispose();
    muted = true;
    sharedLayout?.dispose();
    disposeLayout();
    cells.forEach((c) => c.dispose());
    filesPane.dispose();
    doc.dispose();
  },
  { once: true },
);
if (!compact.matches && (await orca.storage.get(railKey).catch(() => null)) === true)
  showRail(true, false);
await load(doc.value);
await poll();
void tick();
