import type { Attachment } from "./attachments";
import type { ReplySnapshot } from "./reply";

export type Draft = {
  readonly scope?: string;
  text: string;
  files: Attachment[];
  reply?: ReplySnapshot;
  position?: [number, number];
  scroll?: { top: number; following: boolean };
  note?: string;
  uncertain?: boolean;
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
    const draft: Draft = conversations.get(key) ?? { scope, text: "", files: [] };
    conversations.set(key, draft);
    latest.set(id, draft);
    return draft;
  };
}

export function hasDraft(draft: Draft) {
  return !!(draft.text || draft.reply || draft.files.length);
}

export function sendRoute(draft: Draft, key?: string) {
  if (!key) return draft.scope || draft.files.length || draft.reply ? "blocked" : "cli";
  // The CLI interprets a bare /compact as a command. The native message
  // transport would send it to the model as literal text.
  if (!draft.files.length && !draft.reply && draft.text.trimEnd().toLowerCase() === "/compact")
    return "cli";
  return "native";
}
