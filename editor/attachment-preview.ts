import { glyph, fileIcon } from "./glyph";
import { element as el } from "./markdown";

type Attachment = { name: string; key: string };

export function attachmentCard(file: Attachment): HTMLElement {
  const { name, key } = file;
  const card = key ? el("button", "attachment-card") : el("div", "attachment-card");
  const icon = el("span", "attachment-type");
  icon.append(glyph(fileIcon));
  const label = el("span", "attachment-label");
  const type = name.match(/\.([a-z0-9]{1,12})$/i)?.[1].toUpperCase() ?? "파일";
  label.append(el("span", "clip", name), el("span", "clip", type));
  card.append(icon, label);
  if (card instanceof HTMLButtonElement) {
    card.type = "button";
    card.title = "파일 열기 · " + name;
    card.setAttribute("aria-label", card.title);
    card.setAttribute("aria-haspopup", "dialog");
    card.dataset.attachmentKey = key;
    card.dataset.attachmentName = name;
  } else {
    card.title = name;
    card.setAttribute("aria-disabled", "true");
  }
  return card;
}

export const previewStyles = `
.attachment-card{display:flex;width:fit-content;max-width:min(18rem,100%);min-width:0;align-items:center;gap:10px;border:1px solid var(--code-line,var(--line));border-radius:8px;padding:8px 10px;text-align:left;color:var(--quiet,var(--muted));font-size:12px;line-height:16px}
.attachment-type{display:grid;place-items:center;flex:none;width:32px;height:32px;background:var(--code-bg,var(--hover));border-radius:6px}
.attachment-type svg{width:16px;height:16px}
.attachment-card+.attachment-card,.attachment-card+.prose{margin-top:calc(var(--step)*2)}
.attachment-label{display:grid;min-width:0;gap:1px}
.attachment-label>:first-child{font-size:14px;line-height:20px;color:var(--text,var(--fg))}
`;
