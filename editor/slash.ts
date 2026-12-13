import { confirmFile } from "./file-edit";
import { element as el } from "./markdown";
import type { SessionOptions } from "./options";
import { newId } from "./sync";

type Command = "clear" | "new" | "compact" | "goal" | "plan" | "default";
type Choice = {
  name: Command | "model" | "effort" | "resume" | "mcp" | "usage" | "fork" | "permissions";
  label: string;
  original?: boolean;
};
const choices: Choice[] = [
  { name: "model", label: "모델 선택" },
  { name: "effort", label: "추론 수준 선택" },
  { name: "plan", label: "계획 모드로 전환" },
  { name: "default", label: "기본 모드로 전환" },
  { name: "compact", label: "대화 요약" },
  { name: "goal", label: "목표 설정 · pause, resume, clear" },
  { name: "clear", label: "대화 컨텍스트 초기화" },
  { name: "new", label: "새 대화 시작" },
  { name: "resume", label: "이전 대화 찾기", original: true },
  { name: "fork", label: "대화 분기", original: true },
  { name: "usage", label: "사용량 확인", original: true },
  { name: "mcp", label: "MCP 서버 관리", original: true },
  { name: "permissions", label: "권한 설정", original: true },
];
type Submit = {
  id: string;
  key?: string;
  text: string;
  attached: boolean;
  canRun: () => boolean;
};
type Outcome = { accepted: boolean; note?: string };

declare module "orca" {
  interface PluginRequests {
    "grid.slash": {
      input: {
        id: string;
        key: string;
        nonce: string;
        command: Command;
        argument: string;
        confirmed: boolean;
      };
      output: { accepted: true; queued: boolean };
    };
  }
}

export function slashMatch(text: string) {
  const parsed = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!parsed) return;
  const name = parsed[1].toLowerCase();
  const choice = choices.find((c) => c.name === name);
  if (!choice) return;
  return { ...choice, argument: parsed[2]?.trim() ?? "" };
}

export function slashSuggestions(text: string) {
  return /^\/[a-z]*$/i.test(text)
    ? choices.filter((c) => c.name.startsWith(text.slice(1).toLowerCase()))
    : [];
}

