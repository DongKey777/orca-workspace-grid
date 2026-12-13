import { element as el } from "./markdown";
import { glyph } from "./glyph";

export function fileOptions(
  owner: HTMLElement,
  items: { name: string; checked?: boolean; run: () => void }[],
) {
  const menu = el("div", "pane-options");
  menu.popover = "auto";
  menu.setAttribute("role", "menu");
  for (const { name, checked, run } of items) {
    const button = el("button");
    button.type = "button";
    button.setAttribute("role", checked === undefined ? "menuitem" : "menuitemcheckbox");
    if (checked !== undefined) button.setAttribute("aria-checked", String(checked));
    button.append(el("span", "clip", name));
    if (checked) button.append(glyph("M20 6 9 17l-5-5"));
    button.onclick = (e) => {
      if (e.isTrusted) {
        menu.hidePopover();
        run();
      }
    };
    menu.append(button);
  }
  menu.ontoggle = () => {
    if (!menu.matches(":popover-open")) menu.remove();
  };
  owner.parentElement?.append(menu);
  menu.showPopover();
  const rect = owner.getBoundingClientRect();
  menu.style.left = Math.max(6, rect.right - menu.offsetWidth) + "px";
  menu.style.top =
    Math.max(6, Math.min(innerHeight - menu.offsetHeight - 6, rect.bottom + 4)) + "px";
  menu.querySelector("button")?.focus({ preventScroll: true });
}

// Orca's Save As dialog rejects executable and script names. Offer a plain
// text copy unless the document extension is known to be safe.
export function copyName(name: string) {
  if (
    name.length <= 200 &&
    /\.(?:txt|md|markdown|mdx|csv|tsv|json|jsonc|jsonl|toml|xml|yaml|yml|diff|log|html?|css|scss|ts|tsx|java|kt|rs|go|swift|hpp|cpp|c|h)$/i.test(
      name,
    )
  )
    return name;
  return name.slice(0, 200) + ".txt";
}

export async function saveAs(name: string, text: string) {
  try {
    if (!orca.files?.saveAs) throw Error();
    const result = await orca.files.saveAs({
      suggestedName: copyName(name),
      data: text,
      mimeType: "text/plain;charset=utf-8",
    });
    return result.status;
  } catch {
    return "failed";
  }
}

export const paneActionsCss = `
.pane-options{inset:auto;margin:0;padding:4px;width:min(230px,calc(100vw - 12px));border-radius:8px;background:var(--orca-popover,var(--bg));color:var(--orca-popover-foreground,var(--fg));box-shadow:0 5px 25px #0002;border:1px solid var(--line)}
.pane-options button{display:flex;min-height:30px;width:100%;justify-content:space-between;text-align:left;padding:5px 8px;font:13px/1.4 var(--app-font)}
.pane-options button[aria-checked]{border-top:1px solid var(--line);margin-top:3px}
.file-pane .file-note.tip{color:var(--muted)}
.file-tab.dirty .icon{color:var(--fg)}
@container(max-width:370px){.file-tools .file-copy,.file-tools .pane-reload,.file-tools .pane-external{display:none}}
@container(max-width:270px){.file-tools .icon{width:19px}.file-path{overflow-x:auto;scrollbar-width:thin}}
`;
