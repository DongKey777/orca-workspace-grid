import { assert, test } from "orca/testing";
import { compareWorkers, workerLabel, workerTime, type WorkerItem } from "./worker-dock";

const agent = (state: WorkerItem["state"], key = state): WorkerItem => ({
  key,
  label: key,
  kind: "agent",
  state,
});

test("the dock counts live workers without counting their completed siblings", () => {
  assert.equal(workerLabel([]), "");
  assert.equal(workerLabel([agent("working"), agent("completed")]), "1개 실행 중");
  assert.equal(workerLabel([agent("working"), agent("monitoring")]), "2개 실행 중");
  assert.equal(
    workerLabel([
      agent("waiting"),
      agent("blocked"),
      { ...agent("working"), membership: "settled" },
    ]),
    "서브에이전트 3개",
  );
});

test("failures and mixed command counts follow the native dock labels", () => {
  assert.equal(workerLabel([agent("failed"), agent("stopped")]), "2개 실패");
  assert.equal(
    workerLabel([agent("failed"), agent("working")]),
    "확인 필요 1개 · 서브에이전트 2개",
  );
  const task = { ...agent("working"), kind: "task" } as const;
  assert.equal(workerLabel([task]), "백그라운드 명령 1개");
  assert.equal(workerLabel([agent("working"), task]), "서브에이전트 1개 · 명령 1개");
});

test("ten workers can report three active with seven settled", () => {
  const workers: WorkerItem[] = Array.from({ length: 10 }, (_, i) => ({
    key: String(i),
    label: "검토 " + i,
    kind: "agent",
    membership: i < 3 ? "live" : "settled",
    state: i < 3 ? "working" : "completed",
  }));
  assert.equal(workerLabel(workers), "3개 실행 중");
  workers[8].state = "failed";
  workers[9].state = "stopped";
  assert.equal(workerLabel(workers), "확인 필요 2개 · 서브에이전트 10개");
});

test("the dock groups agents before commands and prioritizes workers needing attention", () => {
  const workers: WorkerItem[] = [
    { ...agent("failed"), kind: "task", key: "command" },
    { ...agent("working"), key: "old", changedAt: 2 },
    agent("completed"),
    { ...agent("working"), key: "new", changedAt: 3 },
    agent("blocked"),
    agent("failed"),
    { ...agent("working"), key: "another", changedAt: 2 },
  ];
  assert.deepEqual(
    workers.sort(compareWorkers).map((w) => w.key),
    ["failed", "new", "another", "old", "blocked", "completed", "command"],
  );
});

test("elapsed labels use short Korean units and tolerate clock skew", () => {
  const minute = 60000;
  assert.equal(workerTime(9, 0), "지금");
  assert.equal(workerTime(0, minute - 1), "지금");
  assert.equal(workerTime(0, minute), "1분");
  assert.equal(workerTime(0, 60 * minute), "1시간");
  assert.equal(workerTime(0, 24 * 60 * minute), "1일");
});

test("simultaneous starts follow the host order rather than the hashed key", () => {
  const workers = [
    { ...agent("working"), key: "alpha", changedAt: 2, order: 1 },
    { ...agent("working"), key: "beta", changedAt: 2, order: 0 },
  ];
  assert.deepEqual(
    workers.sort(compareWorkers).map((w) => w.key),
    ["beta", "alpha"],
  );
});
