import { assert, test } from "orca/testing";
import { acceptsSuggestionKey } from "./suggestion";

const plain = {
  key: "Tab",
  keyCode: 9,
  isComposing: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ctrlKey: false,
  repeat: false,
};
test("Tab and Right Arrow alone accept the prompt without taking Enter or history shortcuts", () => {
  for (const key of ["Tab", "ArrowRight"])
    assert.equal(acceptsSuggestionKey({ ...plain, key }), true);
  for (const key of ["Enter", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", " "])
    assert.equal(acceptsSuggestionKey({ ...plain, key }), false);
});
test("IME composition, IME keycode 229, repeats and modifier chords leave the draft untouched", () => {
  for (const key of ["Tab", "ArrowRight"]) {
    for (const block of [
      { isComposing: true },
      { keyCode: 229 },
      { repeat: true },
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
    ])
      assert.equal(acceptsSuggestionKey({ ...plain, key, ...block }), false);
  }
});
