import { assert, test } from "orca/testing";
import type { Entry } from "./transcript";
import { responseLayout, messageTime } from "./responses";

const prompt: Entry = { kind: "message", role: "user", text: "요청" };
const answer = (turn?: string): Entry => ({
  kind: "message",
  role: "assistant",
  turn,
  text: "답변",
});
const tool: Entry = { kind: "tool", turn: "a", name: "shell" };
const image: Entry = { kind: "message", role: "assistant", turn: "a", images: [{ key: "img" }] };
test("the working turn never gets actions on prose, a tool run or its streaming answer", () => {
  const entries = [prompt, answer("a"), tool, tool, answer("a")];
  assert.deepEqual(responseLayout(entries, "working", "a").controls, [
    "hover",
    "none",
    "none",
    "none",
    "none",
  ]);
  assert.deepEqual(responseLayout(entries, "waiting", "a").controls, [
    "hover",
    "none",
    "none",
    "none",
    "none",
  ]);
  assert.deepEqual(responseLayout(entries, "done").controls, [
    "hover",
    "none",
    "none",
    "none",
    "latest",
  ]);
});
test("a new prompt keeps the previous response visible until new words arrive", () => {
  const rows = [prompt, answer("a"), prompt, { ...tool, turn: "b" }];
  assert.equal(responseLayout(rows, "working", "b").controls[1], "latest");
  const words = [...rows, answer("b")];
  assert.deepEqual(responseLayout(words, "working", "b").controls, [
    "hover",
    "hover",
    "hover",
    "none",
    "none",
  ]);
  assert.deepEqual(responseLayout(words, "done").controls, [
    "hover",
    "hover",
    "hover",
    "none",
    "latest",
  ]);
});
test("a steer cannot split the running response or hide completed interleaved turns", () => {
  const rows = [answer("a"), answer("b"), prompt, answer("a"), prompt];
  assert.deepEqual(responseLayout(rows, "working", "a").controls, [
    "none",
    "hover",
    "hover",
    "none",
    "hover",
  ]);
  assert.deepEqual(responseLayout(rows, "done").controls, [
    "none",
    "hover",
    "hover",
    "latest",
    "hover",
  ]);
});
test("the last worded response takes precedence over images and trailing tool rows", () => {
  assert.deepEqual(responseLayout([image, image, tool], "done").controls, [
    "none",
    "latest",
    "none",
  ]);
  assert.deepEqual(responseLayout([answer("a"), image, tool], "done").controls, [
    "latest",
    "none",
    "none",
  ]);
});
test("legacy history uses prompt order and retains distinct replies without a turn scope", () => {
  const rows = [prompt, answer(), { kind: "tool" }, answer(), prompt, answer()];
  assert.deepEqual(responseLayout(rows, "working").controls, [
    "hover",
    "none",
    "none",
    "hover",
    "hover",
    "none",
  ]);
  assert.deepEqual(
    responseLayout(
      [
        { ...answer(), turn: null },
        { ...answer(), turn: null },
      ],
      "done",
    ).controls,
    ["hover", "latest"],
  );
  assert.deepEqual(responseLayout([answer("a"), tool], "working").controls, ["none", "none"]);
});
test("hover metadata formats today's, yesterday's and older times in Korean", () => {
  const now = new Date(2026, 2, 1, 8);
  assert.match(messageTime(now.getTime(), now)!.display, /오전.*8:00/);
  assert.match(messageTime(new Date(2026, 1, 28, 23, 35).getTime(), now)!.display, /^어제 /);
  assert.match(messageTime(new Date(2025, 11, 30, 23, 35).getTime(), now)!.display, /2025/);
  assert.equal(messageTime(NaN, now), undefined);
});

test("settled turns fold progress and tool rows while keeping the final response and visible notices", () => {
  const start = { ...answer("a"), settled: { seconds: 22, outcome: "done" as const } };
  const rows = [prompt, start, tool, tool, answer("a"), { kind: "error", text: "중요", turn: "a" }];
  assert.deepEqual(Array.from(responseLayout(rows, "done").folds.get("a")!), [1, 2, 3]);
  assert.equal(responseLayout(rows, "working", "a").folds.size, 0);
  assert.equal(responseLayout([prompt, start, answer("a")], "done").folds.get("a")?.size, 0);
});
