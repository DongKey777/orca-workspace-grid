import { element as el } from "./markdown";
import { imageStrip, type ImageRef } from "./images";
import { button, icon } from "./view";
import { shouldAttachText, TEXT_LIMIT } from "./composer-input";

export type Attachment =
  | { kind: "stored"; index: number; name: string }
  | { kind: "existing"; index: number; ref: ImageRef }
  | { kind: "new"; file: File; pastedText?: true };

const MiB = 1024 * 1024;
const inlineTypes = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
]);

function imageType(file: File) {
  return inlineTypes.get(file.name.match(/\.([a-z]+)$/i)?.[1].toLowerCase() ?? "");
}

function attachmentError(items: Attachment[], imagesOnly: boolean) {
  if (items.length > 64) return "파일은 한 번에 64개까지 첨부할 수 있어요.";
  let images = 0;
  let bytes = 0;
  for (const item of items) {
    if (item.kind === "stored") continue;
    if (item.kind === "existing") {
      images++;
      continue;
    }
    const { file } = item;
    if (
      !file.name.trim() ||
      file.name === "." ||
      file.name === ".." ||
      /[\\/\x00-\x1f\x7f]/.test(file.name)
    )
      return "첨부할 파일 이름을 확인해 주세요.";
    if (new TextEncoder().encode(file.name).length > 200)
      return "파일 이름을 200바이트 이내로 줄인 뒤 다시 첨부하세요.";
    if (imageType(file)) images++;
    else if (imagesOnly) return "PNG, JPEG, GIF, WebP 이미지만 첨부할 수 있어요.";
    if (file.size > 50 * MiB) return "파일 하나의 크기는 50MiB까지 허용됩니다.";
    bytes += file.size;
  }
  if (images > 20) return "이미지는 한 번에 20개까지 첨부할 수 있어요.";
  if (bytes > 64 * MiB) return "한 메시지의 첨부 파일은 합계 64MiB를 넘을 수 없어요.";
}

