import { assert, test } from "orca/testing";
import { isGridShortcut } from "./grid-shortcut";
test("only the Mac Grid shortcut is handled; source control and composition keys are left alone", () => {
  const event = {
    metaKey: true,
    ctrlKey: false,
    altKey: true,
    shiftKey: false,
    code: "KeyG",
    isComposing: false,
    keyCode: 71,
  };
  assert.equal(isGridShortcut(event), true);
  for (const change of [
    { metaKey: false },
    { altKey: false },
    { ctrlKey: true },
    { shiftKey: true },
    { code: "KeyF" },
    { keyCode: 229 },
    { isComposing: true },
  ]) {
    assert.equal(isGridShortcut({ ...event, ...change }), false);
  }
});
