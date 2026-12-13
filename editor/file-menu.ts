import { element as el } from "./markdown";
import { glyph } from "./glyph";
import { copyText } from "./clipboard";

export type FileInfo = { path: string; system: boolean; html: boolean };
export type FileDestination = "editor" | "finder" | "system" | "browser";
const key = "grid.fileClick.v1";
const copy = "M9 9h12v12H9zM15 6V3H3v12h3";
const settings =
  "M10 2h4l.6 2.6 2 .9L19 4.3l2.2 3.4-2 2V14l2 2.2-2.2 3.5-2.5-1.3-1.9 1L14 22h-4l-.6-2.6-2-.9L5 19.7l-2.2-3.5 2-2.2V9.7l-2-2L5 4.3l2.5 1.2 1.9-.9ZM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0";
const external = "M14 3h7v7m0-7L10 14m0-9H4a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6";
const check = "M20 6 9 17l-5-5";
let closeCurrent: (() => void) | undefined;
let clickMode = "actions";
export async function loadFilePreference() {
  const mode = await orca.storage.get(key).catch(() => null);
  if (mode === "open" || mode === "none") clickMode = mode;
}

function action(label: string, run: () => void, path?: string) {
  const button = el("button", path ? "file-icon" : "file-action");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(path ? glyph(path) : el("span", "clip", label));
  button.onclick = (event) => {
    if (event.isTrusted) run();
  };
  return button;
}

// An Orca link opens its action menu above the pointer. A keyboard
// activation has no coordinates, so use the link's bottom-left edge.
export function fileMenu(
  event: MouseEvent,
  anchor: HTMLButtonElement,
  options: {
    html: boolean;
    attachment: boolean;
    currentLink: () => HTMLButtonElement | undefined;
    info: () => Promise<FileInfo>;
    open: (target: FileDestination) => void;
    fail: (error: unknown) => void;
  },
) {
  closeCurrent?.();
  const forced = event.type === "contextmenu";
  const direct =
    event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1;
  const primary = options.html ? "browser" : "editor";
  const alternate = "system";
  if (!forced && !direct && clickMode === "none") {
    if (options.attachment) options.open("editor");
    return;
  }
  if (!forced && (direct || clickMode === "open")) {
    options.open(event.shiftKey ? alternate : primary);
    return;
  }
  const rect = anchor.getBoundingClientRect();
  const keyboard = event.detail === 0 && !forced;
  const x = keyboard ? rect.left : event.clientX;
  const y = keyboard ? rect.bottom : event.clientY;
  const menu = el("div", "file-menu");
  menu.dataset.linkActionPopover = "";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", "파일 작업");
  const life = new AbortController();
  const { signal } = life;
  const close = (restore = false) => {
    if (signal.aborted) return;
    life.abort();
    menu.remove();
    closeCurrent = undefined;
    anchor.removeAttribute("aria-expanded");
    if (restore) options.currentLink()?.focus({ preventScroll: true });
  };
  closeCurrent = () => close();
  const current = () => !signal.aborted && !!options.currentLink()?.getClientRects().length;
  const place = () => {
    const { offsetHeight: h, offsetWidth: w } = menu;
    menu.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + "px";
    menu.style.top =
      Math.max(8, Math.min(y - h - 6 >= 8 ? y - h - 6 : y + 6, innerHeight - h - 8)) + "px";
  };
  const outside = (e: Event) => {
    if (!(e.target instanceof Node && menu.contains(e.target))) close();
  };
  document.addEventListener("pointerdown", outside, { capture: true, signal });
  document.addEventListener(
    "scroll",
    (e) => {
      if (e.target instanceof Node && e.target.contains(anchor)) close();
    },
    { capture: true, signal },
  );
  window.addEventListener("blur", closeCurrent, { signal });
  window.addEventListener("resize", closeCurrent, { signal });
  document.addEventListener("visibilitychange", closeCurrent, { signal });
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
        return;
      }
      const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Tab") {
        if (!buttons.length) return;
        const backwards = e.key === "ArrowUp" || e.shiftKey;
        const next = i < 0 ? (backwards ? buttons.length - 1 : 0) : i + (backwards ? -1 : 1);
        e.preventDefault();
        e.stopPropagation();
        buttons[(next + buttons.length) % buttons.length]?.focus({ preventScroll: true });
      }
    },
    { capture: true, signal },
  );
  anchor.setAttribute("aria-expanded", "true");
  anchor.setAttribute("aria-busy", "true");
  signal.addEventListener("abort", () => anchor.removeAttribute("aria-busy"), { once: true });
  void options
    .info()
    .then((info) => {
      if (!current()) return close();
      anchor.removeAttribute("aria-busy");
      const head = el("div", "file-menu-head");
      const label = el("span", "", info.path);
      label.title = info.path;
      label.dataset.terminalLinkDestination = "";
      const copyBtn = action(
        "파일 경로 복사",
        () => {
          if (copyText(info.path)) {
            copyBtn.replaceChildren(glyph(check));
            copyBtn.setAttribute("aria-label", "복사됨");
            setTimeout(() => {
              copyBtn.replaceChildren(glyph(copy));
              copyBtn.setAttribute("aria-label", "파일 경로 복사");
            }, 1600);
          } else window.getSelection()?.selectAllChildren(label);
        },
        copy,
      );
      const gear = action(
        "파일 링크 설정",
        () => {
          menu.replaceChildren(el("div", "file-menu-head", "Grid에서 파일 링크 클릭"));
          for (const [value, title] of [
            ["actions", "동작 메뉴 표시"],
            ["open", "바로 열기"],
            ["none", "⌘클릭으로만 열기"],
          ]) {
            const choice = action(title, () => {
              close(true);
              void orca.storage
                .set(key, value)
                .then(() => {
                  clickMode = value;
                })
                .catch(options.fail);
            });
            if (clickMode === value) choice.append(glyph(check));
            menu.append(choice);
          }
          menu.append(el("small", "", "오른쪽 클릭으로 메뉴 열기"));
          place();
          menu.querySelector("button")?.focus({ preventScroll: true });
        },
        settings,
      );
      head.append(label, copyBtn, gear);
      menu.append(head);
      const add = (title: string, destination: FileDestination, keys: string[]) => {
        const button = action(title, () => {
          const valid = current();
          close(true);
          if (valid) options.open(destination);
        });
        button.dataset.destination = destination;
        if (destination === "finder" || (destination === "system" && options.html))
          button.prepend(glyph(external));
        if (destination === "browser")
          button.prepend(
            glyph("M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M2 12h20M12 2Q4 12 12 22Q20 12 12 2"),
          );
        if (keys.length) {
          const group = el("span", "file-keys");
          for (const k of keys) group.append(el("kbd", "", k));
          button.append(group);
        }
        menu.append(button);
      };
      add(options.html ? "Orca 브라우저" : "파일 열기", primary, ["⌘", "Click"]);
      if (info.system)
        add(options.html ? "시스템 브라우저" : "기본 앱으로 열기", alternate, ["⇧", "⌘", "Click"]);
      add("Finder에서 보기", "finder", []);
      document.body.append(menu);
      place();
      if (keyboard)
        menu.querySelector<HTMLButtonElement>(".file-action")?.focus({ preventScroll: true });
    })
    .catch((error) => {
      const show = current();
      close();
      if (show) options.fail(error);
    });
}

