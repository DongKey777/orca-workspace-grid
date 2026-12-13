import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { changedFiles } from "./native-chat.mjs";

const keyFor = (panel, id, scope, path) =>
  createHash("sha256")
    .update(JSON.stringify([panel, id, scope, path]))
    .digest("hex");

// Remember only native change records actually sent to this panel. A clicked
// filename in chat text, a tool's read path or a linked document isn't a grant.
export function createChangedAccess(native) {
  const grants = new Map();
  function grant(panel, page) {
    if (!panel || !page.scope) return;
    for (const row of page.entries) {
      if (
        row.kind !== "tool" ||
        row.name !== "Diff" ||
        !row.itemId ||
        !Number.isSafeInteger(row.revision)
      )
        continue;
      for (const change of row.changed ?? []) {
        if (!isAbsolute(change.path)) continue;
        const key = keyFor(panel, page.id, page.scope, change.path);
        grants.delete(key);
        if (!change.deleted) grants.set(key, { itemId: row.itemId, revision: row.revision });
        if (grants.size > 2048) grants.delete(grants.keys().next().value);
      }
    }
  }
  async function verify(panel, input, target, signal) {
    if (!panel || input.fromChange !== true || !native) return false;
    const key = keyFor(panel, input.id, input.scope, input.href);
    const record = grants.get(key);
    if (!record) return false;
    const { item } = await native(
      target.runtimeId,
      "agentSession.item",
      { sessionId: target.sessionId, itemId: record.itemId },
      signal,
    );
    const now = grants.get(key);
    if (
      !now ||
      now.itemId !== record.itemId ||
      now.revision !== record.revision ||
      item?.itemId !== record.itemId ||
      item.revision !== record.revision ||
      item.agentId != null ||
      item.body?.kind !== "diff"
    )
      return false;
    const { paths, path, patch } = item.body;
    return changedFiles(Array.isArray(paths) && paths.length ? paths : [path], patch?.head).some(
      (change) => change.path === input.href && !change.deleted,
    );
  }
  return { grant, verify };
}
