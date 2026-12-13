import type { Entry } from "./transcript";
import { element, markdown } from "./markdown";
import { glyph } from "./glyph";
import { patchFor, type FilePatch } from "./transcript-patch";

export type HistoryContext = { id: string; scope: string };
export type AgentInfo = {
  key: string;
  label: string;
  state?: string;
  type?: string;
  result?: string;
  tokens?: number;
  groupKey?: string;
  model?: string;
  effort?: string;
  startedAt?: number;
  settledAt?: number;
  background?: boolean;
};
type NativeDetail = { detail?: string; output?: string; text?: string; partial: boolean };
type DetailInput = HistoryContext & {
  itemId: string;
  revision: number;
  offset: number;
  digest?: string;
};
type DetailReply = { offset: number; total: number; digest: string; content: string };
declare module "orca" {
  interface PluginRequests {
    "grid.historyDetail": { input: DetailInput; output: DetailReply };
  }
}

async function load(
  context: HistoryContext,
  itemId: string,
  revision: number,
  button: HTMLElement,
): Promise<NativeDetail> {
  let data = "",
    digest: string | undefined,
    total: number | undefined;
  do {
    const reply: DetailReply = await orca.plugin.request("grid.historyDetail", {
      ...context,
      itemId,
      revision,
      offset: data.length,
      ...(digest ? { digest } : {}),
    });
    if (
      !button.isConnected ||
      !reply.content ||
      reply.offset !== data.length ||
      !Number.isSafeInteger(reply.total) ||
      reply.total < 1 ||
      reply.total > 4 * 1024 * 1024 ||
      data.length + reply.content.length > reply.total ||
      (total !== undefined && reply.total !== total) ||
      (digest !== undefined && reply.digest !== digest)
    )
      throw Error("conflict");
    total = reply.total;
    digest = reply.digest;
    data += reply.content;
  } while (data.length < total);
  return JSON.parse(data);
}

export function revealDetail(
  context: HistoryContext | undefined,
  entry: Entry,
  label: string,
  present: (full: NativeDetail) => void,
) {
  const { itemId, revision } = entry;
  if (!context || !itemId || !revision) return element("small", "", "일부 내용 생략됨");
  const button = element("button", "read-entire", label);
  button.type = "button";
  button.onclick = async (e) => {
    if (!e.isTrusted || button.disabled || !button.isConnected) return;
    button.disabled = true;
    button.textContent = "불러오는 중…";
    try {
      const full = await load(context, itemId, revision, button);
      if (!button.isConnected) return;
      present(full);
      if (full.partial)
        button.replaceWith(element("small", "", "Orca에 저장된 부분까지만 표시됩니다."));
      else button.remove();
    } catch {
      button.textContent = "다시 불러오기";
      button.disabled = false;
    }
  };
  return button;
}

export function toolDetail(entry: Entry, context?: HistoryContext) {
  const body = element("div", "tool-detail-body");
  function draw(data: NativeDetail) {
    body.replaceChildren();
    if (data.detail) body.append(element("pre", "tool-detail", data.detail));
    if (data.output) body.append(element("pre", "tool-detail", data.output));
  }
  draw({ ...entry, partial: !!entry.shortened });
  if (!entry.shortened) return [body];
  return [body, revealDetail(context, entry, "전체 출력 표시", draw)];
}

export type AgentGroup = {
  key: string;
  label: string;
  info?: AgentInfo;
  rows: Entry[];
  end: number;
};
export function collectAgents(entries: Entry[]) {
  const groups = new Map<string, AgentGroup>();
  function get(key: string, i: number, label?: string) {
    let group = groups.get(key);
    if (!group) {
      group = { key, label: label || "하위 에이전트 " + key.slice(0, 5), rows: [], end: i };
      groups.set(key, group);
    }
    group.end = i;
    return group;
  }
  entries.forEach((entry, i) => {
    for (const info of entry.roster ?? []) {
      const group = get(info.key, i, info.label);
      group.info = { ...group.info, ...info };
      if (info.label) group.label = info.label;
    }
    if (entry.agentKey) {
      const group = get(entry.agentKey, i, entry.agentLabel);
      group.rows.push(entry);
      if (!group.info && entry.agentGroupKey)
        group.info = { key: group.key, label: group.label, groupKey: entry.agentGroupKey };
      if (entry.agentLabel && !group.info?.label) group.label = entry.agentLabel;
      if (entry.agentState && group.info) group.info.state = entry.agentState;
    }
  });
  return groups;
}

