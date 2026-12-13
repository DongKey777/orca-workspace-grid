import type { WorkerItem } from "./worker-dock";

export const agentStates = {
  working: "작업 중",
  idle: "유휴",
  completed: "완료됨",
  failed: "실패",
  stopped: "중지됨",
  unverifiable: "상태 확인 불가",
} as const;
export type AgentState = keyof typeof agentStates;

export function knownState(value?: string): AgentState {
  return value && Object.hasOwn(agentStates, value) ? (value as AgentState) : "unverifiable";
}

const breakdownLabels = {
  working: "작업 중",
  completed: "완료",
  failed: "실패",
  stopped: "중지됨",
  idle: "유휴",
  waiting: "대기",
  unverifiable: "상태 확인 불가",
};
type DisplayState = keyof typeof breakdownLabels;

function tally(states: readonly DisplayState[]) {
  const counts = new Map<DisplayState, number>();
  for (const state of states) counts.set(state, (counts.get(state) ?? 0) + 1);
  const parts = Object.entries(breakdownLabels).flatMap(([key, label]) => {
    const total = counts.get(key as DisplayState);
    return total ? [total + "개 " + label] : [];
  });
  return { counts, parts, breakdown: ["전체 " + states.length + "개", ...parts].join(" · ") };
}

// The dock is a snapshot of current workers. It may contain only the three
// running children of a ten-member transcript group.
export function workerBreakdown(workers: readonly WorkerItem[]) {
  if (!workers.length) return "";
  const states = workers.map(({ state, membership }): DisplayState => {
    if (state === "failed" || state === "stopped" || state === "completed") return state;
    if (membership === "settled") return state === "idle" ? "idle" : "unverifiable";
    if (state === "blocked" || state === "waiting") return "waiting";
    return state === "monitoring" ? "working" : knownState(state);
  });
  return tally(states).breakdown;
}

export function agentSummary(states: readonly AgentState[]) {
  const { counts, breakdown, parts } = tally(states);
  const warning = (["failed", "stopped", "unverifiable"] as const).find((state) =>
    counts.has(state),
  );
  const working = counts.has("working");
  const verdict = working ? "working" : (warning ?? (counts.has("idle") ? "idle" : "completed"));
  const headline = "하위 에이전트 " + states.length + "개 " + (working ? "시작" : "실행");
  const count = (state: AgentState) => counts.get(state) + "개 " + agentStates[state];
  const status = verdict === "completed" ? agentStates.completed : count(verdict);
  const alert = working && warning ? " +" + count(warning) : "";
  return { headline, verdict, status: status + alert, breakdown, parts };
}

export function agentDuration(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const seconds = total % 60;
  return [hours && hours + "시간", minutes && minutes + "분", (seconds || !total) && seconds + "초"]
    .filter(Boolean)
    .join(" ");
}