function refused(note: string) {
  return { accepted: false, note };
}
let instance = 0;
export function createSlash(
  input: HTMLTextAreaElement,
  reveal: () => Promise<void>,
  showModel: () => void | HTMLButtonElement,
  refresh: () => void,
  settings: () => SessionOptions | undefined = () => undefined,
) {
  const life = new AbortController();
  const { signal } = life;
  const menu = el("div", "slash-menu");
  menu.id = "slash-commands-" + ++instance;
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "채팅 명령어");
  let index = 0,
    composing = false,
    pending = false;
  let rows: Choice[] = [];
  const close = () => {
    menu.remove();
    rows = [];
    input.removeAttribute("aria-controls");
    input.removeAttribute("aria-activedescendant");
  };
  function position() {
    if (!menu.isConnected) return;
    const r = input.getBoundingClientRect();
    if (!r.width || !r.height || !input.isConnected || input.disabled) return close();
    const above = r.top - 12,
      below = innerHeight - r.bottom - 12;
    const top = above >= Math.min(230, below);
    menu.style.maxHeight = Math.max(40, Math.min(276, top ? above : below)) + "px";
    menu.style.width = Math.min(Math.max(258, r.width + 16), 404, innerWidth - 12) + "px";
    menu.style.left = Math.max(6, Math.min(r.left - 8, innerWidth - menu.offsetWidth - 6)) + "px";
    menu.style.top = (top ? r.top - menu.offsetHeight - 6 : r.bottom + 6) + "px";
  }
  function point(i: number) {
    index = i;
    for (const [n, child] of Array.from(menu.children).entries())
      child.setAttribute("aria-selected", String(n === index));
    const item = menu.children[index];
    if (item) {
      input.setAttribute("aria-activedescendant", item.id);
      item.scrollIntoView({ block: "nearest" });
    }
  }
  function choose(row: Choice) {
    if (signal.aborted || input.disabled || !input.isConnected || composing || !rows.includes(row))
      return;
    const value = "/" + row.name + (row.name === "compact" || row.name === "goal" ? " " : "");
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    close();
    input.focus({ preventScroll: true });
  }
  function update() {
    close();
    if (
      composing ||
      pending ||
      input.disabled ||
      document.activeElement !== input ||
      input.selectionStart !== input.value.length
    )
      return;
    rows = slashSuggestions(input.value);
    if (!rows.length) return;
    menu.replaceChildren();
    for (const [i, row] of rows.entries()) {
      const option = el("button");
      option.type = "button";
      option.tabIndex = -1;
      option.id = menu.id + "-" + i;
      option.setAttribute("role", "option");
      option.append(el("span", "", "/" + row.name), el("span", "clip", row.label));
      if (row.original) option.append(el("small", "", "Orca"));
      option.onpointermove = () => {
        if (i !== index) point(i);
      };
      option.onmousedown = (e) => e.preventDefault();
      option.onclick = (e) => {
        if (e.isTrusted) choose(row);
      };
      menu.append(option);
    }
    document.body.append(menu);
    input.setAttribute("aria-controls", menu.id);
    position();
    point(0);
  }
  function keydown(e: KeyboardEvent) {
    if (
      !menu.isConnected ||
      e.isComposing ||
      composing ||
      e.keyCode === 229 ||
      e.shiftKey ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey
    )
      return false;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowUp" || e.key === "ArrowDown")
      point((index + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length);
    else if (e.key === "Tab" || e.key === "Enter") {
      const row = rows[index];
      if (!row) return false;
      if (e.key === "Enter" && row.name === input.value.slice(1).toLowerCase()) {
        close();
        return false;
      }
      if (e.isTrusted && !e.repeat) choose(row);
    } else {
      if (e.key === "ArrowLeft" || e.key === "Home") close();
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  input.addEventListener(
    "compositionstart",
    () => {
      composing = true;
      close();
    },
    { signal },
  );
  input.addEventListener(
    "compositionend",
    () => {
      composing = false;
      update();
    },
    { signal },
  );
  input.addEventListener("input", update, { signal });
  input.addEventListener(
    "blur",
    () => {
      composing = false;
      close();
    },
    { signal },
  );
  window.addEventListener("resize", position, { signal });
  document.addEventListener(
    "scroll",
    (e) => {
      if (menu.isConnected && e.target !== menu) position();
    },
    { signal, capture: true },
  );
  document.addEventListener("visibilitychange", close, { signal });
  async function original(name: string, canRun: Submit["canRun"]) {
    const ok = await confirmFile(
      "원본 채팅 열기",
      "/" + name + " 명령은 원본 Orca에서 사용할 수 있어요. 현재 입력은 Grid에 남아요.",
      "원본 채팅 열기",
    );
    if (ok !== "ok" || signal.aborted || !canRun()) return { accepted: false };
    try {
      await reveal();
      return { accepted: false };
    } catch {
      return refused("원본 채팅을 열 수 없어요.");
    }
  }
  async function submit({ id, key, text, attached, canRun }: Submit): Promise<Outcome | undefined> {
    const command = slashMatch(text);
    if (!command) return;
    close();
    if (pending || signal.aborted || composing || !canRun()) return { accepted: false };
    if (attached) return refused("명령을 실행하려면 첨부와 인용을 먼저 제거하세요.");
    if (!key) return refused("채팅에 다시 연결한 뒤 명령을 실행하세요.");
    const { name, argument } = command;
    if (argument && (name === "clear" || name === "new"))
      return refused("/" + name + " 뒤에는 다른 내용을 입력할 수 없어요.");
    if (name === "goal" && !argument)
      return refused("목표를 입력하거나 /goal pause, /goal resume, /goal clear를 사용하세요.");
    if (name === "goal" && (argument.length > 4000 || /[\r\n\u2028\u2029]/.test(argument)))
      return refused("목표는 한 줄에 4,000자 이내로 입력하세요.");
    pending = true;
    try {
      if (name === "model" || name === "effort") {
        const data = settings();
        if (!data) return await original(name, canRun);
        if (!argument) {
          const button = showModel();
          if (button instanceof HTMLButtonElement) {
            if (button.disabled || button.hidden) return refused("모델 목록을 불러오지 못했어요.");
            button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
          }
          return { accepted: true };
        }
        const model = data.models.find((m) => m.id === data.model);
        const query = argument.toLowerCase();
        const value =
          name === "model"
            ? data.models.find(
                (m) => m.id.toLowerCase() === query || m.label.toLowerCase() === query,
              )?.id
            : model?.efforts.find(
                (e) => e.value.toLowerCase() === query || e.label.toLowerCase() === query,
              )?.value;
        if (!value) return refused("지원하지 않는 값이에요. /" + name + "으로 목록을 확인하세요.");
        await orca.plugin.request("grid.options", {
          id,
          action: "set",
          key: name,
          value,
          version: data.version,
        });
        refresh();
        return { accepted: true };
      }
      if (
        name === "resume" ||
        name === "fork" ||
        name === "usage" ||
        name === "mcp" ||
        name === "permissions" ||
        ((name === "plan" || name === "default") && argument)
      )
        return await original(name, canRun);
      const goalClear = name === "goal" && argument.toLowerCase() === "clear";
      const confirmed = goalClear || name === "clear" || name === "new";
      if (confirmed) {
        const label = input.getAttribute("aria-label")?.replace(/ 메시지 입력$/, "") ?? "이 대화";
        const ok = await confirmFile(
          goalClear ? "목표를 지울까요?" : "대화 컨텍스트를 초기화할까요?",
          goalClear
            ? "‘" + label + "’의 현재 목표를 지웁니다."
            : "‘" + label + "’에서 다음 메시지부터 이전 대화 내용을 사용하지 않습니다.",
          goalClear ? "목표 지우기" : "초기화",
        );
        if (ok !== "ok" || signal.aborted || !canRun()) return { accepted: false };
      }
      const result = await orca.plugin.request(
        "grid.slash",
        { id, key, nonce: newId(), command: name, argument, confirmed },
        { timeoutMs: 110000 },
      );
      if (!result.accepted) return refused("명령을 실행하지 못했어요.");
      refresh();
      return { accepted: true, note: result.queued ? "대기열에 추가했어요." : undefined };
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === "not_permitted") return await original(name, canRun);
      if (code === "conflict")
        return refused("채팅 상태가 바뀌었거나 작업 중이에요. 원본 채팅을 확인하세요.");
      if (code === "invalid_params" || code === "too_large")
        return refused("명령과 입력 내용을 확인하세요.");
      return refused("명령 처리 결과를 확인할 수 없어요. 원본 채팅을 확인하세요.");
    } finally {
      pending = false;
    }
  }
  return {
    keydown,
    submit,
    busy: () => pending,
    dispose() {
      life.abort();
      close();
    },
  };
}
export const slashCss = `
.slash-menu{display:flex;flex-direction:column;position:fixed;z-index:96;padding:4px;gap:1px;border-radius:10px;background:var(--orca-popover,var(--bg));border:1px solid var(--line);color:var(--orca-popover-foreground,var(--fg));overflow:auto;scrollbar-width:thin;overscroll-behavior:contain;box-shadow:0 4px 12px #0002,0 1px 3px #0001}
.slash-menu button{display:flex;align-items:center;justify-content:start;gap:10px;flex:none;width:100%;height:32px;padding:0 8px;font-size:13px}
.slash-menu button[aria-selected=true]{background:var(--hover)}
.slash-menu button span:first-child{font-weight:500}
.slash-menu .clip,.slash-menu small{color:var(--muted);font-size:12px}
.slash-menu small{margin-left:auto}
`;
