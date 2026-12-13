import { assert, test } from "orca/testing";
import { toolSummary, turnDuration } from "./transcript";
import { webLink } from "./markdown";

test("tool groups show counts, active call and failures separately", () => {
  const data = toolSummary([
    { kind: "tool", name: "exec_command", state: "failed" },
    { kind: "tool", name: "shell", state: "completed" },
    { kind: "tool", name: "mcp__apps__lookup", state: "running" },
  ]);
  assert.equal(data.sentence, "명령 2개 실행 중 및 연동 1개 사용 중");
  assert.equal(data.failed, 1);
  assert.equal(data.latest, "mcp__apps__lookup");
  assert.equal(data.succeeded, false);
});
test("an interrupted call is distinct from success", () => {
  const stopped = toolSummary([{ kind: "tool", name: "github/search", state: "interrupted" }]);
  assert.equal(stopped.interrupted, 1);
  assert.equal(stopped.succeeded, false);
  assert.equal(stopped.latest, "");
  assert.equal(toolSummary([{ kind: "tool", name: "shell", state: "completed" }]).succeeded, true);
});
test("links only accept absolute HTTP(S) destinations without user information", () => {
  assert.equal(webLink("https://example.org/docs?key=one"), "https://example.org/docs?key=one");
  assert.equal(webLink("http://localhost:3000"), "http://localhost:3000/");
  for (const url of [
    "javascript:alert(1)",
    "file:///tmp/private",
    "data:text/html,example",
    "//example.org",
    "https://a:b@example.org",
    "https://bad\\site",
    "http://",
    "http://ex\nample.org",
  ])
    assert.equal(webLink(url), null);
});

test("a settled shell call shows its command while live summaries keep the last input", () => {
  const command = {
    kind: "tool",
    name: "exec_command",
    state: "completed",
    detail: "echo waiting",
    output: "waiting",
  };
  const settled = toolSummary([command], false);
  assert.equal(settled.sentence, "echo waiting");
  assert.equal(settled.succeeded, true);
  assert.equal(settled.latest, "");
  const live = toolSummary([command], true);
  assert.equal(live.sentence, "명령 1개 실행 중");
  assert.equal(live.latest, "echo waiting");
  assert.equal(live.succeeded, false);
});

test("a mixed run keeps integration arguments separate from the result", () => {
  const detail = '{"pr_number":336}';
  const run = toolSummary(
    [
      { kind: "tool", name: "shell", state: "completed" },
      {
        kind: "tool",
        name: "codex_apps/github.fetch_pr_comments",
        state: "running",
        detail,
        output: "<img src=x onerror=alert(1)>",
      },
    ],
    true,
  );
  assert.equal(run.icon, "tool");
  assert.equal(run.latest, "codex_apps/github.fetch_pr_comments " + detail);
  assert.equal(run.lines[1].output, "<img src=x onerror=alert(1)>");
  assert.equal(run.sentence, "명령 1개 실행 중 및 연동 1개 사용 중");
});

test("stale running calls do not claim success after the turn", () => {
  const run = toolSummary([{ kind: "tool", name: "shell", state: "running" }], false);
  assert.equal(run.succeeded, false);
  assert.equal(run.latest, "");
});

test("turn clock formats elapsed time on the native second, minute and hour boundaries", () => {
  assert.equal(turnDuration(-1), "0s");
  assert.equal(turnDuration(25.99), "25s");
  assert.equal(turnDuration(60), "1m 0s");
  assert.equal(turnDuration(3665), "1h 1m 5s");
});
