import { registerHooks } from "node:module";
import { extname } from "node:path";

// Orca re-exports these two Node built-ins through orca/testing.
export { test } from "node:test";
export { default as assert } from "node:assert/strict";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "orca/testing") return { url: import.meta.url, shortCircuit: true };
    if (context.parentURL?.endsWith(".ts") && specifier.startsWith(".") && !extname(specifier))
      return next(specifier + ".ts", context);
    return next(specifier, context);
  },
});

// Record document writes for the autosave test. Use `orca plugin test` for the full frame API.
export function mockEditorHost({ text }) {
  const edits = [];
  const session = {
    get value() {
      return text;
    },
    change(next) {
      edits.push(next);
      text = next;
    },
    async flush() {},
    dispose() {},
  };
  globalThis.orca = { document: { session: async () => session } };
  return {
    get text() {
      return text;
    },
    edits,
    flush: session.flush,
    dispose() {
      delete globalThis.orca;
    },
  };
}
