import { glyph } from "./glyph";
import { copyText } from "./clipboard";
import { element as el } from "./markdown";
import { parseReply, quoteReply, replyChip } from "./reply";
import { newId } from "./sync";
import { button, icon } from "./view";
import { createAttachments, type Attachment } from "./attachments";
import type { ImageRef } from "./images";

export type QueueCard = {
  id: string;
  text: string;
  fingerprint: string;
  editable: boolean;
  removable: boolean;
  sendable?: boolean;
  batchKey?: string;
  pauseKey?: string;
  batchReady?: boolean;
  images?: number;
  imageRefs?: ImageRef[];
  files?: string[];
  status?: string;
};
export type QueueMove = {
  anchorId: string;
  anchorFingerprint: string;
  direction: "before" | "after";
};
export type QueueAction =
  | "move"
  | "acquire"
  | "renew"
  | "release"
  | "update"
  | "delete"
  | "send"
  | "resume"
  | "sendAll";
type Act = (
  action: QueueAction,
  card: QueueCard,
  editId: string,
  text?: string,
  attachments?: Attachment[],
  move?: QueueMove,
) => Promise<{ leaseMs?: number }>;
type Edit = {
  card: QueueCard;
  draft: ReturnType<typeof queuedDraft>;
  id: string;
  phase: "acquiring" | "held" | "saving" | "recover";
  timer?: number;
  pending?: Promise<unknown>;
  attachments?: ReturnType<typeof createAttachments>;
};

export function queuedDraft(original: string) {
  const quote = parseReply(original);
  const value = (quote?.rest ?? original).replace(/\r\n?/g, "\n");
  function serialize(text: string) {
    if (text === value) return original;
    return quote ? quoteReply(text, quote) : text;
  }
  return { value, quote, serialize };
}

function imageCount(card: QueueCard) {
  return card.images ?? card.imageRefs?.length ?? 0;
}

function imageLabel(ref: ImageRef) {
  const name = ref.alt?.trim();
  return name && /^orca-paste-\d+[-.]/.test(name) ? "붙여넣은 이미지" : name || "이미지";
}

// Omitting the array keeps the host's exact image blocks. An empty array removes them all.
function changedAttachments(current: Edit) {
  const items = current.attachments?.items();
  if (!items) return;
  if (
    items.length === imageCount(current.card) + (current.card.files?.length ?? 0) &&
    items.every((item, index) =>
      index < imageCount(current.card)
        ? item.kind === "existing" && item.index === index
        : item.kind === "stored" && item.index === index - imageCount(current.card),
    )
  )
    return;
  return items;
}

function disposeAttachments(current: Edit) {
  const attachments = current.attachments;
  if (!attachments) return;
  attachments.dispose();
  attachments.node.remove();
  attachments.button.remove();
}

const paths = {
  pencil: "M14 5l5 5 M4 16L17 3a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1z",
  trash:
    "M3 6h18 M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2 M5 6v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6 M10 10v8 M14 10v8",
  list: "M3 5h13 M3 12h13 M3 19h6 M16 16l-3 3 3 3 M13 19h6q2 0 2-2V5",
  grip: "M9 5h.1 M15 5h.1 M9 12h.1 M15 12h.1 M9 19h.1 M15 19h.1",
  steer: "M4 4v6a5 5 0 0 0 5 5h11 M15 10l5 5-5 5",
  send: "M21 3L3 10l8 3 3 8 7-18z M11 13L21 3",
  image:
    "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2 M21 15l-5-5L5 21 M10 8a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
};

