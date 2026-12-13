import {
  byPin,
  pinned,
  pinKey,
  readPinned,
  sessionMenu,
  sessionCss,
  workspaceGroup,
} from "./session-actions";
import { glyph } from "./glyph";
import { element as el } from "./markdown";
import { label } from "./picker";
import { statusLabel, type Session } from "./protocol";
import { button, dot, icon, subtitle, title } from "./view";

export function createRail(
  pick: (s: Session) => void,
  close: () => void,
  refresh: (id?: string) => Promise<void>,
) {
  const node = el("aside", "session-rail");
  node.setAttribute("aria-label", "그리드 세션");
  const header = el("div", "rail-head");
  const target = el("span", "rail-target");
  target.setAttribute("aria-live", "polite");
  const collapse = button("세션 목록 접기", "icon", "close");
  collapse.onclick = close;
  const reopenButton = button("최근에 뺀 채팅 다시 열기 (⌘⇧T)", "icon rail-reopen");
  reopenButton.replaceChildren(glyph("M3 12a9 9 0 1 1 3 7M3 5v7h6M12 7v5l4 2"));
  reopenButton.hidden = true;
  reopenButton.onclick = (e) => {
    if (e.isTrusted) reopen();
  };
  header.append(icon("grid"), el("span", "", "그리드"), target, reopenButton, collapse);
  const field = el("div", "rail-search");
  const search = el("input");
  search.autocomplete = "off";
  search.spellcheck = false;
  search.placeholder = "세션 검색";
  search.setAttribute("aria-label", "그리드 세션 검색");
  const list = el("div", "rail-list");
  list.id = "grid-rail-list";
  search.setAttribute("aria-controls", list.id);
  field.append(icon("search"), search);
  const notice = el("div", "rail-notice");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  node.append(header, field, list, notice);
  let partial = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function notify(message = "") {
    clearTimeout(timer);
    notice.textContent = message || (partial ? "일부 작업 공간의 세션이 목록에서 빠졌어요." : "");
    notice.hidden = !notice.textContent;
    if (message) timer = setTimeout(() => notify(), 5500);
  }

  let sessions: Session[] = [];
  let slots: (string | null)[] = [];
  let active = 0;
  let writable = false;
  const rows = new Map<
    string,
    { row: HTMLButtonElement; mark: HTMLElement; more: HTMLButtonElement }
  >();
  let sending: ReadonlySet<string> = new Set();
  let dirty = false;
  let loadingPins = true;
  let pinning = Promise.resolve();
  const removed: string[] = [];
  function remember(id: string) {
    const index = removed.indexOf(id);
    if (index >= 0) removed.splice(index, 1);
    removed.unshift(id);
    if (removed.length > 32) removed.pop();
  }
  function recoverable() {
    for (const id of removed) {
      if (!slots.includes(id)) {
        const s = sessions.find((row) => row.id === id);
        if (s) return s;
      }
    }
  }
  function busy() {
    const id = slots[active];
    return !!id && sending.has(id);
  }
  function reopen() {
    const s = recoverable();
    if (!s || !writable || busy()) return false;
    pick(s);
    return true;
  }
  function refreshPins(value: unknown) {
    pinned.clear();
    for (const id of readPinned(value)) pinned.add(id);
    dirty = true;
    if (!node.hidden) draw();
  }
  void orca.storage
    .get(pinKey)
    .then(refreshPins)
    .catch(() => {})
    .finally(() => {
      loadingPins = false;
    });
  async function togglePin(id: string) {
    if (loadingPins) throw Error("busy");
    const next = readPinned(await orca.storage.get(pinKey));
    if (next.has(id)) next.delete(id);
    else if (next.size >= 128) {
      notify("Grid에 고정한 채팅을 먼저 해제하세요.");
      return;
    } else next.add(id);
    const data = JSON.stringify([...next]);
    await orca.storage.set(pinKey, data);
    refreshPins(data);
  }

  function markSlots() {
    const text = active + 1 + "번 칸";
    if (target.textContent !== text) target.textContent = text;
    reopenButton.hidden = !recoverable();
    reopenButton.disabled = !writable || busy();
    for (const [id, { row, mark, more }] of rows) {
      const index = slots.indexOf(id);
      const current = index === active;
      row.setAttribute("aria-current", String(current));
      row.disabled = !writable || (busy() && index === -1);
      more.disabled = !writable || sending.has(id);
      mark.hidden = index < 0;
      mark.textContent = index < 0 ? "" : current ? "현재" : index + 1 + "번 칸";
    }
  }

  function draw(reset = false) {
    dirty = false;
    const focus = document.activeElement;
    const focused = [...rows].find(([, item]) => item.row === focus)?.[0];
    const top = reset ? 0 : list.scrollTop;
    const terms = search.value.trim().toLowerCase().split(/\s+/);
    const groups = new Map<string, HTMLElement>();
    rows.clear();
    for (const s of byPin(sessions, pinned)) {
      const text = [title(s), subtitle(s), label(s), s.id].join(" ").toLowerCase();
      if (!terms.every((term) => text.includes(term))) continue;
      const name = label(s);
      const key = workspaceGroup(s);
      let group = groups.get(key);
      if (!group) {
        group = el("section", "rail-group");
        group.setAttribute("aria-label", name);
        const heading = el("div", "rail-heading clip", name);
        heading.title = name;
        group.append(heading);
        groups.set(key, group);
      }
      const row = button(title(s), "rail-session");
      const state = statusLabel(s.state);
      row.title = [title(s), name, s.agent, state].filter(Boolean).join(" · ");
      row.removeAttribute("aria-label");
      const mark = el("span", "rail-mark");
      const indicator = dot(s.state);
      indicator.setAttribute("role", "img");
      indicator.setAttribute("aria-label", state);
      row.replaceChildren(indicator, el("span", "clip", title(s)), mark);
      if (pinned.has(s.id)) {
        const pin = glyph("M12 17v5M5 17h14l-3-5V5l1-2H7l1 2v7Z");
        pin.classList.add("rail-pin");
        row.insertBefore(pin, mark);
        row.title += " · Grid에 고정";
      }
      row.onclick = () => {
        if (writable && !row.disabled) pick(s);
      };
      const more = button(title(s) + " 세션 메뉴", "icon rail-more");
      more.replaceChildren(glyph("M5 12h.01M12 12h.01M19 12h.01"));
      more.setAttribute("aria-haspopup", "dialog");
      function menu() {
        if (!writable || sending.has(s.id)) return;
        const index = active,
          prior = slots[active];
        const canRun = () =>
          writable &&
          !sending.has(s.id) &&
          sessions.some(
            (next) =>
              next.id === s.id &&
              workspaceGroup(next) === key &&
              next.agent === s.agent &&
              next.title === s.title,
          );
        sessionMenu(more, s, {
          canRun,
          pin: () => {
            const write = pinning.then(() => togglePin(s.id));
            pinning = write.catch(() => {});
            return write;
          },
          notify,
          refresh: async (id) => {
            const replace = id && index === active && slots[active] === prior && !busy();
            await refresh(replace ? id : undefined);
            if (id && !slots.includes(id))
              notify("새 채팅을 만들었어요. 세션 목록에서 선택하세요.");
          },
        });
      }
      more.onclick = (e) => {
        if (e.isTrusted) menu();
      };
      row.oncontextmenu = (e) => {
        if (e.isTrusted) {
          e.preventDefault();
          menu();
        }
      };
      const wrap = el("div", "rail-row");
      wrap.append(row, more);
      group.append(wrap);
      rows.set(s.id, { row, mark, more });
    }
    list.replaceChildren(...groups.values());
    if (!rows.size) {
      const empty = el(
        "div",
        "picker-empty",
        sessions.length ? "검색 결과가 없습니다." : "열린 채팅이 없습니다.",
      );
      empty.setAttribute("role", "status");
      list.append(empty);
    }
    markSlots();
    list.scrollTop = top;
    if (focused) (rows.get(focused)?.row ?? search).focus({ preventScroll: true });
  }

  search.oninput = () => draw(true);
  node.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!search.value) return close();
      search.value = "";
      draw(true);
      search.focus();
      return;
    }
    if (!writable || !rows.size || e.target === collapse) return;
    const items = [...rows.values()].map(({ row }) => row).filter((row) => !row.disabled);
    if (!items.length || !(e.target === search || items.includes(e.target as HTMLButtonElement)))
      return;
    if (e.key === "Enter" && e.target === search) {
      e.preventDefault();
      if (!e.repeat) items[0].click();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const i = items.indexOf(e.target as HTMLButtonElement);
      const next = e.key === "ArrowDown" ? i + 1 : i < 0 ? items.length - 1 : i - 1;
      (items[next] ?? search).focus();
    }
  };

  function update(
    next: Session[],
    selected: (string | null)[],
    index: number,
    enabled: boolean,
    incomplete = false,
    inFlight: ReadonlySet<string> = new Set(),
  ) {
    if (incomplete !== partial) {
      partial = incomplete;
      notify();
    }
    sending = inFlight;
    const changed =
      next.length !== sessions.length ||
      next.some((s, i) => {
        const prev = sessions[i];
        return (
          s.id !== prev.id ||
          s.title !== prev.title ||
          s.project !== prev.project ||
          s.workspace !== prev.workspace ||
          s.projectId !== prev.projectId ||
          s.workspaceId !== prev.workspaceId ||
          s.disambiguator !== prev.disambiguator ||
          s.agent !== prev.agent ||
          s.state !== prev.state
        );
      });
    sessions = next;
    slots = selected;
    active = index;
    writable = enabled;
    if (node.hidden) {
      dirty = dirty || changed;
      return;
    }
    if (changed || dirty || !list.childElementCount) draw();
    else markSlots();
  }
  return { node, search, update, remember, reopen };
}

