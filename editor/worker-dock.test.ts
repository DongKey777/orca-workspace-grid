import { assert, test } from "orca/testing";
import { workerLabel, type WorkerItem } from "./worker-dock";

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