export const fileMenuCss = `
.file-menu{position:fixed;z-index:1000;box-sizing:border-box;width:max-content;min-width:min(208px,calc(100vw - 16px));max-width:min(336px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;padding:4px;border:1px solid color-mix(in srgb,var(--fg) 14%,transparent);border-radius:8px;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(18px);color:var(--fg);box-shadow:0 16px 36px #0000003d,inset 0 1px #ffffff24;letter-spacing:.16px}
.file-menu-head{display:flex;align-items:center;gap:4px;overflow:hidden;border-bottom:1px solid var(--line);margin-bottom:2px;padding:2px 6px;color:var(--muted);font:12px/16px "SF Mono",SFMono-Regular,Menlo,var(--code-font)}
.file-menu-head>span{flex:1;min-width:0;word-break:break-all;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;user-select:text}
.file-menu .file-icon{width:24px;height:24px;flex:none;padding:0;border-radius:8px}
.file-menu svg{width:14px;height:14px;stroke-width:2}.file-menu .file-icon svg{width:12px;height:12px}.file-menu button{letter-spacing:inherit}
.file-menu .file-action{height:32px;width:100%;justify-content:flex-start;gap:6px;padding:0 6px;border-radius:8px;font:400 13px/20px var(--app-font)}
.file-menu .clip{flex:1;text-align:left}
.file-keys{display:flex;gap:4px}
.file-keys kbd{font:500 11px/17px var(--app-font);padding:0 4px;min-width:20px;border-radius:4px;border:1px solid color-mix(in srgb,var(--fg) 9%,transparent);color:var(--muted);background:color-mix(in srgb,var(--hover) 65%,transparent);box-shadow:0 1px 3px #0000001a,0 1px 2px -1px #0000001a}
.file-menu small{display:block;padding:3px 6px;color:var(--muted)}
`;
