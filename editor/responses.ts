import type { Entry } from "./transcript";

type Turn = number | string;
export type Controls = "none" | "hover" | "latest";

export function responseLayout(entries: Entry[], state: string, activeTurn?: string) {
  // Journal turns can interleave. Only legacy rows lack explicit scope and use prompt order.
  let prompt = -1,
    frontier: Turn = -1;
  const turns = entries.map((row, index) => {
    if (row.kind === "message" && row.role === "user") frontier = prompt = index;
    const owner = row.turn === undefined ? prompt : (row.turn ?? undefined);
    if (owner !== undefined) frontier = owner;
    return owner;
  });
  const current = activeTurn ?? (state === "working" ? frontier : undefined);
  const holders = new Map<Turn, number>();
  const eligible = new Set<number>();
  for (let i = 0; i < entries.length; i++) {
    const row = entries[i];
    if (row.kind !== "message" || row.role !== "assistant") continue;
    const turn = turns[i];
    if (turn === undefined) {
      if (row.text?.trim()) eligible.add(i);
      continue;
    }
    const old = holders.get(turn);
    if (
      row.text?.trim() ||
      (row.images?.length && (old === undefined || !entries[old].text?.trim()))
    )
      holders.set(turn, i);
  }
  for (const i of holders.values()) eligible.add(i);
  let latest = -1;
  for (const i of eligible) latest = Math.max(latest, i);
  const controls = entries.map((row, i): Controls => {
    if (row.kind === "message" && row.role === "user") return "hover";
    if (!eligible.has(i) || (current !== undefined && turns[i] === current)) return "none";
    return i === latest ? "latest" : "hover";
  });
  const folds = new Map<string, Set<number>>();
  const keepOpen = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const turn = entry.turn;
    if (!turn || turn === current) continue;
    if (entry.settled) folds.set(turn, new Set());
    const fold = folds.get(turn);
    if (!fold) continue;
    if (entry.images?.length || entry.pending) {
      keepOpen.add(turn);
      continue;
    }
    const next = entries[i + 1];
    const beforeWork =
      entry.role === "assistant" &&
      controls[i] === "none" &&
      next?.turn === turn &&
      (next.kind === "tool" || next.role === "reasoning");
    if (beforeWork || entry.kind === "tool" || entry.role === "reasoning") fold.add(i);
  }
  for (const turn of keepOpen) folds.get(turn)?.clear();
  return { turns, controls, folds };
}

const time = { hour: "numeric", minute: "2-digit" } as const;
const dated = { ...time, month: "short", day: "numeric" } as const;
const clock = new Intl.DateTimeFormat("ko-KR", time);
const date = new Intl.DateTimeFormat("ko-KR", dated);
const year = new Intl.DateTimeFormat("ko-KR", { ...dated, year: "numeric" });
const full = new Intl.DateTimeFormat("ko-KR", { dateStyle: "full", timeStyle: "long" });

export function messageTime(at: number, now: Date) {
  const value = new Date(at);
  if (!Number.isFinite(value.getTime())) return;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const display =
    value.toDateString() === now.toDateString()
      ? clock.format(value)
      : value.toDateString() === yesterday.toDateString()
        ? "어제 " + clock.format(value)
        : (value.getFullYear() === now.getFullYear() ? date : year).format(value);
  return { display, full: full.format(value), iso: value.toISOString() };
}