// Keep each group at its announcement. Child messages can arrive long after it.
export function agentClusters(entries: Entry[]) {
  const groups = collectAgents(entries);
  const anchors = new Map<string, number>();
  entries.forEach((entry, index) => {
    for (const agent of entry.roster ?? [])
      if (!anchors.has(agent.key)) anchors.set(agent.key, index);
  });
  const clusters = new Map<string, { at: number; members: AgentGroup[] }>();
  for (const group of groups.values()) {
    const key = group.info?.groupKey ?? group.key;
    const at = anchors.get(group.key) ?? group.end;
    const cluster = clusters.get(key) ?? { at, members: [] as AgentGroup[] };
    cluster.at = Math.min(cluster.at, at);
    cluster.members.push(group);
    clusters.set(key, cluster);
  }
  const byIndex = new Map<number, AgentGroup[][]>();
  for (const { at, members } of clusters.values()) {
    const list = byIndex.get(at) ?? [];
    list.push(members);
    byIndex.set(at, list);
  }
  return byIndex;
}

const states: Record<string, string> = {
  working: "작업 중",
  idle: "유휴",
  completed: "완료됨",
  failed: "실패",
  stopped: "중지됨",
  unverifiable: "상태 확인 불가",
};

function agentState({ info, rows }: AgentGroup) {
  const state = info?.state ?? rows.at(-1)?.agentState;
  return state && Object.hasOwn(states, state) ? state : "unverifiable";
}

function agentIcon(state: string) {
  const icon = element("span", "agent-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.append(
    glyph(
      "M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM8 4h4v4M9 13v2m6-2v2M2 14h2m16 0h2",
    ),
  );
  if (state === "working" || state === "failed") {
    const badge = element("span", "agent-badge");
    badge.dataset.eventBadge = state === "working" ? "running" : "failed";
    icon.append(badge);
  }
  return icon;
}

function tokens(count: number) {
  return count.toLocaleString("ko-KR") + " 토큰";
}

export function agentPanel(group: AgentGroup, open: boolean, context?: HistoryContext) {
  const { key, label, rows, info } = group;
  const box = element("details", "agent-log");
  box.dataset.agent = key;
  const header = element("summary");
  const state = agentState(group);
  const facts = [
    info?.type,
    info?.model,
    info?.effort,
    info?.tokens !== undefined ? tokens(info.tokens) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  header.append(agentIcon(state), element("span", "agent-name clip", label));
  const actions = element("span", "agent-actions");
  actions.append(glyph("m9 6 6 6-6 6", "agent-chevron"));
  if (info?.startedAt) {
    const time = new Date(info.startedAt);
    if (Number.isFinite(time.getTime())) {
      const display = time.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
      actions.append(element("time", "", display));
    }
  }
  header.append(actions);
  box.append(header);
  header.title = ["하위 에이전트", label, states[state], facts].filter(Boolean).join(" · ");
  header.setAttribute("aria-label", header.title);
  const feed = element("div", "agent-feed");
  for (const row of rows) {
    const section = element("div", "agent-step");
    if (row.itemId) section.dataset.itemId = section.dataset.messageId = row.itemId;
    if (row.name) {
      const title = element("span", "agent-verb", row.name);
      section.append(title, ...toolDetail(row, context));
    } else {
      const role =
        row.role === "user"
          ? "요청"
          : row.role === "reasoning"
            ? "추론"
            : row.role === "assistant"
              ? "응답"
              : "상태";
      const text = element("div", "prose");
      markdown(text, row.text ?? "");
      section.append(element("span", "agent-verb", role), text);
      if (row.shortened)
        section.append(
          revealDetail(context, row, "전체 메시지 표시", (full) => {
            text.replaceChildren();
            markdown(text, full.text ?? "");
          }),
        );
    }
    feed.append(section);
  }
  if (info?.result && !rows.some((row) => row.text === info.result)) {
    const result = element("div", "agent-step prose");
    markdown(result, info.result);
    feed.append(result);
  }
  if (facts) feed.append(element("span", "agent-verb", facts));
  if (!feed.childElementCount)
    feed.append(element("div", "agent-step", "현재 기록에 표시할 대화가 없습니다."));
  box.append(feed);
  box.open = open;
  return box;
}

const warnings = ["failed", "stopped", "unverifiable"];

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return (
    (hours ? hours + "h " : "") + (minutes ? (minutes % 60) + "m " : "") + (seconds % 60) + "s"
  );
}

