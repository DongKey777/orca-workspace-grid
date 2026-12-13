import { assert, test } from "orca/testing";
import { slashMatch, slashSuggestions } from "./slash";

test("host commands match a whole first word, never a filename or random provider skill", () => {
  for (const input of [
    "/clear.md",
    "/Users/example/file",
    "/clear/example",
    "/new-skill",
    "ask /compact",
    "/goal.toml",
    "/myCustomSkill",
  ]) {
    assert.equal(slashMatch(input), undefined);
  }
  assert.equal(slashMatch("  /CLEAR \n")?.name, "clear");
  assert.equal(slashMatch("/compact 요약\n프로젝트명 유지")?.argument, "요약\n프로젝트명 유지");
  assert.equal(slashMatch("/resume 샘플")?.original, true);
  assert.equal(slashMatch("/goal pause")?.argument, "pause");
});

test("autocomplete only matches an unfinished command, not a command argument", () => {
  assert.deepEqual(
    slashSuggestions("/CL").map((row) => row.name),
    ["clear"],
  );
  assert.ok(slashSuggestions("/").some((row) => row.name === "compact"));
  for (const input of ["", "ab /", "/goal ", "/idea.ts", "//", "/new\nvalue"])
    assert.equal(slashSuggestions(input).length, 0);
});
