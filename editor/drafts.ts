import type { ReplySnapshot } from "./reply";

export type Draft = {
  readonly scope?: string;
  text: string;
  reply?: ReplySnapshot;
  position?: [number, number];
  scroll?: { top: number; following: boolean };
  note?: string;
  uncertain?: boolean;
  reviewAttachments?: boolean;
};

// Orca keeps the visible session ID across /clear. A temporary CLI history
// response has no scope, so it cannot establish a new conversation.
export function createDraftStore() {
  const latest = new Map<string, Draft>();
  const conversations = new Map<string, Draft>();
  return (id: string, scope?: string) => {
    if (!scope) {
      const prior = latest.get(id);
      if (prior) return prior;
    }
    const key = JSON.stringify([id, scope]);
    const draft: Draft = conversations.get(key) ?? { scope, text: "" };
    conversations.set(key, draft);
    latest.set(id, draft);
    return draft;
  };
}

export function hasDraft(draft: Draft) {
  return !!(draft.text || draft.reply || draft.reviewAttachments);
}

export function canSendDraft(draft: Draft, scope?: string) {
  return (
    draft.scope === scope && !!draft.text.trim() && !draft.uncertain && !draft.reviewAttachments
  );
}
