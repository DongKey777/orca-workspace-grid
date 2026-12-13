import type { Session } from "./protocol";
import { element as el } from "./markdown";
import { glyph } from "./glyph";
import { title } from "./view";

type Info = { token: string; key: string; agent: string };
declare module "orca" {
  interface PluginRequests {
    "grid.sessionAction": {
      input:
        | { action: "info"; id: string }
        | { action: "create"; id: string; token: string }
        | { action: "rename"; id: string; token: string; name: string };
      output: Info | { created: string } | { renamed: true };
    };
  }
}

export function workspaceGroup(s: Session) {
  return JSON.stringify([s.projectId || s.project || "", s.workspaceId || s.workspace || ""]);
}

const valid = (id: unknown): id is string =>
  typeof id === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(id) && !id.startsWith("term_");
export function readPinned(raw: unknown): Set<string> {
  if (typeof raw === "string") {
    try {
      const ids = JSON.parse(raw);
      if (Array.isArray(ids)) return new Set(ids.filter(valid).slice(0, 128));
    } catch {}
  }
  return new Set();
}
export function byPin(sessions: Session[], pinned: Set<string>) {
  if (!pinned.size) return sessions;
  return [
    ...sessions.filter((s) => pinned.has(s.id)),
    ...sessions.filter((s) => !pinned.has(s.id)),
  ];
}

// The desktop owns its tab layout. Keep pins and recently removed panes in
// Grid, independent from Orca's terminal/browser tabs and their close history.
export const pinKey = "grid.sessions.pinned.v1";
export const pinned = new Set<string>();

const icons = {
  pin: "M12 17v5M5 17h14l-3-5V5l1-2H7l1 2v7Z",
  edit: "M12 20h9M4 16 17 3l4 4L8 20H4z",
  new: "M8 12h8M12 8v8M6 3h12a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H9l-6 2V6a3 3 0 0 1 3-3",
  open: "M14 3h7v7m0-7L10 14m0-9H4v16h15v-7",
};

