import { element as el } from "./markdown";
import { button, icon } from "./view";
import { connectionDialog } from "./connection";
import { readSnapshot, snapshot, type Board } from "./sync";
import { updateTypography } from "./file-editor";

type Preset = { name: string; layout: string; active: number };
type MenuOptions = {
  board: Board;
  active: number;
  writable: boolean;
  recent: boolean;
  resize: (count: number) => void;
  fill: () => void;
  reset: () => void;
  apply: (board: Board, index: number) => void;
};
const presetsKey = "grid.presets.v1";
const fontKey = "grid.font.v1";
let font = 13;

function setTypography() {
  const css = document.documentElement.style;
  css.setProperty("--chat-size", font + "px");
  css.setProperty("--chat-ui-size", (font === 13 ? 14 : Math.min(20, font)) + "px");
  css.setProperty("--chat-line", Math.round((font * 20) / 13) + "px");
}
export async function appearance() {
  const update = (s: Parameters<typeof updateTypography>[0]) => {
    updateTypography(s);
    if (s.cssFontFamily) document.documentElement.style.setProperty("--code-font", s.cssFontFamily);
    const family = getComputedStyle(document.documentElement)
      .getPropertyValue("--orca-font-sans")
      .trim();
    if (family && !/^["']?Geist["']?(,|$)/i.test(family))
      document.documentElement.style.setProperty("--chat-font", family);
    setTypography();
  };
  if (orca.host?.has?.("editor.readTypography")) {
    orca.on("editor.typography.changed", update);
    void orca.host
      .call("editor.readTypography")
      .then(update)
      .catch(() => {});
  }
  try {
    const size = await orca.storage.get(fontKey);
    if (typeof size === "number" && size >= 12 && size <= 28) font = size;
  } catch {}
  setTypography();
}
function glyph(n: number) {
  const svg = icon("grid");
  const paths = [
    "",
    "M3 4h18v16H3z",
    "M12 4v16",
    "M9 4v16M15 4v16",
    "M12 4v16",
    "M9 4v8M15 4v8M12 12v8",
    "M9 4v16M15 4v16",
  ];
  svg
    .querySelector("path")!
    .setAttribute("d", "M3 4h18v16H3z " + (n >= 4 ? "M3 12h18 " : "") + paths[n]);
  return svg;
}

export function openLayout(anchor: HTMLButtonElement, options: MenuOptions) {
  const pop = el("section", "layout-menu");
  pop.setAttribute("aria-label", "레이아웃 설정");
  pop.setAttribute("role", "dialog");
  const events = new AbortController(),
    { signal } = events;
  const close = (restore = true) => {
    if (signal.aborted) return;
    events.abort();
    pop.remove();
    anchor.setAttribute("aria-expanded", "false");
    if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  function place() {
    if (!anchor.isConnected) return close(false);
    const r = anchor.getBoundingClientRect();
    const x = Math.max(5, Math.min(innerWidth - pop.offsetWidth - 5, r.right - pop.offsetWidth));
    const top = r.bottom + 4;
    pop.style.left = x + "px";
    pop.style.top = Math.max(5, Math.min(innerHeight - pop.offsetHeight - 5, top)) + "px";
  }
  const list = el("div", "layout-list");
  for (let n = 1; n <= 6; n++) {
    const b = button(n + "분할", "count");
    b.dataset.count = String(n);
    b.setAttribute("aria-pressed", String(n === options.board.slots.length));
    b.replaceChildren(glyph(n), el("span", "", String(n)));
    b.disabled = !options.writable;
    b.onclick = () => {
      close();
      options.resize(n);
    };
    list.append(b);
  }
  const fill = button("최근 채팅 열기", "menu-action");
  fill.dataset.recent = "";
  fill.prepend(icon("plus"));
  fill.disabled = !options.recent;
  fill.onclick = () => {
    close();
    options.fill();
  };
  const reset = button("균등하게 나누기", "menu-action");
  reset.prepend(icon("reset"));
  reset.disabled = !options.writable || options.board.slots.length === 1;
  reset.onclick = () => {
    close();
    options.reset();
  };
  const text = el("div", "text-settings");
  const value = button(font + "px", "font-reset");
  value.title = "기본 크기 복원";
  function size(n: number) {
    font = Math.min(28, Math.max(12, n));
    setTypography();
    value.textContent = font + "px";
    void orca.storage.set(fontKey, font).catch(() => issue("글자 크기를 저장하지 못했어요."));
  }
  value.onclick = () => size(13);
  const minus = button("글자 작게", "font-control");
  minus.textContent = "−";
  minus.onclick = () => size(font - 1);
  const plus = button("글자 크게", "font-control");
  plus.textContent = "+";
  plus.onclick = () => size(font + 1);
  text.append(el("span", "", "글자 크기"), minus, value, plus);
  const presets = el("div", "presets");
  const row = el("form", "preset-edit");
  const input = el("input", "preset-input");
  input.placeholder = "현재 배치 이름";
  input.maxLength = 32;
  input.setAttribute("aria-label", input.placeholder);
  const save = button("저장", "save-preset");
  save.type = "submit";
  save.disabled = true;
  row.append(input, save);
  const message = el("div", "menu-error");
  message.setAttribute("role", "status");
  const issue = (reason: string) => {
    message.textContent = reason;
    place();
  };
  let all: Preset[] | null = null;
  let saving = false;
  async function store(items: Preset[]) {
    if (!all || saving) return;
    saving = true;
    save.disabled = true;
    try {
      await orca.storage.set(presetsKey, JSON.stringify(items));
      all = items;
      input.value = "";
      issue("");
      draw();
    } catch {
      issue("배치 목록을 저장할 수 없어요.");
    } finally {
      saving = false;
      save.disabled = !all || !input.value.trim();
    }
  }
  function draw() {
    presets.replaceChildren();
    for (const [i, item] of (all ?? []).entries()) {
      const saved = readSnapshot(item.layout);
      if (!saved) continue;
      const apply = button(item.name, "apply-preset");
      apply.replaceChildren(glyph(saved.slots.length), el("span", "clip", item.name));
      apply.disabled = !options.writable;
      apply.onclick = () => {
        close();
        options.apply(saved, item.active);
      };
      const del = button(item.name + " 삭제", "remove-preset icon", "close");
      del.onclick = () => {
        if (!all) return;
        if (del.textContent === "삭제") {
          void store(all.filter((_, j) => j !== i));
          return;
        }
        del.textContent = "삭제";
        del.classList.add("error");
        del.onblur = () => {
          del.replaceChildren(icon("close"));
          del.classList.remove("error");
        };
      };
      const line = el("div", "preset-row");
      line.append(apply, del);
      presets.append(line);
    }
    place();
  }
  input.oninput = () => {
    save.disabled = !input.value.trim() || !all || saving;
    issue("");
  };
  row.onsubmit = (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name || !all || saving) return;
    if (all.length >= 12) return issue("저장한 배치가 12개예요. 하나를 지우고 저장하세요.");
    if (all.some((p) => p.name === name)) return issue("이미 사용 중인 이름이에요.");
    void store([...all, { name, layout: snapshot(options.board), active: options.active }]);
  };
  const connection = button("실시간 응답 연결", "menu-action stream-connection");
  connection.prepend(icon("sync"));
  connection.onclick = () => {
    close();
    connectionDialog();
  };
  pop.append(
    el("div", "section-title", "분할"),
    list,
    fill,
    reset,
    connection,
    text,
    el("div", "section-title", "저장한 배치"),
    presets,
    row,
    message,
    el(
      "div",
      "hints",
      "탭 드래그로 위치 교환 · 빈 곳 두 번 클릭으로 확대\n⌃⌥ 방향키  칸 이동　⌃⌥ K  세션 선택\n⌃⌥ Enter  확대　Esc  복원　⌃⌥ L  배치",
    ),
  );
  anchor.setAttribute("aria-expanded", "true");
  document.body.append(pop);
  place();
  list.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus({ preventScroll: true });
  void orca.storage
    .get(presetsKey)
    .then((raw) => {
      if (signal.aborted) return;
      const data = raw === null ? [] : JSON.parse(String(raw));
      if (
        !Array.isArray(data) ||
        !data.every(
          (x) =>
            x && typeof x.name === "string" && readSnapshot(x.layout) && Number.isInteger(x.active),
        )
      )
        throw Error();
      all = data;
      draw();
      save.disabled = !input.value.trim();
    })
    .catch(() => issue("배치 목록을 읽지 못했어요."));
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) close(false);
    },
    { signal, capture: true },
  );
  document.addEventListener(
    "focusin",
    (e) => {
      if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) close(false);
    },
    { signal },
  );
  pop.onkeydown = (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
    if (e.target !== input && e.key.match(/^[1-6]$/))
      list.querySelector<HTMLButtonElement>('[data-count="' + e.key + '"]')?.click();
  };
  window.addEventListener("resize", place, { signal });
  return () => close();
}

