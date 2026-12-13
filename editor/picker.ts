import { byPin, pinned, workspaceGroup } from "./session-actions";
import { element as el } from "./markdown";
import { statusLabel, type Session } from "./protocol";
import { button, dot, icon, subtitle, title } from "./view";

export function label(s: Session) {
  const base =
    [s.project, s.workspace].filter((v, i, a) => v && a.indexOf(v) === i).join(" · ") ||
    "기타 작업 공간";
  return s.disambiguator ? base + " · " + s.disambiguator : base;
}

function ago(ts: number) {
  if (!ts) return "";
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return "방금";
  if (mins < 60) return mins + "분 전";
  if (mins < 1440) return Math.floor(mins / 60) + "시간 전";
  if (mins < 10080) return Math.floor(mins / 1440) + "일 전";
  return new Date(ts).toLocaleDateString("ko-KR", { month: "short", day: "numeric" });
}

export function picker(
  sessions: Session[],
  selected: (string | null)[],
  pick: (s: Session) => void,
  origin: HTMLElement,
  partial = false,
): () => void {
  const pane = origin.closest<HTMLElement>("[data-slot]");
  const anchor = pane?.querySelector<HTMLElement>(".choose") ?? origin;
  const current = selected[Number(pane?.dataset.slot)];
  const active = sessions.find((s) => s.id === current);
  const groups = new Map<string, Session[]>();
  if (active) groups.set(workspaceGroup(active), []);
  for (const s of byPin(
    [...sessions].sort((a, b) => b.updatedAt - a.updatedAt),
    pinned,
  )) {
    const key = workspaceGroup(s);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(s);
  }

  const box = el("section", "picker");
  box.setAttribute("aria-label", "세션 선택");
  const header = el("div", "picker-search");
  const input = el("input");
  input.placeholder = "작업 공간, 세션 또는 에이전트 검색";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-label", "세션 검색");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "true");
  const close = button("닫기", "icon", "close");
  const list = el("div", "picker-list");
  list.id = "grid-session-options";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "세션 목록");
  input.setAttribute("aria-controls", list.id);
  header.append(icon("search"), input, close);
  box.append(header, list);
  if (partial)
    box.append(el("div", "picker-partial", "일부 작업 공간의 세션이 목록에서 빠졌어요."));
  let cursor = -1;
  const choices: { row: HTMLElement; session: Session }[] = [];
  const events = new AbortController();
  const { signal } = events;
  const dismiss = (restore = true) => {
    if (signal.aborted) return;
    events.abort();
    box.remove();
    origin.setAttribute("aria-expanded", "false");
    if (restore && origin.isConnected) origin.focus({ preventScroll: true });
  };
  function choose(s: Session) {
    if (signal.aborted) return;
    dismiss();
    pick(s);
  }
  function position() {
    if (!anchor.isConnected) return dismiss(false);
    const rect = anchor.getBoundingClientRect();
    const margin = 6;
    const below = window.innerHeight - rect.bottom - 4 - margin;
    const above = rect.top - 4 - margin;
    const flip = below < 340 && above > below;
    const height = Math.min(
      430,
      Math.max(150, flip ? above : below),
      window.innerHeight - 2 * margin,
    );
    const width = Math.min(398, window.innerWidth - 2 * margin);
    box.style.width = width + "px";
    box.style.maxHeight = height + "px";
    box.style.left =
      Math.max(margin, Math.min(rect.left, window.innerWidth - margin - width)) + "px";
    const offset = Math.max(
      margin,
      Math.min(
        flip ? window.innerHeight - rect.top + 4 : rect.bottom + 4,
        window.innerHeight - height - margin,
      ),
    );
    box.style.top = flip ? "auto" : offset + "px";
    box.style.bottom = flip ? offset + "px" : "auto";
  }
  function highlight(index: number, scroll: boolean) {
    if (!choices.length) return;
    choices[cursor]?.row.setAttribute("aria-selected", "false");
    cursor = (index + choices.length) % choices.length;
    const row = choices[cursor].row;
    row.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", row.id);
    if (scroll) {
      const bounds = list.getBoundingClientRect();
      const position = row.getBoundingClientRect();
      if (position.top < bounds.top) list.scrollTop -= bounds.top - position.top + 4;
      else if (position.bottom > bounds.bottom)
        list.scrollTop += position.bottom - bounds.bottom + 4;
    }
  }
  function draw() {
    const words = input.value.toLowerCase().trim().split(/\s+/);
    choices.length = 0;
    cursor = -1;
    list.replaceChildren();
    input.removeAttribute("aria-activedescendant");
    for (const group of groups.values()) {
      if (!group.length) continue;
      const name = label(group[0]);
      const section = el("div", "picker-group");
      section.setAttribute("role", "group");
      section.setAttribute("aria-label", name);
      const heading = el("div", "clip picker-heading", name);
      heading.setAttribute("aria-hidden", "true");
      section.append(heading);
      for (const s of group) {
        const text = [title(s), subtitle(s), name, s.id].join(" ").toLowerCase();
        if (!words.every((term) => text.includes(term))) continue;
        const row = el("div", "result");
        const index = choices.length;
        row.id = list.id + "-" + index;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", "false");
        const content = el("div", "picker-content");
        const caption = [
          pinned.has(s.id) ? "고정" : "",
          s.agent,
          statusLabel(s.state),
          ago(s.updatedAt),
        ]
          .filter(Boolean)
          .join(" · ");
        content.append(
          el("div", "clip picker-name", title(s)),
          el("div", "clip picker-caption", caption),
        );
        row.title = title(s) + "\n" + name + " · " + caption;
        row.append(dot(s.state), content);
        const where = selected.indexOf(s.id);
        if (where >= 0)
          row.append(el("span", "picker-open", current === s.id ? "현재" : where + 1 + "번 칸"));
        if (s.id === current) row.dataset.current = "true";
        row.onpointermove = () => {
          if (cursor !== index) highlight(index, false);
        };
        row.onmousedown = (e) => e.preventDefault();
        row.onclick = () => choose(s);
        section.append(row);
        choices.push({ row, session: s });
      }
      if (section.childElementCount > 1) list.append(section);
    }
    if (!choices.length) {
      const empty = el(
        "div",
        "picker-empty",
        sessions.length ? "검색 결과가 없습니다." : "Orca에서 채팅을 먼저 시작하세요.",
      );
      empty.setAttribute("role", "status");
      list.append(empty);
    }
    list.scrollTop = 0;
    highlight(0, false);
  }
  close.onclick = () => dismiss();
  input.oninput = draw;
  box.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
      return;
    }
    if (e.target !== input) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      highlight(cursor + (e.key === "ArrowDown" ? 1 : -1), true);
    } else if (e.key === "Enter" && choices[cursor]) {
      e.preventDefault();
      choose(choices[cursor].session);
    }
  };
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!box.contains(e.target as Node) && !origin.contains(e.target as Node)) dismiss(false);
    },
    { capture: true, signal },
  );
  document.addEventListener(
    "focusin",
    (e) => {
      if (!box.contains(e.target as Node) && !origin.contains(e.target as Node)) dismiss(false);
    },
    { capture: true, signal },
  );
  window.addEventListener("resize", position, { signal });
  document.addEventListener(
    "scroll",
    (e) => {
      if (e.target !== list) position();
    },
    { capture: true, signal },
  );
  origin.setAttribute("aria-haspopup", "listbox");
  origin.setAttribute("aria-expanded", "true");
  document.body.append(box);
  position();
  draw();
  input.focus({ preventScroll: true });
  return () => dismiss();
}