export function createAttachments(
  input: HTMLTextAreaElement,
  dropZone: HTMLElement,
  onChange: () => void,
  options: { imagesOnly?: boolean } = {},
) {
  const events = new AbortController();
  const { signal } = events;
  const attach = button("파일 첨부", "attachment-trigger", "plus");
  const node = el("div", "attachment-list");
  node.dataset.nativeChatComposerAttachments = "";
  const tiles = el("div", "attachment-tiles");
  const warning = el("div", "attachment-warning");
  warning.setAttribute("role", "alert");
  node.append(tiles, warning);
  node.hidden = true;
  const urls = new Set<string>();
  let selection: Attachment[] = [];
  let dialog: HTMLDialogElement | undefined;
  let picker: HTMLInputElement | undefined;
  function unavailable() {
    return signal.aborted || attach.disabled || input.disabled || input.readOnly;
  }

  const limit = dropZone.classList.contains("queue-compose") ? Infinity : TEXT_LIMIT;
  function report(text = "") {
    if (input.value.length > limit)
      text += (text ? " " : "") + "메시지가 16,000자를 넘어요. 줄이거나 파일로 첨부하세요.";
    warning.textContent = text;
    warning.hidden = !text;
    tiles.hidden = !selection.length;
    node.hidden = !text && !selection.length;
  }

  function clear() {
    dialog?.close();
    dialog = undefined;
    tiles.replaceChildren();
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
  }

  function newAttachment(file: File) {
    const type = imageType(file);
    const chip = el("div", "attachment-file");
    chip.title = file.name;
    const glyph = icon("grid");
    glyph
      .querySelector("path")!
      .setAttribute(
        "d",
        "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6 M8 13h8 M8 17h5",
      );
    chip.append(glyph, el("span", "clip", file.name));
    if (!type) return chip;
    const url = URL.createObjectURL(file.slice(0, file.size, type));
    urls.add(url);
    const thumb = button("이미지 보기 · " + file.name, "attachment-thumb");
    const image = el("img");
    image.alt = file.name;
    image.draggable = false;
    image.onerror = () => thumb.replaceWith(chip);
    image.src = url;
    thumb.replaceChildren(image);
    thumb.onclick = () => {
      const view = el("dialog", "attachment-preview");
      dialog = view;
      view.setAttribute("aria-label", file.name);
      const close = button("닫기", "attachment-preview-close", "close");
      close.autofocus = true;
      close.onclick = () => view.close();
      view.append(image.cloneNode(), close);
      view.onclick = (e) => {
        if (e.target === view) view.close();
      };
      view.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          view.close();
        }
      };
      view.onclose = () => {
        if (dialog === view) dialog = undefined;
        view.remove();
      };
      document.body.append(view);
      view.showModal();
    };
    return thumb;
  }

  function draw() {
    clear();
    report();
    selection.forEach((item, index) => {
      const tile = el("div", "attachment-item");
      const preview =
        item.kind === "existing"
          ? imageStrip([item.ref])
          : item.kind === "stored"
            ? el("span", "attachment-file clip", item.name)
            : newAttachment(item.file);
      const remove = button("첨부파일 삭제", "attachment-remove", "close");
      remove.disabled = attach.disabled;
      remove.onclick = () => {
        if (unavailable()) return;
        selection.splice(index, 1);
        draw();
        input.focus({ preventScroll: true });
        onChange();
      };
      tile.append(preview, remove);
      tiles.append(tile);
    });
  }

  function add(files: File[], pastedText?: File): boolean {
    if (unavailable() || !files.length) return false;
    const next: Attachment[] = selection.concat(
      files.map((file) => ({
        kind: "new",
        file,
        ...(file === pastedText ? { pastedText: true as const } : {}),
      })),
    );
    const error = attachmentError(next, !!options.imagesOnly);
    if (error) {
      report(error);
      return false;
    }
    selection = next;
    draw();
    tiles.scrollTop = tiles.scrollHeight;
    input.focus({ preventScroll: true });
    onChange();
    return true;
  }

  function cancelPicker() {
    picker?.remove();
    picker = undefined;
  }
  attach.onclick = (event) => {
    if (!event.isTrusted || unavailable()) return;
    cancelPicker();
    const field = el("input", "attachment-picker");
    picker = field;
    field.type = "file";
    field.hidden = true;
    field.multiple = true;
    if (options.imagesOnly) field.accept = Array.from(new Set(inlineTypes.values())).join(",");
    field.onchange = () => {
      if (picker !== field) return;
      const files = Array.from(field.files ?? []);
      cancelPicker();
      add(files);
    };
    field.oncancel = () => {
      if (picker === field) cancelPicker();
    };
    node.append(field);
    field.click();
  };

  let serial = 0;
  function stageText(event: Event, text: string, files: File[] = []) {
    if (!text || event.defaultPrevented || !event.cancelable || input.readOnly || input.disabled)
      return false;
    const retained = input.value.length - (input.selectionEnd - input.selectionStart);
    if (!shouldAttachText(text, retained, limit)) return false;
    event.preventDefault();
    event.stopPropagation();
    // A paste adds a local file without uploading or replacing the current draft.
    const name = "붙여넣은 텍스트" + (serial ? " " + (serial + 1) : "") + ".txt";
    const file = new File([text], name, { type: "text/plain;charset=utf-8" });
    if (add([...files, file], file)) {
      serial++;
      return true;
    }
    // Even a disabled attachment control must not lose the tail of the text.
    // Keep selected draft text too when the expected file could not be staged.
    const at = input.selectionEnd;
    input.setRangeText(text, at, at, "end");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    report(
      files.length
        ? "파일을 첨부할 수 없어 텍스트만 입력창에 넣었어요."
        : "파일을 첨부할 수 없어 입력창에 원문을 넣었어요.",
    );
    return true;
  }

  input.addEventListener(
    "paste",
    (event) => {
      const data = event.clipboardData;
      if (!data || event.defaultPrevented) return;
      const files = Array.from(data.files);
      if (stageText(event, data.getData("text/plain"), files) || !files.length) return;
      event.preventDefault();
      event.stopPropagation();
      add(files);
    },
    { signal },
  );
  input.addEventListener(
    "beforeinput",
    (event) => {
      if (
        event.isComposing ||
        !event.data ||
        event.data.length <= 1 ||
        !["insertText", "insertFromPaste", "insertFromDrop", "insertReplacementText"].includes(
          event.inputType,
        )
      )
        return;
      stageText(event, event.data);
    },
    { signal },
  );
  input.addEventListener("input", () => report(), { signal });

  const drag = (event: DragEvent) => {
    const data = event.dataTransfer;
    if (!data) return;
    if (!data.types.includes("Files")) {
      if (
        data.types.includes("text/plain") &&
        !input.disabled &&
        !input.readOnly &&
        event.target !== input
      ) {
        event.preventDefault();
        data.dropEffect = "copy";
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    data.dropEffect = unavailable() ? "none" : "copy";
    dropZone.classList.toggle("attachment-drag", !unavailable());
  };
  const leave = () => dropZone.classList.remove("attachment-drag");
  dropZone.addEventListener("dragenter", drag, { signal });
  dropZone.addEventListener("dragover", drag, { signal });
  dropZone.addEventListener(
    "dragleave",
    (event) => {
      if (!(event.relatedTarget instanceof Node && dropZone.contains(event.relatedTarget))) leave();
    },
    { signal },
  );
  dropZone.addEventListener(
    "drop",
    (event) => {
      leave();
      const data = event.dataTransfer;
      if (!data || event.defaultPrevented) return;
      if (!data.types.includes("Files")) {
        const text = data.getData("text/plain");
        if (
          stageText(event, text) ||
          !text ||
          input.disabled ||
          input.readOnly ||
          event.target === input
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        input.focus({ preventScroll: true });
        input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
        input.dispatchEvent(
          new InputEvent("input", { bubbles: true, inputType: "insertFromDrop" }),
        );
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (unavailable()) return;
      if (Array.from(data.items).some((item) => item.webkitGetAsEntry?.()?.isDirectory))
        return report("폴더 대신 파일을 선택하세요.");
      add(Array.from(data.files));
    },
    { signal },
  );

  return {
    node,
    button: attach,
    items: () => selection.slice(),
    setDisabled(disabled: boolean) {
      if (signal.aborted || attach.disabled === disabled) return;
      attach.disabled = disabled;
      if (disabled) {
        cancelPicker();
        leave();
      }
      tiles
        .querySelectorAll<HTMLButtonElement>(".attachment-remove")
        .forEach((b) => (b.disabled = disabled));
    },
    reset(items: Attachment[]) {
      if (signal.aborted) return;
      cancelPicker();
      leave();
      selection = items.slice();
      draw();
    },
    dispose() {
      events.abort();
      attach.disabled = true;
      cancelPicker();
      leave();
      clear();
      selection = [];
      node.hidden = true;
    },
  };
}

export const attachmentsCss = `
.attachment-trigger{flex:none;width:32px;height:32px;color:var(--muted);padding:0;border-radius:8px}
.attachment-trigger svg{width:16px;height:16px;stroke-width:2}
.attachment-drag{outline:2px dashed var(--accent);outline-offset:-2px}
.attachment-list{min-width:0;overflow-wrap:anywhere}
.attachment-tiles{display:flex;flex-wrap:wrap;gap:8px;padding:6px 7px 8px 4px;max-height:min(198px,max(72px,30cqh));overflow:auto;overscroll-behavior:contain;scrollbar-width:thin}
.attachment-item{position:relative;flex:none;max-width:100%}
.attachment-thumb,.attachment-file,.attachment-item .image-tile{display:flex;flex:none;align-items:center;height:56px;padding:0;border:1px solid var(--line);border-radius:8px;background:var(--chat-canvas);overflow:hidden}
.attachment-list .attachment-item .image-strip{margin:0}
.attachment-thumb,.attachment-item .image-strip .image-tile{width:56px;height:56px;cursor:zoom-in}
.attachment-thumb:enabled:hover{border-color:var(--accent)}
.attachment-thumb img{width:100%;height:100%;object-fit:cover}
.attachment-file{max-width:min(160px,100%);gap:8px;padding:0 8px;color:var(--fg);font-size:12px}
.attachment-file svg{color:var(--muted);width:20px;height:20px}
.attachment-item .attachment-remove{display:flex;position:absolute;top:-6px;right:-6px;width:16px;height:16px;min-width:0;min-height:0;padding:0;border-radius:50%;border:1px solid var(--line);background:var(--chat-canvas);color:var(--muted);box-shadow:0 1px 2px #0000000d}
.attachment-remove svg{width:12px;height:12px;stroke-width:2}
.attachment-warning{color:var(--danger);font-size:12px;padding:4px 6px}
.attachment-preview{background:transparent;border:none;width:100%;height:100%;max-width:none;max-height:none;padding:0;margin:0}
.attachment-preview[open]{display:grid;place-items:center}
.attachment-preview::backdrop{background:rgb(0 0 0 / 80%)}
.attachment-preview img{max-width:100%;max-height:100%;object-fit:contain}
.attachment-preview-close{position:absolute;top:12px;right:12px;padding:8px;background:var(--bg)}
@container(max-width:340px){.attachment-trigger{width:26px;height:26px}}
`;
