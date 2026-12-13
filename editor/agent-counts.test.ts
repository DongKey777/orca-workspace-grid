import { assert, test } from "orca/testing";
import { agentClusters } from "./transcript-details";
import {
  agentDuration,
  agentSummary,
  knownState,
  workerBreakdown,
  type AgentState,
} from "./agent-counts";

test("the native headline stays compact while all ten results remain available", () => {
  const states: AgentState[] = [
    "working",
    "working",
    "working",
    "completed",
    "completed",
    "completed",
    "completed",
    "failed",
    "stopped",
    "stopped",
  ];
  const summary = agentSummary(states);
  assert.equal(summary.headline, "하위 에이전트 10개 시작");
  assert.equal(summary.status, "3개 작업 중 +1개 실패");
  assert.equal(summary.breakdown, "전체 10개 · 3개 작업 중 · 4개 완료 · 1개 실패 · 2개 중지됨");
  assert.equal(
    agentSummary(states.map((s) => (s === "working" ? "completed" : s))).status,
    "1개 실패",
  );
  assert.equal(agentSummary(["completed", "stopped", "idle"]).status, "1개 중지됨");
  assert.equal(agentSummary(["working", "unverifiable"]).status, "1개 작업 중 +1개 상태 확인 불가");
  assert.equal(agentSummary(["completed", "completed"]).status, "완료됨");
  assert.equal(knownState("missing"), "unverifiable");
});
test("revised children count once and unrelated launches keep separate totals", () => {
  const a = { key: "a", label: "check", groupKey: "shared", state: "working" };
  const b = { ...a, key: "b" };
  const groups = agentClusters([
    { kind: "subagent", roster: [a, b] },
    { kind: "subagent", agentKey: "a", agentState: "working" },
    { kind: "subagent", roster: [{ ...a, state: "completed" }] },
    { kind: "subagent", roster: [{ ...a, key: "c", groupKey: "later" }] },
  ]);
  assert.equal(groups.size, 2);
  assert.deepEqual(
    groups.get(0)?.[0].map((g) => g.info?.state),
    ["completed", "working"],
  );
  assert.equal(groups.get(3)?.[0].length, 1);
});
test("snapshots and statuses keep failures and stops distinct in the dock", () => {
  const worker = { key: "id", label: "check", kind: "agent" } as const;
  assert.equal(workerBreakdown([]), "");
  assert.equal(
    workerBreakdown([
      { ...worker, state: "monitoring" },
      { ...worker, state: "completed", membership: "settled" },
      { ...worker, state: "failed", membership: "settled" },
      { ...worker, state: "stopped", membership: "settled" },
      { ...worker, state: "waiting" },
      { ...worker, state: "working", membership: "settled" },
    ]),
    "전체 6개 · 1개 작업 중 · 1개 완료 · 1개 실패 · 1개 중지됨 · 1개 대기 · 1개 상태 확인 불가",
  );
  assert.equal(agentDuration(134250), "2분 14초");
  assert.equal(agentDuration(-1000), "0초");
});