export function sessionMenu(
  anchor: HTMLElement,
  session: Session,
  events: {
    canRun: () => boolean;
    pin: () => Promise<void>;
    refresh: (id?: string) => Promise<void>;
    notify: (message: string) => void;
  },
) {
  if (document.querySelector("dialog[open]")) return;
  const id = session.id;
  const dialog = el("dialog", "session-menu");
  dialog.setAttribute("aria-label", title(session) + " 세션 메뉴");
  const rect = anchor.getBoundingClientRect();
  function dismiss() {
    dialog.close();
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  dialog.onclose = () => dialog.remove();
  dialog.addEventListener("pointerdown", (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dismiss();
  });
  dialog.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      dismiss();
      return;
    }
    if (!dialog.classList.contains("renaming") && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const choices = Array.from(dialog.querySelectorAll("button"));
      const i = choices.indexOf(document.activeElement as HTMLButtonElement);
      choices[(i + (e.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length]?.focus();
    }
  });
  let pending = false;
  async function perform(kind: "open" | "create" | "rename" | "pin", name?: string) {
    if (pending || !dialog.open) return;
    if (!events.canRun()) {
      dismiss();
      events.notify("세션이 바뀌었어요. 다시 선택하세요.");
      return;
    }
    pending = true;
    dismiss();
    try {
      if (kind === "pin") {
        await events.pin();
        return;
      }
      const info = await orca.plugin.request("grid.sessionAction", { action: "info", id });
      if (!("token" in info) || !events.canRun() || info.agent !== session.agent)
        throw { code: "conflict" };
      if (kind === "open") {
        await orca.plugin.request("grid.reveal", { id, key: info.key });
      } else if (kind === "rename") {
        const result = await orca.plugin.request("grid.sessionAction", {
          action: "rename",
          id,
          token: info.token,
          name: name!,
        });
        if (!("renamed" in result)) throw Error();
        await events.refresh();
      } else {
        const result = await orca.plugin.request("grid.sessionAction", {
          action: "create",
          id,
          token: info.token,
        });
        if (!("created" in result)) throw Error();
        await events.refresh(events.canRun() ? result.created : undefined);
      }
    } catch (error) {
      const code = (error as { code?: string })?.code;
      events.notify(
        code === "conflict"
          ? "세션이 바뀌었어요. 다시 선택하세요."
          : code === "not_permitted"
            ? "이 작업은 지원되는 로컬 채팅에서만 가능해요."
            : kind === "create"
              ? "새 채팅을 확인할 수 없어요. 다시 만들기 전에 원본 탭을 확인하세요."
              : kind === "pin"
                ? "고정 상태를 저장할 수 없어요."
                : kind === "rename"
                  ? "이름 변경을 확인할 수 없어요. 원본 채팅을 확인하세요."
                  : "원본 채팅을 열 수 없어요.",
      );
    }
  }
  function rename() {
    dialog.classList.add("renaming");
    const label = el("label", "", "채팅 이름 변경");
    const input = el("input");
    input.autocomplete = "off";
    input.type = "text";
    input.maxLength = 128;
    input.value = session.title;
    label.append(input);
    const actions = el("div", "session-name-actions");
    const cancel = el("button", "", "취소");
    const apply = el("button", "", "변경");
    cancel.type = apply.type = "button";
    cancel.onclick = dismiss;
    const validate = () => {
      apply.disabled =
        !input.value.trim() ||
        input.value.trim() === session.title ||
        input.value.trim().length > 128;
    };
    input.oninput = validate;
    const commit = (e: Event) => {
      validate();
      if (e.isTrusted && !apply.disabled) void perform("rename", input.value.trim());
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.repeat && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        commit(e);
      }
    };
    apply.onclick = commit;
    actions.append(cancel, apply);
    validate();
    dialog.replaceChildren(label, actions);
    input.focus();
    input.select();
  }
  function add(label: string, icon: keyof typeof icons, fn: () => void) {
    const button = el("button");
    button.type = "button";
    button.append(glyph(icons[icon]), el("span", "clip", label));
    button.onclick = (e) => {
      if (e.isTrusted && e.detail < 2) fn();
    };
    dialog.append(button);
  }
  add("원본 채팅 열기", "open", () => void perform("open"));
  add("새 채팅 · " + session.agent, "new", () => void perform("create"));
  add("채팅 이름 변경", "edit", rename);
  add(pinned.has(id) ? "Grid 고정 해제" : "Grid에 고정", "pin", () => void perform("pin"));
  document.body.append(dialog);
  dialog.showModal();
  const width = dialog.offsetWidth,
    height = dialog.offsetHeight;
  dialog.style.left = Math.max(6, Math.min(rect.right - width, innerWidth - width - 6)) + "px";
  dialog.style.top =
    Math.max(6, rect.bottom + height + 8 <= innerHeight ? rect.bottom + 3 : rect.top - height - 3) +
    "px";
}

export const sessionCss = `
.session-menu{width:max-content;min-width:min(194px,calc(100vw - 12px));max-width:min(336px,calc(100vw - 12px));max-height:calc(100vh - 12px);position:fixed;inset:auto;margin:0;padding:4px;color:var(--fg);background:var(--orca-popover,var(--bg));box-shadow:0 12px 36px #0002;border:1px solid var(--line);border-radius:9px;font:13px/20px var(--app-font)}
.session-menu::backdrop{background:transparent}
.session-menu>button{display:flex;width:100%;height:30px;justify-content:flex-start;gap:8px;text-align:left}
.session-menu>button svg{color:var(--muted);width:14px;height:14px}
.session-menu.renaming{width:min(330px,calc(100vw - 24px));padding:16px;inset:0!important;margin:auto}
.session-menu.renaming label{display:block;font-weight:600}
.session-menu.renaming input{margin:10px 0;display:block;width:100%;font-weight:400;border:1px solid var(--line);padding:6px 8px;border-radius:6px}
.session-menu.renaming input:focus{border-color:var(--muted)}
.session-name-actions{display:flex;justify-content:flex-end;gap:8px}
.session-name-actions button:last-child{background:var(--fg);color:var(--bg)}
`;
