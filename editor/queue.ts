import { glyph } from "./glyph";
import type { ImageRef } from "./images";
import { element as el } from "./markdown";
import type { QueueView } from "./protocol";
import { parseReply, replyChip } from "./reply";
import { newId } from "./sync";
import { button, icon } from "./view";

export type QueueCard = {
  id: string;
  text: string;
  images?: number;
  imageRefs?: ImageRef[];
  files?: string[];
  status?: string;
};

export function queueContent(card: QueueCard) {
  const quote = parseReply(card.text);
  const text = (quote?.rest ?? card.text).trim();
  const attachments = [...(card.files ?? [])];
  const count = card.images ?? card.imageRefs?.length ?? 0;
  if (count) {
    attachments.push(`이미지 ${count}개`);
    for (const image of card.imageRefs ?? []) {
      const name = image.alt?.trim();
      if (name && name !== "이미지")
        attachments.push(/^orca-paste-\d+[-.]/.test(name) ? "붙여넣은 이미지" : name);
    }
  }
  return {
    text: text || quote || attachments.length ? text : "원본 채팅에서 메시지를 확인하세요.",
    quote,
    attachments: attachments.join(" · "),
  };
}

export function workspaceAction(openWorkspace: () => Promise<void>, hint: string) {
  const open = button("원본 작업 공간 열기", "workspace-jump");
  open.append(glyph("M7 17 17 7M7 7h10v10"));
  const notice = el("div", "workspace-error");
  notice.setAttribute("role", "status");
  let key: string | undefined;
  let opening = false;

  function update(next: string | undefined) {
    if (key !== next) notice.textContent = "";
    key = next;
    open.disabled = !key || opening;
    open.title = key ? hint : "지금은 원본 작업 공간을 열 수 없어요.";
  }

  open.onclick = async (event) => {
    if (!event.isTrusted || event.detail > 1 || !key || opening || !open.isConnected) return;
    const target = key;
    opening = open.disabled = true;
    notice.textContent = "";
    try {
      await openWorkspace();
    } catch {
      if (key === target) notice.textContent = "원본 작업 공간을 열지 못했어요.";
    } finally {
      opening = false;
      open.disabled = !key;
    }
  };
  return { open, notice, update };
}

function queueRow(card: QueueCard) {
  const row = el("li", "queue-row");
  row.dataset.queuedMessageId = card.id;
  const { text, quote, attachments } = queueContent(card);
  if (quote) {
    const chip = replyChip(quote);
    if (chip.lastElementChild) chip.lastElementChild.textContent = quote.excerpt;
    row.append(chip);
  }
  if (text) row.append(el("div", "queue-text", text));
  if (attachments) {
    const files = el("div", "queue-files", attachments);
    files.prepend(glyph("m21 11-9 9a6 6 0 0 1-8-9l9-9a4 4 0 0 1 6 6L9 18a2 2 0 0 1-3-3l9-9"));
    row.append(files);
  }
  if (card.status) row.append(el("div", "queue-status", card.status));
  return row;
}

export function createQueue(openWorkspace: () => Promise<void>) {
  const node = el("section", "queue");
  node.dataset.nativeChatQueue = "";
  node.hidden = true;
  node.setAttribute("aria-label", "메시지 대기열");
  const header = el("div", "queue-header");
  const label = el("span");
  label.setAttribute("aria-live", "polite");
  const fold = el("button", "queue-fold");
  fold.type = "button";
  fold.append(label, icon("swap"));
  const list = el("ol", "queue-list");
  list.id = `queue-${newId()}`;
  list.setAttribute("aria-label", "대기 중인 메시지");
  fold.setAttribute("aria-controls", list.id);
  const action = workspaceAction(openWorkspace, "원본 채팅에서 대기열을 변경하세요.");
  header.append(fold, action.open);
  node.append(header, action.notice, list);

  function setFolded(folded: boolean) {
    list.hidden = folded;
    fold.setAttribute("aria-expanded", String(!folded));
  }
  fold.onclick = () => setFolded(!list.hidden);

  let previous: QueueView | undefined;
  let drawn = "";
  function update(view: QueueView | undefined, canOpen: boolean) {
    const count = view?.cards.length ?? 0;
    node.hidden = !count && !view?.pause;
    action.update(canOpen && !node.hidden ? view?.key : undefined);
    if (previous === view) return;
    previous = view;
    if (!count || !drawn) setFolded(!count);
    fold.disabled = !count;
    const title = view?.pause ? "대기열 일시 중지됨" : "대기 중";
    const summary = count ? `${title} · ${count}개` : title;
    if (label.textContent !== summary) label.textContent = summary;

    const signature = count ? JSON.stringify(view?.cards) : "";
    if (drawn === signature) return;
    drawn = signature;
    list.replaceChildren(...(view?.cards ?? []).map(queueRow));
  }
  return { node, update };
}

export const queueCss = `
.workspace-jump{min-width:0;white-space:normal;overflow-wrap:anywhere;font:500 12px/16px var(--app-font)}
.workspace-jump svg{width:13px;height:13px}
.workspace-error{color:var(--danger);font:12px/16px var(--app-font);padding:2px 12px 6px;overflow-wrap:anywhere}
.workspace-error:empty{display:none}
.queue{margin:0 0 8px;background:color-mix(in srgb,var(--orca-muted,var(--hover)) 50%,transparent);border:1px solid var(--line);border-radius:10px;font:12px/16px var(--chat-font);color:var(--muted);box-shadow:0 1px 2px #0000000d}
.queue-header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:3px;padding:4px 6px}
.queue-fold{min-width:0;white-space:normal;gap:6px;font-weight:500;color:var(--fg)}
.queue-fold svg{height:12px;width:12px}
.queue-fold[aria-expanded=true] svg{transform:rotate(180deg)}
.queue-fold:disabled{opacity:1}
.queue-fold:disabled svg{display:none}
.queue .workspace-jump{margin-left:auto}
.queue-list{margin:0 6px 5px;padding:0 6px 0 25px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;max-height:clamp(48px,26cqh,156px)}
.queue-row{padding:5px 0 5px 2px;overflow-wrap:anywhere;user-select:text}
.queue-row+.queue-row{border-top:1px solid var(--line)}
.queue-text{font-size:var(--chat-size);line-height:var(--chat-line);color:var(--fg);white-space:pre-wrap}
.queue .reply-chip{margin:0 0 2px;font:inherit;align-items:flex-start}
.queue .reply-chip svg,.queue-files svg{width:13px;height:13px;margin-top:1px}
.queue .reply-chip span:last-child{white-space:pre-wrap;overflow-wrap:anywhere}
.queue-files{display:flex;align-items:flex-start;gap:4px;margin-top:2px}
.queue-status{margin-top:2px;color:var(--fg);font-weight:500}
`;
