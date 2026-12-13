import { createHash, randomUUID } from "node:crypto";
import { fingerprint } from "./queue-model.mjs";

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const session = /^[A-Za-z0-9_-]{8,128}$/;
function fail(code) {
  throw Object.assign(new Error(code), { code });
}

// Same address as Orca's chat-pane-address.ts; a reopened tab id may differ.
function paneKey(id) {
  const h = createHash("sha256").update(id).digest("hex");
  const leaf = [
    h.slice(0, 8),
    h.slice(8, 12),
    "4" + h.slice(13, 16),
    "a" + h.slice(17, 20),
    h.slice(20, 32),
  ].join("-");
  return "structured-agent-session-" + id + ":" + leaf;
}

export function createSessionActions(native, targetFor) {
  const created = new Map();
  // agent list is a status feed. Empty chats may have no status until the first
  // turn, so bridge a confirmed creation only while Orca still lists its tab.
  async function overlay(data) {
    if (!created.size || !Array.isArray(data?.agents)) return data;
    const groups = new Map();
    const listed = new Set(data.agents.map((a) => a?.orcaSessionId));
    const addressed = new Set(data.agents.filter((a) => a?.orcaSessionId).map((a) => a.paneKey));
    for (const [id, entry] of created) {
      if (entry.runtimeId !== data.runtimeId || listed.has(id) || addressed.has(entry.paneKey)) {
        created.delete(id);
        continue;
      }
      if (!groups.has(entry.worktreeId)) groups.set(entry.worktreeId, []);
      groups.get(entry.worktreeId).push([id, entry]);
    }
    const extra = [];
    await Promise.all(
      [...groups].map(async ([worktreeId, records]) => {
        let response;
        try {
          response = await native(data.runtimeId, "session.tabs.list", {
            worktree: "id:" + worktreeId,
          });
        } catch {
          return;
        }
        if (response?.worktree !== worktreeId || !Array.isArray(response.tabs)) return;
        const source = data.agents.find(
          (a) => a?.hostId === "local" && a.worktreeId === worktreeId,
        );
        for (const [id, entry] of records) {
          if (created.get(id) !== entry) continue;
          const matches = response.tabs.filter(
            (t) => t?.type === "agent-session" && t.sessionId === id,
          );
          if (matches.length !== 1 || matches[0].agent !== entry.agent) {
            if (
              entry.seen ||
              (Date.now() - entry.updatedAt > 30000 && !response.agentSessionsUnverifiable)
            )
              created.delete(id);
            continue;
          }
          const tab = matches[0];
          entry.seen = true;
          if (source)
            entry.labels = {
              workspace: source.workspace,
              repo: source.repo,
              projectId: source.projectId,
              repoId: source.repoId,
            };
          extra.push({
            ...entry.labels,
            kind: "chat",
            hostId: "local",
            worktreeId,
            agent: entry.agent,
            orcaSessionId: id,
            paneKey: entry.paneKey,
            title: tab.title || entry.agent + " Chat",
            state: tab.chatStatus?.state || "idle",
            updatedAt: tab.chatStatus?.updatedAt ?? entry.updatedAt,
          });
        }
      }),
    );
    return extra.length ? { ...data, agents: [...data.agents, ...extra] } : data;
  }

  const grants = new Map();
  const busy = new Set();

  async function inspect(id, signal) {
    const target = await targetFor(id, signal, true);
    if (
      !native ||
      !target?.runtimeId ||
      !session.test(target.sessionId ?? "") ||
      typeof target.worktreeId !== "string" ||
      !target.worktreeId ||
      !/^[a-zA-Z0-9_.-]{1,80}$/.test(target.agent ?? "")
    )
      fail("not_permitted");
    const { sessionId, runtimeId, worktreeId, agent } = target;
    const result = await native(
      runtimeId,
      "agentSession.history",
      { sessionId, direction: "tail", limit: 1 },
      signal,
    );
    const page = result?.page;
    if (
      !result?.ok ||
      page?.sessionId !== sessionId ||
      !page.epoch ||
      !Number.isSafeInteger(page.fence) ||
      page.fence < 1
    )
      fail("conflict");
    const key = digest([runtimeId, sessionId, page.epoch, page.fence]);
    return { target, key, stamp: digest([key, id, worktreeId, agent]) };
  }

  async function sessionAction(input, signal, caller) {
    const { action, id, token, name } = input ?? {};
    if (!caller || typeof caller !== "string") fail("not_permitted");
    if (
      !["info", "create", "rename"].includes(action) ||
      typeof id !== "string" ||
      !session.test(id) ||
      id.startsWith("term_") ||
      Object.keys(input).some(
        (k) =>
          ![
            "action",
            "id",
            ...(action === "info" ? [] : ["token"]),
            ...(action === "rename" ? ["name"] : []),
          ].includes(k),
      )
    )
      fail("invalid_params");
    if (signal?.aborted) fail("cancelled");
    if (action === "info") {
      const { target, key, stamp } = await inspect(id, signal);
      const token = randomUUID();
      if (grants.size >= 64) grants.delete(grants.keys().next().value);
      grants.set(token, { caller, id, stamp, expires: Date.now() + 5 * 60_000 });
      return { token, key, agent: target.agent };
    }
    if (
      action === "rename" &&
      (typeof name !== "string" ||
        !name.trim() ||
        name.trim() !== name ||
        name.length > 128 ||
        /[\x00-\x1f\x7f]/.test(name))
    )
      fail("invalid_params");
    const grant = grants.get(token);
    if (!grant || grant.caller !== caller || grant.id !== id || grant.expires < Date.now())
      fail("conflict");
    if (busy.has(id)) fail("conflict");
    // One explicit menu action, one mutation. A lost reply must never create two chats.
    grants.delete(token);
    busy.add(id);
    try {
      const { target, stamp } = await inspect(id, signal);
      if (stamp !== grant.stamp) fail("conflict");
      if (signal?.aborted) fail("cancelled");
      const { runtimeId, worktreeId, agent } = target;
      if (action === "rename") {
        const result = await native(
          runtimeId,
          "agentSession.rename",
          { sessionId: target.sessionId, name },
          signal,
        );
        if (result?.applied !== true || result.name !== name) fail("action_failed");
        return { renamed: true };
      }

      // Structured-only creation avoids a terminal fallback and carries no prompt,
      // inherited grant, shell command or account choice from the editor frame.
      const fields = { worktree: "id:" + worktreeId, agent };
      const support = await native(runtimeId, "agentSession.createSupport", fields, signal);
      if (support?.supported !== true) fail("not_permitted");
      if (signal?.aborted) fail("cancelled");
      const sessionId = randomUUID();
      const result = await native(
        runtimeId,
        "agentSession.create",
        {
          ...fields,
          envelope: {
            sessionId,
            expectedRuntimeFence: null,
            clientOperationId: Date.now() + "-" + randomUUID().replaceAll("-", ""),
            payloadFingerprint: fingerprint("agentSession.create", sessionId, fields),
          },
        },
        signal,
      );
      if (!result?.ok || result.value?.sessionId !== sessionId) fail("action_failed");
      if (created.size >= 64) created.delete(created.keys().next().value);
      created.set(sessionId, {
        runtimeId,
        worktreeId,
        agent,
        paneKey: paneKey(sessionId),
        updatedAt: Date.now(),
        seen: false,
      });
      return { created: sessionId };
    } finally {
      busy.delete(id);
    }
  }
  return Object.assign(sessionAction, { overlay });
}
