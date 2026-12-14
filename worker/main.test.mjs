import assert from "node:assert/strict";
import { test } from "node:test";
import activate, { deactivate } from "./main.mjs";

function fixture() {
  const commands = new Map();
  const panels = new Map();
  const logs = [];
  const calls = [];
  const store = (name) => ({
    async get(key) {
      calls.push([name, "get", key]);
    },
    async set(key) {
      calls.push([name, "set", key]);
    },
    async delete(key) {
      calls.push([name, "delete", key]);
    },
  });
  const orca = {
    commands: { register: (name, fn) => commands.set(name, fn) },
    panels: { handle: (name, fn) => panels.set(name, fn) },
    secrets: store("secrets"),
    storage: store("storage"),
    log: (text) => logs.push(text),
  };
  return { orca, panels, commands, logs, calls };
}

test("activation removes only the two retired keys without reading them and exposes supported actions", async () => {
  const { orca, panels, commands, logs, calls } = fixture();
  try {
    await activate(orca);
    assert.deepEqual(calls, [
      ["secrets", "delete", "local-chat-v1"],
      ["storage", "delete", "grid.live.remember"],
    ]);
    assert.deepEqual(logs, []);
    assert.deepEqual([...commands.keys()], ["grid.toggle"]);
    assert.deepEqual([...panels.keys()].sort(), [
      "grid.attachmentAction",
      "grid.backup",
      "grid.find",
      "grid.historyDetail",
      "grid.image",
      "grid.list",
      "grid.older",
      "grid.openFile",
      "grid.preview",
      "grid.read",
      "grid.reveal",
      "grid.send",
      "grid.sessionAction",
      "grid.toggle",
      "grid.wait",
    ]);
  } finally {
    deactivate();
  }
});

test("a locked secret store cannot block startup or expose its error", async () => {
  const { orca, panels, logs, calls } = fixture();
  orca.secrets.delete = async () => {
    throw Error("private keychain details");
  };
  try {
    await activate(orca);
    assert.deepEqual(calls, [["storage", "delete", "grid.live.remember"]]);
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0], /private keychain details/);
    assert.ok(panels.has("grid.list"));
  } finally {
    deactivate();
  }
});
