import { element as el } from "./markdown";
import { button } from "./view";
import type { PromptSuggestion } from "./protocol";

const idle = "무엇이든 물어보세요.";

export function acceptsSuggestionKey(
  e: Pick<
    KeyboardEvent,
    "key" | "keyCode" | "isComposing" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey" | "repeat"
  >,
) {
  return (
    (e.key === "Tab" || e.key === "ArrowRight") &&
    !e.isComposing &&
    e.keyCode !== 229 &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.shiftKey &&
    !e.metaKey &&
    !e.repeat
  );
}

export function suggestionField(input: HTMLTextAreaElement) {
  const node = el("div", "suggestion-field");
  const hint = el("div", "prompt-suggestion");
  hint.dir = "auto";
  hint.hidden = true;
  const mirror = el("span");
  mirror.setAttribute("aria-hidden", "true");
  const badge = button("추천 문구 사용", "suggestion-tab");
  badge.tabIndex = -1;
  badge.textContent = "Tab";
  hint.append(mirror, badge);
  node.append(input, hint);
  let shown: PromptSuggestion | undefined;
  let pressed: string | undefined;

  function update(next?: PromptSuggestion) {
    if (input.value !== "" || input.disabled || input.readOnly) next = undefined;
    if (
      shown?.id === next?.id &&
      shown?.text === next?.text &&
      input.placeholder === (next?.text ?? idle)
    )
      return;
    shown = next;
    input.placeholder = next?.text ?? idle;
    mirror.textContent = next?.text ?? "";
    hint.hidden = !next;
    if (next) input.setAttribute("aria-keyshortcuts", "Tab ArrowRight");
    else input.removeAttribute("aria-keyshortcuts");
  }
  function accept() {
    const suggestion = shown;
    if (
      !suggestion ||
      input.value !== "" ||
      input.disabled ||
      input.readOnly ||
      !input.isConnected ||
      document.hidden
    )
      return false;
    input.focus({ preventScroll: true });
    if (document.activeElement !== input || shown !== suggestion || input.value !== "")
      return false;
    // Keep the change on the textarea's native undo stack when supported.
    if (!document.execCommand?.("insertText", false, suggestion.text) && !input.value) {
      input.setRangeText(suggestion.text, 0, 0, "end");
      input.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText", data: suggestion.text }),
      );
    }
    return true;
  }
  badge.onpointerdown = () => {
    pressed = shown?.id;
  };
  badge.onmousedown = (e) => e.preventDefault();
  badge.onclick = (e) => {
    if (e.isTrusted && (e.detail === 0 || pressed === shown?.id)) accept();
    pressed = undefined;
  };
  function keydown(e: KeyboardEvent) {
    if (!e.isTrusted || !acceptsSuggestionKey(e) || !accept()) return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  return { node, update, keydown };
}

export const suggestionCss = `
.suggestion-field{position:relative;min-width:0}
.compose .suggestion-field textarea{white-space:break-spaces;overflow-wrap:break-word}
.prompt-suggestion{position:absolute;inset:4px 8px;overflow:hidden;pointer-events:none;white-space:break-spaces;overflow-wrap:break-word;user-select:none;font-family:var(--chat-font);font-size:var(--chat-size);line-height:var(--chat-line)}
.prompt-suggestion>span{visibility:hidden}
.compose .suggestion-tab{margin-inline-start:calc(var(--chat-ui-size)*3/7);vertical-align:middle;pointer-events:auto;border:1px solid color-mix(in srgb,var(--line) 80%,transparent);border-radius:4px;background:color-mix(in srgb,var(--orca-secondary,var(--hover)) 70%,transparent);color:var(--muted);font-size:calc(var(--chat-ui-size)*11/14);line-height:calc(var(--chat-ui-size)*8/7);font-weight:500;opacity:.8;padding:0 calc(var(--chat-ui-size)/3.5)}
.compose .suggestion-tab:enabled:hover{opacity:1}
`;