export const pickerCss = `
.picker{position:fixed;z-index:90;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--line);border-radius:10px;background:var(--orca-popover,var(--bg));color:var(--orca-popover-foreground,var(--fg));box-shadow:0 6px 24px #0002,0 1px 3px #0001;font:13px/1.45 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}
.picker-search{display:flex;align-items:center;gap:7px;flex:none;padding:6px 8px 6px 12px;border-bottom:1px solid var(--line);color:var(--muted)}
.picker-search input{min-width:0;flex:1;height:26px;padding:0;background:transparent;color:var(--fg);border:0;outline:none;font:inherit}
.picker-list{overflow-y:auto;min-height:0;padding:4px;overscroll-behavior:contain;scrollbar-width:thin}
.picker-heading,.picker-caption,.picker-open{color:var(--muted);font-size:11px}
.picker-heading{padding:7px 8px 3px;font-weight:550}
.picker-group+.picker-group{border-top:1px solid var(--line);margin-top:4px}
.picker .result{display:flex;align-items:center;gap:9px;cursor:pointer;user-select:none;padding:5px 9px;line-height:1.5;border-radius:6px}
.picker .result[data-current=true]{background:var(--hover)}
.picker .result[aria-selected=true]{background:color-mix(in srgb,currentColor 8%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 11%,transparent)}
.picker-content{flex:1;min-width:0}
.picker-name{font-size:12px;font-weight:500}
.picker-open{white-space:nowrap}
.picker-partial{padding:6px 10px;border-top:1px solid var(--line);font-size:11px;color:var(--muted)}
.picker-empty{padding:26px 10px;text-align:center;color:var(--muted);font-size:12px}
`;
