import { assert, test } from "orca/testing";
import { commandPreview } from "./command-preview";
import { toolSummary } from "./transcript";

test("live and settled command titles unwrap the script but keep the original detail", () => {
  const detail = "/bin/zsh -lc 'export ORCA_BACKGROUND_LAUNCH=1;\n  cd ~/Applications; pwd'";
  const command = { kind: "tool", name: "exec_command", detail };
  const expected = "export ORCA_BACKGROUND_LAUNCH=1; cd ~/Applications; pwd";
  const live = toolSummary(Array(6).fill(command), true);
  assert.equal(live.sentence, "명령 6개 실행 중");
  assert.equal(live.latest, expected);
  assert.equal(live.lines[5].detail, detail);
  assert.equal(command.detail, detail);
  assert.equal(toolSummary([command], false).sentence, expected);
});

test("quoted fragments and escaped characters are displayed without expansion", () => {
  assert.equal(commandPreview(`sh -c 'echo '"'"'ok'"'"''`), "echo 'ok'");
  assert.equal(commandPreview(String.raw`/usr/bin/bash -lc "echo \"\$HOME\""`), 'echo "$HOME"');
  assert.equal(
    commandPreview(String.raw`fish -c "printf '%s\\n' '\q'"`),
    String.raw`printf '%s\n' '\q'`,
  );
  assert.equal(commandPreview("zsh -c 'echo $(date)'"), "echo $(date)");
});

test("ambiguous wrappers and additional arguments remain visible", () => {
  for (const command of [
    "/bin/sh -c 'pwd' extra",
    "zsh -lc 'pwd'; echo next",
    "sh -c 'pwd",
    'bash -lc "unfinished',
    "python -c 'print(42)'",
    "echo /bin/zsh -lc 'pwd'",
    "sh -c pwd",
  ])
    assert.equal(commandPreview(command), command);
});

test("command titles fit the native 80-unit limit without splitting emoji", () => {
  assert.equal(commandPreview("a".repeat(80)), "a".repeat(80));
  assert.equal(commandPreview("a".repeat(81)), "a".repeat(79) + "…");
  assert.equal(commandPreview("가".repeat(78) + "🙂!"), "가".repeat(78) + "…");
});
