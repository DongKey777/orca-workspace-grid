import { createHash } from "node:crypto";

const known = new Set(["working", "monitoring", "blocked", "waiting", "idle", "unverifiable"]);
const text = (value, max) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function state(row) {
  if (row.outcome === "failed" || row.state === "failed") return "failed";
  if (row.outcome === "cancelled" || row.state === "stopped") return "stopped";
  if (row.outcome === "succeeded" || row.state === "completed") return "completed";
  if (row.membership === "settled" || row.state === "done") return "idle";
  return known.has(row.state) ? row.state : "unverifiable";
}

// The host can describe one operation both as a legacy task and as a child.
// Only count the authoritative collection. Never send host control IDs to the panel.
export function workerList(page, roster) {
  if (page.direction === "before" || page.hasNewer) return [];
  const bg = page.backgroundTasks;
  if (bg === undefined) {
    return [...roster.values()]
      .filter((agent) => agent.state === "working" && agent.background)
      .slice(0, 128)
      .map(({ key, label, startedAt }) => ({
        key,
        label: label || "하위 에이전트",
        kind: "agent",
        state: "working",
        ...(startedAt !== undefined ? { startedAt } : {}),
      }));
  }
  if (bg?.state !== "monitoring") return [];
  const rows = bg.children ?? bg.tasks;
  if (!Array.isArray(rows)) return [];
  const commands = new Set();
  for (const item of page.items) {
    if (item.agentId != null || item.body?.kind !== "tool-call") continue;
    if (item.turnScope?.turnItemId && item.turnScope.turnItemId !== page.latestTurn?.itemId)
      continue;
    if (typeof item.body.callId === "string")
      commands.add("codex-command:primary:" + encodeURIComponent(item.body.callId.toWellFormed()));
  }
  const result = new Map();
  // The native dock breaks same-millisecond ties by host ID. Only expose its rank.
  const hostIds = new Map();
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id) continue;
    const id = row.providerId || row.id;
    if (commands.has(id) || commands.has(row.id)) continue;
    const kind = row.kind === "agent" ? "agent" : "task";
    const info = kind === "agent" ? (roster.get(id) ?? roster.get(row.id)) : undefined;
    const key = info?.key ?? createHash("sha256").update(String(id)).digest("hex");
    hostIds.set(key, row.id);
    const description = text(row.description, 240);
    const label =
      info?.label ||
      text(row.name, 120) ||
      description ||
      (kind === "agent" ? "하위 에이전트" : "명령");
    const detail = text(row.lastMessage, 220) || (description !== label && description);
    const startedAt = row.firstObservedAt ?? row.startedAt;
    const changedAt = row.settledAt ?? row.observedAt ?? startedAt;
    result.set(key, {
      key,
      kind,
      label,
      state: state(row),
      membership: row.membership === "settled" ? "settled" : "live",
      ...(detail ? { detail } : {}),
      ...(Number.isSafeInteger(changedAt) ? { changedAt } : {}),
      ...(Number.isSafeInteger(startedAt) ? { startedAt } : {}),
      ...(Number.isSafeInteger(row.settledAt) ? { settledAt: row.settledAt } : {}),
    });
    if (result.size >= 128) break;
  }
  const ordered = [...result.values()].sort((a, b) => {
    const left = hostIds.get(a.key),
      right = hostIds.get(b.key);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  ordered.forEach((entry, order) => {
    entry.order = order;
  });
  return [...result.values()];
}
