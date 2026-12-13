import { parseReply } from "./reply";
import type { Entry } from "./transcript";

export const TEXT_LIMIT = 16000;
const PASTE_BYTES = 32 * 1024;

export function shouldAttachText(text: string, retained: number, limit = TEXT_LIMIT) {
  if (!text) return false;
  if (retained + text.length > limit || text.length >= PASTE_BYTES) return true;
  // UTF-8 takes at most three bytes per UTF-16 code unit.
  return text.length * 3 >= PASTE_BYTES && new TextEncoder().encode(text).length >= PASTE_BYTES;
}

export function recallItems(entries: readonly (Entry & { recallable?: boolean })[]): string[] {
  const items: string[] = [];
  for (const row of entries) {
    if (
      row.kind !== "message" ||
      row.role !== "user" ||
      row.shortened ||
      row.recallable === false ||
      !row.text
    )
      continue;
    const text = (parseReply(row.text)?.rest ?? row.text).trim();
    if (text && text.length <= TEXT_LIMIT && text !== items.at(-1)) items.push(text);
  }
  return items.reverse();
}

// A textarea doesn't expose the line number of its caret. Mirror the actual
// wrapping width and text metrics only when a history gesture needs them.
export function visualEdge(input: HTMLTextAreaElement, edge: "start" | "end") {
  const { value, selectionStart: at, selectionEnd } = input;
  if (at !== selectionEnd) return false;
  const point = edge === "start" ? 0 : value.length;
  if (at === point) return true;
  if (edge === "start" ? value.slice(0, at).includes("\n") : value.slice(at).includes("\n"))
    return false;
  if (input.wrap === "off") return true;
  const css = getComputedStyle(input);
  const width = input.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
  if (!(width > 0)) return false;
  const mirror = document.createElement("div");
  mirror.style.cssText =
    "position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;contain:layout style;box-sizing:content-box;margin:0;padding:0;border:none";
  mirror.style.width = width + "px";
  for (const key of [
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "font-stretch",
    "font-feature-settings",
    "font-kerning",
    "line-height",
    "letter-spacing",
    "word-spacing",
    "word-break",
    "white-space",
    "overflow-wrap",
    "text-indent",
    "tab-size",
    "direction",
    "line-break",
    "text-transform",
  ])
    mirror.style.setProperty(key, css.getPropertyValue(key));
  const node = document.createTextNode(value + "\u200b");
  mirror.append(node);
  document.body.append(mirror);
  try {
    const range = document.createRange();
    const top = (index: number) => {
      range.setStart(node, index);
      range.collapse(true);
      return range.getClientRects()[0]?.top;
    };
    const a = top(at),
      b = top(point);
    return a !== undefined && b !== undefined && Math.abs(a - b) < 1;
  } finally {
    mirror.remove();
  }
}
