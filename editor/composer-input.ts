import { parseReply } from "./reply";
import type { Entry } from "./transcript";

export const TEXT_LIMIT = 16000;

export function textWarning(text: string) {
  if (text.length > TEXT_LIMIT) return "인용문을 포함해 16,000자 이내로 줄여 주세요.";
  if (
    /^\s*\/(?:clear|new|compact|goal|plan|default|model|effort|resume|fork|usage|mcp|permissions)(?:\s|$)/i.test(
      text,
    )
  )
    return "명령은 원본 Orca에서 실행하세요.";
  return "";
}

export function protectPaste(
  input: HTMLTextAreaElement,
  compose: HTMLElement,
  notice: (message: string) => void,
) {
  const fileHint = "파일은 원본 Orca에서 첨부하세요.";
  function insert(event: Event, text: string, force = false) {
    if (event.defaultPrevented || !event.cancelable || input.readOnly || input.disabled) return;
    const retained = input.value.length - (input.selectionEnd - input.selectionStart);
    const preserveSelectedText = retained + text.length > TEXT_LIMIT;
    if (!force && !preserveSelectedText) return;
    event.preventDefault();
    event.stopPropagation();
    if (!text) return;
    const end = input.selectionEnd;
    const start = preserveSelectedText ? end : input.selectionStart;
    input.setRangeText(text, start, end, "end");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
  }
  input.addEventListener("paste", (event) => {
    const data = event.clipboardData;
    if (!data || event.defaultPrevented || input.readOnly || input.disabled) return;
    const files = data.files.length > 0;
    const text = data.getData("text/plain");
    insert(event, text, files);
    if (files) notice(text ? "텍스트만 붙여넣었어요. " + fileHint : fileHint);
  });
  input.addEventListener("beforeinput", (event) => {
    if (
      !event.isComposing &&
      event.data &&
      event.data.length > 1 &&
      ["insertText", "insertFromPaste", "insertFromDrop", "insertReplacementText"].includes(
        event.inputType,
      )
    )
      insert(event, event.data);
  });
  compose.addEventListener("dragover", (event) => {
    const data = event.dataTransfer;
    if (!data) return;
    if (data.types.includes("Files")) {
      event.preventDefault();
      data.dropEffect = "none";
    } else if (event.target !== input && data.types.includes("text/plain") && !input.disabled) {
      event.preventDefault();
      data.dropEffect = "copy";
    }
  });
  compose.addEventListener("drop", (event) => {
    const data = event.dataTransfer;
    if (!data || event.defaultPrevented) return;
    if (data.types.includes("Files")) {
      event.preventDefault();
      event.stopPropagation();
      notice(fileHint);
      return;
    }
    const text = data.getData("text/plain");
    if (!text || input.disabled || input.readOnly) return;
    if (event.target !== input) input.focus({ preventScroll: true });
    insert(event, text, event.target !== input);
  });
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