export const menuCss = `
.layout-menu{position:fixed;z-index:80;max-height:calc(100vh - 10px);overflow:auto;overscroll-behavior:contain;width:min(294px,calc(100vw - 10px));border:1px solid var(--line);border-radius:10px;background:var(--orca-popover,var(--bg));color:var(--orca-popover-foreground,var(--fg));box-shadow:0 6px 24px #0002,0 1px 3px #0001;font-size:12px;padding:5px;scrollbar-width:thin}
.layout-menu .section-title{padding:5px 8px;color:var(--muted);font-size:11px;font-weight:550}
.layout-list{display:grid;grid-template-columns:repeat(6,1fr);gap:3px;margin:0 5px 6px}
.count{flex-direction:column;gap:1px;color:var(--muted);padding:4px 0;font-size:11px}
.count svg{width:23px;height:23px;stroke-width:1.5}
.count[aria-pressed=true]{color:var(--fg);background:var(--hover);box-shadow:inset 0 0 0 1px var(--line)}
.layout-menu .menu-action,.apply-preset{width:100%;justify-content:flex-start;padding:6px 8px;gap:9px}
.preset-row,.preset-edit,.text-settings{display:flex;gap:4px;align-items:center}
.text-settings{border-block:1px solid var(--line);margin:4px 0;padding:4px 8px}
.text-settings span{flex:1}
.font-control{font-size:15px}
.preset-edit{margin:4px 5px}
.preset-input{flex:1;min-width:0;padding:5px 7px;border:1px solid var(--line);border-radius:6px}
.preset-input:focus{border-color:var(--muted)}
.apply-preset{flex:1;min-width:0}
.save-preset{background:var(--hover)}
.menu-error{font-size:11px;color:var(--danger);padding-inline:6px}
.hints{border-top:1px solid var(--line);padding:7px 7px 3px;white-space:pre-line;font-size:11px;color:var(--muted);line-height:1.7;margin-top:7px}
`;