// Count simultaneous runs once and exclude gaps when no member was working.
function agentClock(groups: AgentGroup[]) {
  const intervals: [number, number][] = [];
  for (const group of groups) {
    const start = group.info?.startedAt;
    const end = agentState(group) === "working" ? Infinity : group.info?.settledAt;
    if (start === undefined || end === undefined) return;
    intervals.push([start, end]);
  }
  let elapsed = 0;
  let through = 0;
  const clock = element("span", "agent-clock");
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    const from = Math.max(start, through);
    if (end === Infinity) {
      clock.dataset.start = String(from - elapsed);
      elapsed += Date.now() - from;
      break;
    }
    elapsed += Math.max(0, end - from);
    through = Math.max(through, end);
  }
  clock.textContent = " · " + duration(elapsed);
  return clock;
}

export function refreshAgentClocks(container: HTMLElement) {
  for (const time of container.querySelectorAll<HTMLElement>(".agent-clock[data-start]")) {
    const value = " · " + duration(Date.now() - Number(time.dataset.start));
    if (time.textContent !== value) time.textContent = value;
  }
}

export function agentCluster(
  groups: AgentGroup[],
  opened: Set<string | undefined>,
  context?: HistoryContext,
): HTMLElement {
  const first = groups[0];
  if (groups.length === 1) return agentPanel(first, opened.has(first.key), context);
  const key = "group:" + (first.info?.groupKey ?? first.key);
  const box = element("details", "agent-log agent-cluster");
  box.dataset.agent = key;
  const counts = new Map<string, number>();
  for (const group of groups) {
    const state = agentState(group);
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  const working = counts.has("working");
  const warning = warnings.find((state) => counts.has(state));
  const verdict = working ? "working" : (warning ?? (counts.has("idle") ? "idle" : "completed"));
  const headline = "하위 에이전트 " + groups.length + "개 " + (working ? "시작" : "실행");
  const count = (state: string) => counts.get(state) + "개 " + states[state];
  const status = verdict === "completed" ? states.completed : count(verdict);
  const alert = working && warning ? " +" + count(warning) : "";
  const header = element("summary");
  const title = element("span", "agent-cluster-title");
  title.append(
    element("span", "agent-name", headline),
    " ",
    element("span", "agent-state", "· " + status + alert),
  );
  const clock = agentClock(groups);
  if (clock) title.append(clock);
  const used = groups.flatMap(({ info }) => (info?.tokens !== undefined ? [info.tokens] : []));
  if (used.length)
    title.append(element("span", "agent-tokens", " · " + tokens(used.reduce((a, b) => a + b))));
  header.append(agentIcon(verdict), title, glyph("m9 6 6 6-6 6", "agent-chevron"));
  header.title = headline + " · " + status + alert;
  const members = element("div", "agent-members");
  const labels = new Set<string>();
  for (const group of groups) {
    let label = group.label;
    for (let i = 2; labels.has(label); i++) label = group.label + " " + i;
    labels.add(label);
    members.append(agentPanel({ ...group, label }, opened.has(group.key), context));
  }
  box.append(header, members);
  box.open = opened.has(key);
  return box;
}

export type ChangeSet = Map<string, { deleted: boolean; edits: Entry[] }>;
export function changeSignature(files: ChangeSet) {
  const edits = new Set<Entry>();
  for (const row of files.values()) for (const entry of row.edits) edits.add(entry);
  return JSON.stringify([...edits]);
}

export function changedFile(
  path: string,
  entries: Entry[],
  row: HTMLElement,
  context: HistoryContext | undefined,
  expanded: boolean,
) {
  const edits = entries
    .map((entry) => ({ entry, patch: patchFor(entry, path) }))
    .filter((x) => x.patch || x.entry.shortened);
  if (!edits.length) return row;
  const container = element("div", "file-patch");
  container.dataset.path = path;
  const bar = element("div", "patch-title");
  const counts = element("span", "file-counts");
  const type = row.querySelector(".file-type");
  row.insertBefore(counts, type);
  const toggle = element("button", "patch-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-label", "변경 내용 보기 · " + path);
  toggle.append(glyph("m9 6 6 6-6 6"));
  const panel = element("div", "patch-body");
  const summary = () => {
    const added = edits.reduce((n, { patch }) => n + (patch?.added ?? 0), 0);
    const removed = edits.reduce((n, { patch }) => n + (patch?.removed ?? 0), 0);
    const partial = edits.some(({ patch }) => !patch || patch.partial);
    counts.replaceChildren();
    if (added || removed)
      counts.append(
        element("span", "patch-added", "+" + added),
        element("span", "patch-removed", "−" + removed),
      );
    if (partial) counts.append(element("span", "patch-partial", "일부"));
  };
  function paint(area: HTMLElement, patch?: FilePatch) {
    area.replaceChildren();
    if (!patch) {
      area.append(element("small", "", "이 기록에 표시할 패치가 없습니다."));
      return;
    }
    const pre = element("pre", "patch-code");
    for (const line of patch.text.split("\n")) {
      const css = line.startsWith("+")
        ? "patch-added"
        : line.startsWith("-")
          ? "patch-removed"
          : line.startsWith("@@")
            ? "patch-hunk"
            : "";
      pre.append(element("span", css, line + "\n"));
    }
    area.append(pre);
    if (patch.partial) area.append(element("small", "", "변경 내용 일부만 표시됩니다."));
  }
  function setOpen(show: boolean) {
    toggle.setAttribute("aria-expanded", String(show));
    panel.hidden = !show;
    if (!show || panel.childElementCount) return;
    for (const edit of edits) {
      const area = element("div");
      paint(area, edit.patch);
      panel.append(area);
      if (edit.entry.shortened)
        panel.append(
          revealDetail(context, edit.entry, "전체 출력 표시", (full) => {
            edit.patch = patchFor(
              { ...edit.entry, ...full, shortened: full.partial, hostTruncated: full.partial },
              path,
            );
            paint(area, edit.patch);
            if (!edit.patch)
              area.append(element("pre", "tool-detail", full.output || full.detail || ""));
            summary();
          }),
        );
    }
  }
  toggle.onclick = () => setOpen(!!panel.hidden);
  setOpen(expanded);
  summary();
  bar.append(row, toggle);
  container.append(bar, panel);
  return container;
}

export const transcriptDetailCss = `
.transcript .read-entire{display:flex;padding:3px 6px;font-size:var(--secondary-size);color:var(--quiet);margin:var(--step) 0}
.transcript .steer-note{color:var(--quiet);font-size:var(--secondary-size);margin-top:var(--step)}
.transcript .agent-log{font-size:var(--chat-size);color:var(--quiet);min-width:0}
.transcript .agent-log>summary{font-family:var(--app-font);position:relative;align-items:flex-start;padding:0;container:agent-header / inline-size}
.transcript .agent-icon,.transcript .agent-cluster>summary>.agent-chevron{display:flex;position:relative;flex:none;margin-top:calc(var(--step)*1.25)}
.transcript .agent-badge{position:absolute;bottom:calc(-1*var(--step));right:calc(-1*var(--step));display:grid;place-items:center;width:calc(var(--step)*2.5);aspect-ratio:1;border-radius:50%;background:var(--paper)}
.transcript .agent-badge::before{content:"";box-sizing:border-box;width:calc(var(--step)*1.75);aspect-ratio:1;border-radius:50%}
.transcript .agent-badge[data-event-badge=running]::before{color:var(--orca-agent-working,light-dark(#d8772d,#eeb06a));border:1.5px solid color-mix(in srgb,currentColor 30%,transparent);border-top-color:currentColor;border-left-color:currentColor}
.transcript .agent-badge[data-event-badge=failed]::before{background:var(--danger);color:var(--paper);content:"×";font:700 7px/1 sans-serif;text-align:center}
@media(prefers-reduced-motion:no-preference){.transcript .agent-badge[data-event-badge=running]::before{animation:grid-chat-spin 1s linear infinite}}
.transcript .agent-name{color:var(--text)}
.transcript .agent-actions{position:absolute;top:0;right:0;height:calc(var(--step)*6);display:flex;align-items:center;gap:6px;padding-left:8px;background:var(--paper);font-size:var(--secondary-size)}
@media(hover:hover){.transcript .agent-log:not([open])>summary:not(:hover,:focus-visible) .agent-actions{opacity:0;pointer-events:none}}
.transcript .agent-log[open]>summary .agent-chevron,.transcript .patch-toggle[aria-expanded=true] svg{transform:rotate(90deg)}
.transcript .agent-state{display:inline-block}
.transcript .agent-cluster-title{min-width:0;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.transcript .agent-cluster>summary>.agent-chevron{margin-left:calc(-.5*var(--step))}
.transcript .agent-clock,.transcript .agent-tokens,.transcript .agent-actions time{display:none}
@container agent-header (min-width:24rem){.transcript .agent-clock,.transcript .agent-actions time{display:inline}}
@container agent-header (min-width:28rem){.transcript .agent-tokens{display:inline}}
.transcript .agent-members,.transcript .agent-feed{margin:var(--step) 0 0 calc(var(--step)*5)}
.transcript .agent-members{display:flex;flex-direction:column;gap:var(--step)}
.transcript .agent-feed{overflow:auto;scrollbar-width:thin;max-height:min(450px,48cqh)}
.transcript .agent-step{color:var(--text);padding:5px 0;min-width:0}
.transcript .agent-verb{color:var(--quiet);display:block;margin-bottom:2px;font-size:var(--secondary-size)}
.transcript .agent-step .tool-detail{margin-left:0}
.transcript .patch-title{display:flex;min-width:0;gap:2px;align-items:center}
.transcript .patch-title .file-row{flex:1 1 0;width:auto;gap:6px;min-width:0}
.transcript .patch-title .file-type{margin-left:0}
.transcript .file-counts{display:flex;flex:none;gap:4px;align-items:center;margin-left:auto;font-size:var(--secondary-size)}
.transcript .patch-added{color:var(--success)}
.transcript .patch-removed{color:var(--danger)}
.transcript .patch-partial{font-family:var(--app-font);color:var(--quiet)}
.transcript .patch-toggle{width:24px;height:24px;padding:0;flex:none;color:var(--quiet)}
.transcript .patch-body{margin:4px 0 6px 8px;color:var(--text)}
.transcript .patch-code{font:var(--code-size)/1.6 var(--code-font);padding:4px 0;border:1px solid var(--code-line);border-radius:8px;background:var(--code-bg);max-height:min(360px,42cqh);overflow:auto;scrollbar-width:thin;white-space:pre}
.transcript .patch-code>span{display:block;width:max-content;min-width:100%;padding:0 7px}
.transcript .patch-code .patch-added,.transcript .patch-code .patch-removed{background:color-mix(in srgb,currentColor 9%,transparent)}
.transcript .patch-code .patch-hunk{color:var(--quiet);background:var(--hover)}
`;
