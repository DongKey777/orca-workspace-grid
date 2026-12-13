import { glyph, replyIcon } from "./glyph";
import { element as el } from "./markdown";

export type ReplySnapshot = { author: "assistant" | "user"; text: string };
type Quote = { author: ReplySnapshot["author"]; label: string | null; excerpt: string };

const mine = "> Replying to my earlier message:";

export function parseReply(text: string): (Quote & { rest: string }) | null {
  if (!text.startsWith("> Replying to ")) return null;
  const header = text.split(/\r?\n/, 1)[0];
  const label = /^> Replying to the earlier message from (.+):$/.exec(header)?.[1];
  if (!label && header !== mine) return null;
  const lines: string[] = [];
  let start = text.indexOf("\n") + 1;
  while (start && text[start] === ">") {
    const end = text.indexOf("\n", start);
    const line = text.slice(start, end < 0 ? text.length : end);
    lines.push(line.replace(/^>\s?/, "").replace(/\r$/, ""));
    start = end < 0 ? text.length : end + 1;
  }
  if (!lines.length) return null;
  return {
    author: label ? "assistant" : "user",
    label: label ?? null,
    excerpt: lines.join("\n").trim(),
    rest: text.slice(start).replace(/^\r?\n/, ""),
  };
}

export function replyExcerpt(text: string) {
  const words = (parseReply(text)?.rest ?? text)
    .split(/\r?\n/)
    .filter((line) => !/^\s*(```|~~~)/.test(line))
    .map((line) => line.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+)/, ""))
    .join("\n")
    .trim();
  const chars = Array.from(words);
  return chars.length > 500 ? chars.slice(0, 499).join("").trimEnd() + "…" : words;
}

export function quoteReply(text: string, quote: Quote) {
  const header =
    quote.author === "user" ? mine : `> Replying to the earlier message from ${quote.label}:`;
  const lines = quote.excerpt.split(/\r?\n/).map((line) => (line.trim() ? "> " + line : ">"));
  return [header, ...lines, ...(text.trim() ? ["", text] : [])].join("\n");
}

export function replyChip(quote: Quote) {
  const node = el("div", "reply-chip");
  const label = quote.author === "user" ? "내 메시지에 답장함" : quote.label + "에게 답장함";
  node.title = quote.excerpt;
  node.append(
    glyph(replyIcon),
    el("span", "clip", label),
    "·",
    el("span", "clip", quote.excerpt.split("\n", 1)[0]),
  );
  return node;
}

export function createReply(getAgent: () => string, onChange: () => void) {
  const node = el("div", "reply-strip");
  const name = el("span", "clip reply-name");
  const snippet = el("span", "clip");
  const jump = el("button", "reply-jump");
  const close = el("button", "reply-cancel");
  let target: (ReplySnapshot & Quote) | null = null;
  let source: HTMLElement | undefined;
  node.hidden = true;
  node.setAttribute("role", "group");
  node.setAttribute("aria-live", "polite");
  close.type = jump.type = "button";
  close.title = "답장 취소";
  close.setAttribute("aria-label", close.title);
  close.append(glyph("M6 6l12 12M18 6 6 18"));
  jump.title = "원본 메시지 보기";
  jump.onclick = () => {
    if (!source?.isConnected && source?.dataset.messageId) {
      source =
        node
          .closest(".pane")
          ?.querySelector<HTMLElement>(
            '[data-message-id="' + CSS.escape(source.dataset.messageId) + '"]',
          ) ?? undefined;
    }
    if (source?.isConnected) source.scrollIntoView({ block: "center", inline: "nearest" });
    else node.replaceChildren(glyph(replyIcon), name, snippet, close);
  };
  function clear() {
    if (!target) return;
    target = null;
    source = undefined;
    node.hidden = true;
    node.replaceChildren();
    onChange();
  }
  close.onclick = () => {
    const input = node.closest(".compose")?.querySelector("textarea");
    clear();
    input?.focus({ preventScroll: true });
  };
  function set(author: ReplySnapshot["author"], text: string, original?: HTMLElement) {
    const label =
      author === "assistant"
        ? getAgent()
            .replace(/[\r\n]+/g, " ")
            .trim() || "Agent"
        : null;
    target = { author, text, label, excerpt: replyExcerpt(text) };
    source = original;
    const who = label || "내 메시지";
    const suffix = label ? "에게 답장 중" : "에 답장 중";
    name.replaceChildren(el("strong", "", who), suffix);
    node.setAttribute("aria-label", who + suffix);
    snippet.title = snippet.textContent = target.excerpt.split("\n", 1)[0];
    jump.setAttribute("aria-label", jump.title + " · " + snippet.title);
    jump.replaceChildren(snippet, glyph("M7 17 17 7M7 7h10v10"));
    node.replaceChildren(glyph(replyIcon), name, source ? jump : snippet, close);
    node.hidden = false;
    onChange();
  }
  return {
    node,
    set,
    clear,
    value: (text: string) => (target ? quoteReply(text, target) : text),
    active: () => !!target,
    setDisabled(disabled: boolean) {
      close.disabled = disabled;
    },
    snapshot: (): ReplySnapshot | null => target && { author: target.author, text: target.text },
  };
}

export const replyCss = `
.reply-strip,.reply-chip{display:flex;min-width:0;align-items:center;gap:6px;margin-bottom:6px;font:12px/16px var(--app-font);color:var(--muted)}
.reply-strip{padding:4px 4px 4px 8px;background:var(--hover);border-radius:8px}
.reply-strip svg{width:14px;height:14px;stroke-width:2}
.reply-strip .reply-name{flex:none;max-width:62%}
.reply-strip strong{font-weight:500;color:var(--fg)}
.reply-strip .reply-cancel{margin-left:auto;width:24px;height:24px;flex:none;padding:0}
.reply-strip .reply-jump{min-width:0;flex:1;gap:4px;padding:0;justify-content:flex-start}
.reply-strip .reply-jump:is(:hover,:focus-visible){background:transparent;text-decoration:underline;color:var(--fg)}
.reply-chip{gap:4px}
.transcript .reply-chip svg,.reply-strip .reply-jump svg{width:12px;height:12px}
.reply-chip span:first-of-type{flex:none;max-width:62%}
`;