export function createQueue(act: Act, focus: () => void) {
  const node = el("div", "queue");
  node.dataset.nativeChatQueue = "";
  node.hidden = true;
  node.setAttribute("aria-live", "polite");
  const fold = button("대기 중", "queue-fold");
  const label = el("span", "clip");
  fold.replaceChildren(label, icon("swap"));
  const header = el("div", "queue-header");
  const sendAll = button("모두 보내기", "queue-send-all");
  sendAll.prepend(glyph(paths["send"]));
  let pressedBatch: string | undefined;
  sendAll.onpointerdown = () => {
    pressedBatch = cards[0]?.batchKey;
  };
  sendAll.onclick = (e) => {
    const current = cards[0];
    if (e.isTrusted && e.detail < 2 && current && (!e.detail || current.batchKey === pressedBatch))
      void send("sendAll", current, sendAll);
    pressedBatch = undefined;
  };
  const resume = button("재개", "queue-resume");
  const clear = button("모두 지우기", "queue-clear");
  let confirmKey: string | undefined, pressKey: string | undefined;
  function resetClear() {
    confirmKey = undefined;
    clear.textContent = "모두 지우기";
  }
  clear.onblur = resetClear;
  clear.onkeydown = (e) => {
    if (e.key === "Escape") resetClear();
  };
  clear.onclick = async (e) => {
    const key = cards[0]?.pauseKey;
    if (
      !e.isTrusted ||
      !key ||
      clear.disabled ||
      !pause ||
      disposed ||
      !writable ||
      edit ||
      delivery ||
      removing
    )
      return;
    if (confirmKey !== key) {
      confirmKey = key;
      clear.textContent = cards.length + "개 삭제 확인";
      return;
    }
    resetClear();
    report();
    const pending = cards.slice();
    removing = pending[0].id;
    sync();
    try {
      for (const card of pending) {
        if (
          disposed ||
          !writable ||
          !pause ||
          !cards.some((c) => c.id === card.id && c.fingerprint === card.fingerprint)
        )
          break;
        await act("delete", card, newId());
      }
    } catch {
      if (!disposed) report("변경된 메시지는 지우지 못했어요. 대기열을 확인하세요.");
    } finally {
      removing = undefined;
      if (!disposed) sync();
    }
  };
  resume.onpointerdown = () => {
    pressKey = cards[0]?.pauseKey;
  };
  resume.onclick = (e) => {
    if (
      e.isTrusted &&
      e.detail < 2 &&
      cards[0]?.pauseKey &&
      (!e.detail || cards[0].pauseKey === pressKey)
    )
      void send("resume", cards[0], resume);
    pressKey = undefined;
  };
  header.append(fold, sendAll, clear, resume);
  const helper = el(
    "div",
    "queue-helper",
    "에이전트가 작업을 마친 뒤 대기 중인 메시지를 보내세요.",
  );
  const list = el("ul", "queue-list");
  list.id = "queue-" + newId();
  list.setAttribute("aria-label", "대기 중인 메시지");
  const more = button("", "queue-more");
  for (const control of [fold, more]) control.setAttribute("aria-controls", list.id);
  const notice = el("div", "queue-notice");
  notice.hidden = true;
  node.append(header, helper, list, more, notice);

  const editor = el("li", "queue-editor");
  editor.dataset.queuedMessageEditor = "";
  const heading = el("div", "queue-heading");
  const body = el("div", "queue-compose");
  const input = el("textarea");
  input.rows = 1;
  input.setAttribute("aria-label", "메시지 편집 중");
  const actions = el("div", "queue-actions");
  const save = button("저장", "queue-save");
  const cancel = button("취소", "queue-cancel");
  const copy = button("복사", "queue-copy");
  const warning = el("div", "queue-warning");
  warning.setAttribute("role", "status");
  const tooLong = el("div", "queue-warning", "너무 길어서 저장할 수 없습니다. 줄이세요.");
  tooLong.setAttribute("role", "status");
  actions.append(cancel, copy, save);
  body.append(input, warning, tooLong, actions);
  editor.append(heading, body);

  let cards: QueueCard[] = [];
  let edit: Edit | undefined;
  let removing: string | undefined;
  let delivery: "sending" | "moving" | "checking" | undefined;
  let drag:
    | { handle: HTMLButtonElement; pointer: number; x: number; y: number; target?: HTMLElement }
    | undefined;
  let pause: string | undefined;
  let working = false;
  let writable = false;
  let disposed = false;
  const expanded = new Set<string>();
  const widths = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const row = target.closest<HTMLElement>(".queue-row");
      const toggle = row?.querySelector<HTMLButtonElement>(".queue-expand");
      if (toggle && row && target.clientWidth && !expanded.has(row.dataset.queuedMessageId!))
        toggle.hidden =
          !row.querySelector(".reply-chip") &&
          !target.textContent?.includes("\n") &&
          target.scrollWidth <= target.clientWidth;
    }
  });

  function report(text = "") {
    notice.hidden = !text;
    notice.replaceChildren();
    if (!text) return;
    const dismiss = button("닫기", "icon", "close");
    dismiss.onclick = () => {
      report();
      sync();
    };
    notice.append(el("span", "", text), dismiss);
  }
  function sync() {
    const count = cards.length;
    node.hidden = !count && !edit && notice.hidden;
    if (node.hidden) {
      list.hidden = false;
      node.classList.remove("queue-all");
      return;
    }
    const title = pause ? "일시 중지됨" : "대기 중";
    const busy = !writable || !!removing || !!delivery;
    if (busy || edit || list.hidden) cancelDrag();
    for (const grip of list.querySelectorAll<HTMLButtonElement>(".queue-grip")) {
      grip.disabled = !writable || !!edit;
      grip.setAttribute("aria-disabled", String(busy || !!edit));
    }
    sendAll.hidden = !cards[0]?.batchKey;
    sendAll.disabled = busy || working || !!edit || !cards[0]?.batchReady;
    clear.hidden = resume.hidden = !pause || !cards[0]?.pauseKey;
    clear.disabled = resume.disabled = busy || !!edit || working;
    if (confirmKey && confirmKey !== cards[0]?.pauseKey) resetClear();
    header.hidden = !count && !edit;
    helper.hidden = !working || !!pause || count < 2;
    const text = list.hidden && count ? (pause ? title + " · " : "") + count + "개 대기 중" : title;
    if (label.textContent !== text) label.textContent = text;
    fold.title = pause && resume.hidden ? "일시 중지됨 · 원본 채팅에서 재개하세요." : text;
    fold.setAttribute("aria-label", text);
    fold.setAttribute("aria-expanded", String(!list.hidden));
    fold.hidden = !count && !edit;
    more.hidden = count <= 1 || list.hidden || !!edit;
    const all = node.classList.contains("queue-all");
    const moreLabel = all ? "간단히 보기" : "+" + Math.max(0, count - 1) + "개 더";
    if (more.textContent !== moreLabel) {
      more.textContent = moreLabel;
      more.setAttribute("aria-label", moreLabel);
    }
    more.setAttribute("aria-expanded", String(all));
    node.toggleAttribute("data-editing", !!edit);
    for (const b of Array.from(
      list.querySelectorAll<HTMLButtonElement>(".queue-tools button, .queue-send"),
    )) {
      b.disabled = busy || (!!edit && !b.classList.contains("queue-delete"));
      if (b.classList.contains("queue-send")) {
        const title = working ? "지금 보내기" : "보내기";
        if (b.getAttribute("aria-label") !== title) {
          b.title = working
            ? "에이전트가 작업하는 동안 지금 보냅니다"
            : "이 메시지를 지금 보냅니다";
          b.setAttribute("aria-label", title);
          b.replaceChildren(glyph(paths[working ? "steer" : "send"]), title);
        }
      }
    }
    if (edit) {
      const recovery = edit.phase === "recover";
      input.readOnly = edit.phase !== "held";
      edit.attachments?.setDisabled(busy || input.readOnly);
      cancel.disabled = edit.phase === "saving";
      const cancelLabel = recovery ? "닫기" : "취소";
      if (cancel.textContent !== cancelLabel) {
        cancel.textContent = cancelLabel;
        cancel.setAttribute("aria-label", cancelLabel);
        cancel.title = cancelLabel;
      }
      copy.hidden = !recovery;
      save.hidden = recovery;
      // The worker's 64 KiB limit includes the JSON envelope and escaped text.
      const encoded = JSON.stringify(edit.draft.serialize(input.value));
      const oversized = new TextEncoder().encode(encoded).byteLength > 60 * 1024;
      tooLong.hidden = !oversized || !!warning.textContent;
      const imageTotal = edit.attachments?.items().length ?? imageCount(edit.card);
      save.disabled =
        busy ||
        !!edit.pending ||
        input.readOnly ||
        oversized ||
        (!input.value.trim() && !imageTotal);
      warning.hidden = !warning.textContent;
    }
  }
  function setFolded(value: boolean) {
    list.hidden = value;
    sync();
    if (!value && edit) sizeEditor();
  }
  fold.onclick = () => setFolded(!list.hidden);
  more.onclick = () => {
    node.classList.toggle("queue-all");
    sync();
  };

  // Release after an outstanding acquisition, renewal or save, including when the pane closes.
  function release(current: Edit) {
    clearTimeout(current.timer);
    if (current.phase === "recover") return;
    const end = () => act("release", current.card, current.id);
    void Promise.resolve(current.pending)
      .then(end, end)
      .catch(() => {});
  }
  function recover(current: Edit, reason: string) {
    if (disposed || edit !== current || current.phase === "recover") return;
    release(current);
    current.phase = "recover";
    warning.textContent = reason + " 편집한 내용을 복사해 두세요.";
    setFolded(false);
  }
  function closeEditor() {
    if (!edit) return;
    const refocus = editor.contains(document.activeElement);
    release(edit);
    disposeAttachments(edit);
    body.querySelector(".reply-chip")?.remove();
    edit = undefined;
    input.value = "";
    editor.remove();
    render();
    if (refocus && !disposed) focus();
  }
  function sizeEditor() {
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
    const top = editor.offsetTop;
    const end = top + editor.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    if (end > list.scrollTop + list.clientHeight) list.scrollTop = end - list.clientHeight;
  }

  async function hold(current: Edit, action: "acquire" | "renew") {
    if (edit !== current || disposed || current.pending) return;
    try {
      const request = act(action, current.card, current.id);
      current.pending = request;
      sync();
      const { leaseMs = 120000 } = await request;
      if (edit !== current || disposed || current.phase === "recover") return;
      current.pending = undefined;
      current.phase = "held";
      sync();
      if (action === "acquire") {
        if (document.activeElement === input)
          input.setSelectionRange(input.value.length, input.value.length);
      }
      current.timer = window.setTimeout(
        () => void hold(current, "renew"),
        Math.min(30000, Math.max(100, leaseMs / 4)),
      );
    } catch {
      if (edit !== current || disposed) return;
      if (current.phase === "acquiring") {
        report("이 메시지는 편집할 수 없습니다. 대기열을 확인하세요.");
        closeEditor();
      } else if (current.phase === "held") {
        recover(current, "편집 연결이 끊어졌습니다.");
      }
    }
  }

  function begin(card: QueueCard) {
    if (!writable || edit || disposed || removing || delivery || !cards.includes(card)) return;
    report();
    const draft = queuedDraft(card.text);
    const current: Edit = { card, draft, id: newId(), phase: "acquiring" };
    edit = current;
    editor.dataset.queuedMessageId = card.id;
    heading.replaceChildren(glyph(paths["pencil"]), el("span", "", "메시지 편집 중"));
    const refs = card.imageRefs ?? [];
    if (refs.length === imageCount(card)) {
      const attachments = createAttachments(input, body, () => {
        if (disposed || current !== edit) return;
        sync();
        sizeEditor();
      });
      current.attachments = attachments;
      attachments.reset([
        ...refs.map((ref, index) => ({ kind: "existing" as const, index, ref })),
        ...(card.files ?? []).map((name, index) => ({ kind: "stored" as const, index, name })),
      ]);
      body.prepend(attachments.node);
      actions.prepend(attachments.button);
    } else {
      heading.append(el("span", "", "이미지 " + imageCount(card) + "개"));
    }
    if (draft.quote) input.before(replyChip(draft.quote));
    input.value = draft.value;
    warning.textContent = "";
    render();
    input.focus({ preventScroll: true });
    sizeEditor();
    void hold(edit, "acquire");
  }
  async function commit() {
    const current = edit;
    if (
      !current ||
      disposed ||
      current.pending ||
      save.disabled ||
      current.phase !== "held" ||
      !writable
    )
      return;
    const text = current.draft.serialize(input.value);
    const attachments = changedAttachments(current);
    if (text === current.card.text && !attachments) return closeEditor();
    if (document.activeElement === save) input.focus({ preventScroll: true });
    current.phase = "saving";
    clearTimeout(current.timer);
    sync();
    try {
      current.pending = act("update", current.card, current.id, text, attachments);
      await current.pending;
      if (disposed || edit !== current) return;
      cards = cards.map((c) =>
        c.id === current.card.id && c.fingerprint === current.card.fingerprint
          ? {
              ...c,
              text,
              ...(attachments ? { images: attachments.length, imageRefs: undefined } : {}),
              editable: false,
              removable: false,
              sendable: false,
            }
          : c,
      );
      if (cards[0]?.batchKey) cards[0] = { ...cards[0], batchReady: false };
      closeEditor();
    } catch {
      recover(current, "저장 결과를 원본 채팅에서 확인하세요.");
    }
  }
  input.oninput = () => {
    sync();
    sizeEditor();
  };
  input.onkeydown = (e) => {
    if (!e.isTrusted || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape" && edit?.phase !== "saving") {
      e.preventDefault();
      e.stopPropagation();
      closeEditor();
    } else if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) void commit();
    }
  };
  save.onclick = (e) => {
    if (e.isTrusted) void commit();
  };
  cancel.onclick = () => {
    if (!cancel.disabled) closeEditor();
  };
  copy.onmousedown = (e) => e.preventDefault();
  copy.onclick = (e) => {
    if (!e.isTrusted || edit?.phase !== "recover") return;
    if (copyText(edit.draft.serialize(input.value))) {
      warning.textContent = "편집한 내용을 복사했습니다.";
    } else {
      input.focus();
      input.select();
      warning.textContent = "선택된 내용을 직접 복사하세요.";
    }
  };

  async function send(
    action: "send" | "sendAll" | "resume",
    card: QueueCard,
    control: HTMLButtonElement,
  ) {
    if (
      disposed ||
      delivery ||
      removing ||
      edit ||
      !writable ||
      control.disabled ||
      !cards.includes(card)
    )
      return;
    if (
      action === "resume"
        ? !pause || working || cards[0] !== card || !card.pauseKey
        : action === "sendAll"
          ? working || cards[0] !== card || !card.batchKey || !card.batchReady
          : !card.sendable
    )
      return;
    const refocus = control === document.activeElement;
    delivery = "sending";
    report();
    control.setAttribute("aria-busy", "true");
    sync();
    try {
      await act(action, card, newId());
      if (!disposed && refocus && document.activeElement === document.body) focus();
    } catch {
      if (!disposed) report("전송 결과를 원본 채팅에서 확인하세요.");
    } finally {
      // Never retry on a lost answer. Only a fresh host queue can restore actions.
      delivery = "checking";
      control.removeAttribute("aria-busy");
    }
  }

  async function remove(card: QueueCard, row: HTMLElement) {
    if (disposed || removing || delivery || !writable || !cards.includes(card)) return;
    removing = card.id;
    const refocus = row.contains(document.activeElement);
    report();
    row.setAttribute("aria-busy", "true");
    sync();
    try {
      await act("delete", card, newId());
      if (disposed) return;
      cards = cards.filter((c) => c.id !== card.id || c.fingerprint !== card.fingerprint);
      if (cards[0]?.batchKey) cards[0] = { ...cards[0], batchReady: false };
      render();
      if (refocus && !edit && document.activeElement === document.body) focus();
    } catch {
      if (!disposed) report("삭제 결과를 원본 채팅에서 확인하세요.");
    } finally {
      removing = undefined;
      row.removeAttribute("aria-busy");
      if (!disposed) sync();
    }
  }

  function cancelDrag() {
    const previous = drag;
    drag = undefined;
    if (!previous) return;
    previous.target?.removeAttribute("data-drop");
    previous.handle.removeAttribute("data-dragging");
    if (previous.handle.hasPointerCapture(previous.pointer))
      previous.handle.releasePointerCapture(previous.pointer);
  }

  function canMove(card: QueueCard) {
    return (
      !disposed &&
      writable &&
      !edit &&
      !delivery &&
      !removing &&
      !list.hidden &&
      card.removable &&
      cards.includes(card)
    );
  }

  async function move(card: QueueCard, anchor: QueueCard) {
    if (card === anchor || !canMove(card) || !canMove(anchor)) return;
    delivery = "moving";
    report();
    sync();
    try {
      await act("move", card, newId(), undefined, undefined, {
        anchorId: anchor.id,
        anchorFingerprint: anchor.fingerprint,
        direction: cards.indexOf(card) < cards.indexOf(anchor) ? "after" : "before",
      });
    } catch {
      if (!disposed) report("메시지 순서를 변경하지 못했어요. 대기열을 확인하세요.");
    } finally {
      delivery = "checking";
    }
  }

  function gripFor(card: QueueCard, row: HTMLElement) {
    if (!card.removable || !cards.some((other) => other !== card && other.removable))
      return glyph(paths["list"]);
    const handle = button("메시지 순서 변경", "queue-grip");
    handle.title = "드래그하거나 위아래 방향키로 순서를 바꾸세요.";
    handle.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
    handle.replaceChildren(glyph(paths["list"]), glyph(paths["grip"]));
    handle.onkeydown = (e) => {
      if (!e.isTrusted || e.isComposing) return;
      if (e.key === "Escape" && drag?.handle === handle) {
        e.preventDefault();
        e.stopPropagation();
        cancelDrag();
        return;
      }
      if (
        (e.key !== "ArrowUp" && e.key !== "ArrowDown") ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.altKey
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      if (drag || e.repeat || !canMove(card)) return;
      const to = cards.indexOf(card) + (e.key === "ArrowUp" ? -1 : 1);
      if (cards[to] && list.children[to]?.getClientRects().length) void move(card, cards[to]);
    };
    handle.onpointerdown = (e) => {
      if (!e.isTrusted || e.button !== 0 || !e.isPrimary || drag || !canMove(card)) return;
      handle.setPointerCapture(e.pointerId);
      drag = { handle, pointer: e.pointerId, x: e.clientX, y: e.clientY };
    };
    handle.onpointermove = (e) => {
      if (!e.isTrusted || drag?.handle !== handle || drag.pointer !== e.pointerId) return;
      if (
        !handle.hasAttribute("data-dragging") &&
        Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4
      )
        return;
      handle.setAttribute("data-dragging", "");
      drag.target?.removeAttribute("data-drop");
      drag.target = undefined;
      const bounds = list.getBoundingClientRect();
      if (
        e.clientY < bounds.top ||
        e.clientY > bounds.bottom ||
        e.clientX < bounds.left ||
        e.clientX > bounds.right
      )
        return;
      if (e.clientY < bounds.top + 12) list.scrollTop -= 12;
      else if (e.clientY > bounds.bottom - 12) list.scrollTop += 12;
      const hit = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>(".queue-row");
      if (!hit || hit === row || hit.parentElement !== list) return;
      const anchor = cards.find((c) => c.id === hit.dataset.queuedMessageId);
      if (!anchor || !canMove(anchor)) return;
      hit.dataset.drop = cards.indexOf(card) < cards.indexOf(anchor) ? "after" : "before";
      drag.target = hit;
    };
    handle.onpointerup = (e) => {
      if (!e.isTrusted || drag?.handle !== handle || drag.pointer !== e.pointerId) return;
      const hit = drag.target;
      cancelDrag();
      if (!hit || !hit.contains(document.elementFromPoint(e.clientX, e.clientY))) return;
      const anchor = cards.find((c) => c.id === hit.dataset.queuedMessageId);
      if (anchor) void move(card, anchor);
    };
    handle.onlostpointercapture = handle.onpointercancel = (e) => {
      if (drag?.handle === handle && drag.pointer === e.pointerId) cancelDrag();
    };
    return handle;
  }

  function createRow(card: QueueCard) {
    const row = el("li", "queue-row");
    row.dataset.queuedMessageId = card.id;
    row.tabIndex = -1;
    row.setAttribute("aria-busy", String(removing === card.id));
    const body = el("div", "queue-body");
    const count = imageCount(card);
    const imageNames = card.imageRefs?.map(imageLabel);
    const countLabel = "이미지 " + count + "개";
    const quote = parseReply(card.text);
    const line = [
      (quote?.rest ?? card.text).trim() ||
        (!count ? "" : (count === 1 && imageNames?.[0]) || countLabel),
      ...(card.files ?? []),
    ]
      .filter(Boolean)
      .join(" · ");
    const text = el("div", "queue-text", line);
    text.title = line;
    body.append(text);
    if (quote) {
      const chip = replyChip(quote);
      if (chip.lastElementChild) chip.lastElementChild.textContent = quote.excerpt;
      body.append(chip);
    }
    if (card.status) body.append(el("div", "clip", card.status));
    const tools = el("div", "queue-tools");
    if (card.editable) {
      const pencil = button("메시지 편집", "queue-edit");
      pencil.replaceChildren(glyph(paths["pencil"]));
      pencil.onclick = (e) => {
        if (e.isTrusted) begin(card);
      };
      tools.append(pencil);
    }
    if (card.removable) {
      const trash = button("삭제", "queue-delete");
      trash.replaceChildren(glyph(paths["trash"]));
      trash.onclick = (e) => {
        if (e.isTrusted) void remove(card, row);
      };
      tools.append(trash);
    }
    body.style.setProperty("--tool-space", tools.childElementCount * 25 + "px");
    body.append(tools);
    row.append(gripFor(card, row), body);
    if (count) {
      const images = el("span", "queue-images", String(count));
      images.prepend(glyph(paths["image"]));
      images.setAttribute("role", "img");
      images.tabIndex = 0;
      images.setAttribute("aria-label", countLabel);
      images.title = imageNames?.join(", ") || countLabel;
      row.append(images);
    }
    const toggle = button("전체 메시지 보기", "queue-expand", "swap");
    const expand = (show: boolean) => {
      row.classList.toggle("queue-expanded", show);
      toggle.title = show ? "접기" : "전체 메시지 보기";
      toggle.setAttribute("aria-label", toggle.title);
      toggle.setAttribute("aria-expanded", String(show));
      toggle.hidden =
        !show && !quote && !line.includes("\n") && text.scrollWidth <= text.clientWidth;
    };
    toggle.onclick = () => {
      if (expanded.has(card.id)) expanded.delete(card.id);
      else expanded.add(card.id);
      expand(expanded.has(card.id));
    };
    row.append(toggle);
    if (card.sendable) {
      const submit = button("", "queue-send");
      submit.dataset.queuedMessageSend = "";
      submit.onclick = (e) => {
        if (e.isTrusted && e.detail < 2) void send("send", card, submit);
      };
      row.append(submit);
    }
    expand(expanded.has(card.id));
    widths.observe(text);
    return row;
  }

  function render() {
    cancelDrag();
    const scroll = list.scrollTop;
    const focused =
      list.contains(document.activeElement) && document.activeElement?.matches(".queue-grip")
        ? document.activeElement.parentElement?.dataset.queuedMessageId
        : undefined;
    widths.disconnect();
    // Keep the editor mounted while the host reorders or replaces its siblings.
    for (const child of Array.from(list.children)) if (child !== editor) child.remove();
    const before = edit && cards.findIndex((c) => c.id === edit?.card.id);
    if (edit && !editor.isConnected) list.append(editor);
    cards.forEach((card, i) => {
      if (card.id === edit?.card.id) return;
      const row = createRow(card);
      if (before !== undefined && i < before) editor.before(row);
      else list.append(row);
    });
    for (const id of expanded) if (!cards.some((c) => c.id === id)) expanded.delete(id);
    sync();
    if (edit) sizeEditor();
    else {
      list.scrollTop = scroll;
      if (focused)
        list.querySelectorAll<HTMLButtonElement>(".queue-grip").forEach((b) => {
          if (b.parentElement?.dataset.queuedMessageId === focused)
            b.focus({ preventScroll: true });
        });
    }
  }

  function update(next: QueueCard[], enabled: boolean, reason?: string, isWorking = false) {
    if (disposed) return;
    const refreshed = enabled && delivery === "checking";
    if (refreshed) delivery = undefined;
    const stateChanged =
      refreshed || enabled !== writable || reason !== pause || working !== isWorking;
    writable = enabled;
    pause = reason;
    working = isWorking;
    const changed =
      next.length !== cards.length ||
      next.some((c, i) => {
        const old = cards[i];
        return (
          c.id !== old.id ||
          c.fingerprint !== old.fingerprint ||
          c.text !== old.text ||
          c.editable !== old.editable ||
          c.removable !== old.removable ||
          c.sendable !== old.sendable ||
          c.batchKey !== old.batchKey ||
          c.pauseKey !== old.pauseKey ||
          c.batchReady !== old.batchReady ||
          c.images !== old.images ||
          c.imageRefs?.length !== old.imageRefs?.length ||
          c.imageRefs?.some(
            (ref, j) => ref.key !== old.imageRefs?.[j]?.key || ref.alt !== old.imageRefs?.[j]?.alt,
          ) ||
          c.status !== old.status
        );
      });
    if (!changed) {
      if (stateChanged) sync();
      return;
    }
    const last = next.at(-1);
    const appended = last && cards.length && !cards.some((c) => c.id === last.id);
    cards = next;
    if (edit && edit.phase !== "saving") {
      const current = cards.find((c) => c.id === edit?.card.id);
      if (!current) recover(edit, "이 메시지는 이미 전송되었거나 삭제되었습니다.");
      else if (current.fingerprint !== edit.card.fingerprint || !current.editable)
        recover(edit, "편집하는 동안 이 메시지가 변경되었습니다.");
    }
    render();
    if (appended && !edit) list.scrollTop = list.scrollHeight;
  }
  function dispose() {
    disposed = true;
    cancelDrag();
    widths.disconnect();
    if (edit) {
      release(edit);
      disposeAttachments(edit);
    }
    edit = undefined;
  }
  return { node, update, dispose, editing: () => !!edit };
}