export const railCss =
  sessionCss +
  `
.session-rail{display:flex;flex-direction:column;flex:none;width:clamp(180px,23vw,226px);min-height:0;height:100%;border-right:1px solid var(--line);background:var(--orca-sidebar,var(--bg));color:var(--orca-sidebar-foreground,var(--fg))}
.rail-head,.rail-search{display:flex;align-items:center;gap:7px;flex:none;padding:0 8px 0 12px}
.rail-head{height:36px;white-space:nowrap;font-size:12px;font-weight:550;border-bottom:1px solid var(--line)}
.rail-target,.rail-mark,.rail-heading{font-size:11px;color:var(--muted)}
.rail-target,.rail-mark{margin-left:auto;font-weight:400}
.rail-mark{flex:none}
.rail-search{height:34px;color:var(--muted);border-bottom:1px solid var(--line)}
.rail-search input{min-width:0;flex:1;color:var(--fg);font-size:12px}
.rail-search:focus-within{color:var(--fg);border-color:var(--muted)}
.rail-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:0 5px 8px}
.rail-heading{padding:11px 7px 3px;font-weight:550}
.rail-row{display:flex;align-items:center;position:relative}
.rail-row .rail-more{position:absolute;right:2px;opacity:0;pointer-events:none;padding:3px;flex:none}
.rail-row .rail-more svg{stroke-width:4;stroke-linecap:round}
.rail-row:is(:hover,:focus-within) .rail-more{opacity:1;pointer-events:auto}
.rail-row:is(:hover,:focus-within) .rail-session{padding-right:24px}
.rail-row .rail-pin{width:12px;height:12px;color:var(--muted);flex:none}
.rail-notice{font-size:11px;color:var(--muted);padding:6px 9px;border-top:1px solid var(--line);overflow-wrap:anywhere}
.rail-head .rail-reopen{padding:1px}
@media(max-width:890px){.rail-head:has(.rail-reopen:not([hidden]))>svg{display:none}}
.rail-session .clip{min-width:0}
.rail-session{display:flex;min-width:0;justify-content:flex-start;width:100%;gap:7px;text-align:left;min-height:28px;font-size:13px}
.rail-session[aria-current=true]{background:color-mix(in srgb,var(--fg) 9%,var(--bg));font-weight:500}
.rail-session[aria-current=true] .rail-mark{color:inherit}
`;
