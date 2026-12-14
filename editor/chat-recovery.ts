import { backupFor } from "./backup";
import { hasDraft, type Draft } from "./drafts";

type RecordState = {
  box: ReturnType<typeof backupFor>;
  version: number;
  ready: Promise<void>;
  writing?: Promise<void>;
};
const states = new WeakMap<Draft, RecordState>();
type Stored = Pick<Draft, "text" | "reply" | "position" | "uncertain" | "reviewAttachments"> & {
  pasted?: string[];
  reattach?: boolean;
};

export function parseChatDraft(raw: string): Draft {
  const next: Stored = JSON.parse(raw);
  if (typeof next?.text !== "string") throw Error("invalid draft");
  const draft: Draft = { text: next.text };
  if (
    Array.isArray(next.position) &&
    next.position.length === 2 &&
    next.position.every((value) => Number.isSafeInteger(value) && value >= 0)
  )
    draft.position = next.position;
  if (
    next.reply &&
    (next.reply.author === "assistant" || next.reply.author === "user") &&
    typeof next.reply.text === "string"
  )
    draft.reply = { author: next.reply.author, text: next.reply.text };
  if (next.uncertain) draft.uncertain = true;
  if (Array.isArray(next.pasted) && next.pasted.length) {
    if (!next.pasted.every((text) => typeof text === "string")) throw Error("invalid paste");
    draft.text = [draft.text, ...next.pasted].filter(Boolean).join("\n\n");
    draft.reviewAttachments = true;
  }
  if (next.reattach || next.reviewAttachments) draft.reviewAttachments = true;
  return draft;
}

export function restoreChat(draft: Draft, identity: string) {
  const prior = states.get(draft);
  if (prior) return prior.ready;
  const box = backupFor("chat", identity);
  const state: RecordState = { box, version: 0, ready: Promise.resolve() };
  states.set(draft, state);
  state.ready = box
    .read()
    .then((raw) => {
      if (!raw || state.version || hasDraft(draft)) return;
      Object.assign(draft, parseChatDraft(raw));
    })
    .catch(() => {
      if (!state.version) draft.note = "저장된 초안을 읽지 못했어요.";
    });
  return state.ready;
}

export function backUpChat(draft: Draft, warning: (text: string) => void) {
  const state = states.get(draft);
  if (!state) return;
  const version = ++state.version;
  const notify = (message: string) => {
    if (version === state.version) warning(message);
  };
  const data: Stored = {
    text: draft.text,
    position: draft.position,
    reply: draft.reply,
    uncertain: draft.uncertain,
    reviewAttachments: draft.reviewAttachments,
  };
  const value = hasDraft(draft) ? JSON.stringify(data) : undefined;
  state.writing = state.box
    .write(value)
    .then(() => {
      notify(
        value && !state.box.persistent
          ? "암호화 저장소를 사용할 수 없어 초안은 현재 실행 중에만 유지돼요."
          : "",
      );
    })
    .catch((error) => {
      notify(
        error?.code === "conflict"
          ? "다른 창에서 초안이 바뀌어 이 창의 내용을 저장하지 못했어요."
          : "초안을 백업하지 못했어요. 닫기 전에 내용을 복사하세요.",
      );
    });
}
export async function flushChat(draft: Draft) {
  const state = states.get(draft);
  if (!state) return;
  await state.box.flush().catch(() => {});
  await state.writing;
}
