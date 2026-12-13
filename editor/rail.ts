import { element as el } from "./markdown";
import { label } from "./picker";
import { statusLabel, type Session } from "./protocol";
import { button, dot, icon, subtitle, title } from "./view";

export function createRail(pick: (s: Session) => void, close: () => void) {
  const node = el("aside", "session-rail");
  node.setAttribute("aria-label", "그리드 세션");
  const header = el("div", "rail-head");
  const target = el("span", "rail-target");
  target.setAttribute("aria-live", "polite");
  const collapse = button("세션 목록 접기", "icon", "close");
  collapse.onclick = close;
  header.append(icon("grid"), el("span", "", "그리드"), target, collapse);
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
  node.append(header, field, list);

  let sessions: Session[] = [];
  let slots: (string | null)[] = [];
  let active = 0;
  let writable = false;
  const rows = new Map<string, { row: HTMLButtonElement; mark: HTMLElement }>();

  function markSlots() {
    const text = active + 1 + "번 칸";
    if (target.textContent !== text) target.textContent = text;
    for (const [id, { row, mark }] of rows) {
      const index = slots.indexOf(id);
      const current = index === active;
      row.setAttribute("aria-current", String(current));
      row.disabled = !writable;
      mark.hidden = index < 0;
      mark.textContent = index < 0 ? "" : current ? "현재" : index + 1 + "번 칸";
    }
  }

  function draw(reset = false) {
    const focus = document.activeElement;
    const focused = [...rows].find(([, item]) => item.row === focus)?.[0];
    const top = reset ? 0 : list.scrollTop;
    const terms = search.value.trim().toLowerCase().split(/\s+/);
    const groups = new Map<string, HTMLElement>();
    rows.clear();
    for (const s of sessions) {
      const text = [title(s), subtitle(s), s.id].join(" ").toLowerCase();
      if (!terms.every((term) => text.includes(term))) continue;
      const name = label(s);
      let group = groups.get(name);
      if (!group) {
        group = el("section", "rail-group");
        group.setAttribute("aria-label", name);
        const heading = el("div", "rail-heading clip", name);
        heading.title = name;
        group.append(heading);
        groups.set(name, group);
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
      row.onclick = () => {
        if (writable) pick(s);
      };
      group.append(row);
      rows.set(s.id, { row, mark });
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
    const items = [...rows.values()].map(({ row }) => row);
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

  function update(next: Session[], selected: (string | null)[], index: number, enabled: boolean) {
    const changed =
      next.length !== sessions.length ||
      next.some((s, i) => {
        const prev = sessions[i];
        return (
          s.id !== prev.id ||
          s.title !== prev.title ||
          s.project !== prev.project ||
          s.workspace !== prev.workspace ||
          s.agent !== prev.agent ||
          s.state !== prev.state
        );
      });
    sessions = next;
    slots = selected;
    active = index;
    writable = enabled;
    if (changed || !list.childElementCount) draw();
    else markSlots();
  }
  return { node, search, update };
}

export const railCss = `
.session-rail{display:flex;flex-direction:column;flex:none;width:clamp(180px,23vw,226px);min-height:0;height:100%;border-right:1px solid var(--line);background:var(--orca-sidebar,var(--bg));color:var(--orca-sidebar-foreground,var(--fg))}
.rail-head,.rail-search{display:flex;align-items:center;gap:7px;flex:none;padding:0 8px 0 12px}
.rail-head{height:36px;font-size:12px;font-weight:550;border-bottom:1px solid var(--line)}
.rail-target,.rail-mark,.rail-heading{font-size:11px;color:var(--muted)}
.rail-target,.rail-mark{margin-left:auto;font-weight:400}
.rail-mark{flex:none}
.rail-search{height:34px;color:var(--muted);border-bottom:1px solid var(--line)}
.rail-search input{min-width:0;flex:1;color:var(--fg);font-size:12px}
.rail-search:focus-within{color:var(--fg);border-color:var(--muted)}
.rail-list{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:0 5px 8px}
.rail-heading{padding:11px 7px 3px;font-weight:550}
.rail-session{display:flex;justify-content:flex-start;width:100%;gap:7px;text-align:left;min-height:28px;font-size:13px}
.rail-session[aria-current=true]{background:color-mix(in srgb,var(--fg) 9%,var(--bg));font-weight:500}
.rail-session[aria-current=true] .rail-mark{color:inherit}
`;