export const queueCss = `
.queue .queue-header{flex-wrap:wrap;row-gap:3px}
.queue .queue-resume,.queue .queue-clear{height:24px;padding:0 7px}
.queue .queue-resume{background:var(--fg);color:var(--bg)}
.queue .queue-clear{color:var(--muted)}
.queue{margin:0 0 8px;flex:none;background:color-mix(in srgb,var(--orca-muted,var(--hover)) 50%,transparent);border:1px solid var(--line);border-radius:10px;font:min(var(--chat-size),calc(var(--chat-ui-size,14px)*12/14))/calc(4 / 3) var(--chat-font);letter-spacing:0;-webkit-font-smoothing:antialiased;color:var(--muted);box-shadow:0 1px 2px #0000000d}
.queue svg{height:14px;width:14px;stroke-width:2}
.queue-header{display:flex;align-items:center;padding:4px 6px;gap:4px}
.queue .queue-fold{display:flex;justify-content:flex-start;height:24px;min-width:0;flex:1;padding:0 6px;gap:8px;font-weight:500;color:var(--fg);border-radius:8px}
.queue:has(.queue-helper:not([hidden])) .queue-header{padding-top:0}
.queue .queue-send,.queue .queue-send-all{flex:none;height:24px;padding:0 6px;gap:4px;border-radius:8px;font-weight:500}
.queue .queue-send svg,.queue .queue-send-all svg{width:12px;height:12px}
.queue .queue-send svg{margin-left:-1px}
.queue .queue-send-all:disabled{opacity:.5}
@container(max-width:220px){.queue .queue-send{font-size:0;gap:0}}
.queue-helper{padding:1px 12px 5px}
.queue-fold .clip{padding-top:2px}
.queue .queue-fold svg{height:12px;width:12px}
.queue [aria-expanded=true] svg{transform:rotate(180deg)}
.queue-list{position:relative;list-style:none;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;max-height:min(160px,38cqh);padding:0 6px 6px;margin:0}
.queue[data-editing] .queue-list{max-height:min(288px,52cqh)}
.queue li{padding:6px 10px}
.queue-row{display:flex;align-items:center;gap:4px;min-height:36px;outline:none}
.queue-grip{flex:none;cursor:grab;width:20px;height:28px;padding:0;margin:-2px -3px;touch-action:none}
.queue-grip:is([aria-disabled=true],:disabled){cursor:default;opacity:1}
.queue-grip svg:last-child{display:none;stroke-width:4}
.queue-row:is(:hover,:focus-within) .queue-grip[aria-disabled=false] svg:first-child,.queue-grip[data-dragging] svg:first-child{display:none}
.queue-row:is(:hover,:focus-within) .queue-grip[aria-disabled=false] svg:last-child,.queue-grip[data-dragging] svg:last-child{display:block}
.queue-grip[data-dragging]{cursor:grabbing;color:var(--fg)}
.queue-row[data-drop=before]{box-shadow:inset 0 2px var(--accent)}
.queue-row[data-drop=after]{box-shadow:inset 0 -2px var(--accent)}
.queue-body{min-width:0;flex:1;position:relative}
.queue .reply-chip{margin-bottom:0;font:inherit}
.queue .reply-chip svg{width:12px;height:12px}
.queue-expanded .reply-chip{align-items:flex-start;padding-right:var(--tool-space)}
.queue-expanded .reply-chip span:last-child{white-space:pre-wrap;overflow-wrap:anywhere}
.queue-text{font-size:var(--chat-size);line-height:var(--chat-line);color:var(--fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.queue-tools{position:absolute;right:0;top:50%;transform:translateY(-50%);display:flex;gap:1px;opacity:0;pointer-events:none}
.queue-tools button,.queue-expand{width:24px;height:24px;padding:0;flex:none}
.queue .queue-expand svg{width:16px;height:16px}
.queue-row:is(:hover,:focus-within,[aria-busy=true]) .queue-tools{opacity:1;pointer-events:auto}
.queue-row:not(.queue-expanded):is(:hover,:focus-within,[aria-busy=true]) .queue-body:has(button) :is(.queue-text,.reply-chip){mask-image:linear-gradient(to left,transparent var(--tool-space),#000 calc(var(--tool-space) + 16px))}
.queue-expanded{align-items:flex-start}
.queue-expanded .queue-text{padding-right:var(--tool-space);overflow-y:auto;max-height:240px;white-space:pre-wrap;overflow-wrap:anywhere;margin-top:4px}
.queue-expanded .queue-tools{top:0;transform:none}
.queue-images,.queue-heading,.queue-actions,.queue-notice{display:flex;align-items:center;gap:4px}
.queue-images{gap:2px}
.queue-heading{min-height:28px;flex-wrap:wrap}
.queue-compose{border:1px solid var(--line);border-radius:10px;padding:6px;background:var(--orca-card,var(--bg));box-shadow:0 1px 2px #0000000d}
.queue-compose textarea{font:var(--chat-size)/var(--chat-line) var(--chat-font);padding:4px 8px;min-height:28px;max-height:min(calc(8lh + 8px),23cqh);overflow-y:auto}
.queue-actions{justify-content:flex-end;margin-top:4px;gap:6px}
.queue-actions .attachment-trigger{margin-right:auto}
.queue-actions button:not(.attachment-trigger){height:32px;padding:0 10px;font-weight:500}
.queue-actions .queue-save,.queue-actions .queue-copy{background:var(--accent);color:var(--bg)}
.queue-actions .queue-save:enabled:hover,.queue-actions .queue-copy:enabled:hover{background:color-mix(in srgb,var(--accent) 85%,var(--bg));color:var(--bg)}
.queue-notice,.queue-warning{font-size:12px;line-height:16px;padding:4px 8px;color:var(--danger)}
.queue-notice{justify-content:space-between}
.queue .queue-more{display:none;justify-content:flex-start;margin:0 4px;padding:4px 6px;width:calc(100% - 8px);font-weight:500}
@container(max-height:659px){
 .queue:not(.queue-all):not([data-editing]) .queue-row:not(:first-child){display:none}
 .queue .queue-more:not([hidden]){display:flex}
}
@container(max-height:340px){
 .queue .queue-helper{display:none}
 .queue[data-editing] .queue-list{max-height:42cqh}
 .queue .queue-list{max-height:25cqh}
 .queue li{padding:3px 6px}
 .queue-heading{min-height:20px}
 .queue-actions button{height:24px}
}
`;
