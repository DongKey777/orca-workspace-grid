import { assert, test } from "orca/testing";
import { validSplits } from "./layout";

test("derive one to six pane boundaries in row order", () => {
  assert.deepEqual(validSplits(1, undefined), []);
  assert.deepEqual(validSplits(2, []), [50]);
  assert.deepEqual(validSplits(3, []), [100 / 3, 200 / 3]);
  assert.deepEqual(validSplits(4, []), [50, 50, 50]);
  assert.deepEqual(validSplits(5, []), [100 / 3, 200 / 3, 50, 50]);
  assert.deepEqual(validSplits(6, []), [100 / 3, 200 / 3, 100 / 3, 200 / 3, 50]);
});

test("independent rows and shared height survive a saved settings round trip", () => {
  const stored = [25, 70, 15, 40, 64];
  const current = validSplits(6, stored);
  assert.deepEqual(current, [25, 70, 15, 40, 64]);
  current[0] = 54;
  assert.equal(stored[0], 25);
  assert.deepEqual(validSplits(5, [20, 50, 29, 80]), [20, 50, 29, 80]);
});

test("discard invalid, overlapping or stale percentages", () => {
  for (const value of [
    null,
    undefined,
    "50",
    {},
    [40],
    [25, 26],
    [65, 45],
    [NaN, 55],
    [25, Infinity],
    [0, 60],
    [30, 95],
    ["20", 70],
    [40, ,],
  ]) {
    assert.deepEqual(validSplits(3, value), [100 / 3, 200 / 3]);
  }
  assert.deepEqual(validSplits(6, [25, 60, 49, 51, 50]), [100 / 3, 200 / 3, 100 / 3, 200 / 3, 50]);
});
