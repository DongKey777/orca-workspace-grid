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

type AgentGroup = { key: string; label: string; info?: AgentInfo; rows: Entry[]; end: number };
export function agentGroups(entries: Entry[]) {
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
      group.info = info;
      if (info.label) group.label = info.label;
    }
    if (entry.agentKey) get(entry.agentKey, i, entry.agentLabel).rows.push(entry);
  });
  const grouped = new Map<number, AgentGroup[]>();
  for (const group of groups.values()) {
    const list = grouped.get(group.end) ?? [];
    list.push(group);
    grouped.set(group.end, list);
  }
  return grouped;
}

const states: Record<string, string> = {
  working: "작업 중",
  idle: "대기",
  completed: "완료",
  failed: "실패",
  stopped: "중단됨",
  unverifiable: "상태 미확인",
};
export function agentPanel(group: AgentGroup, open: boolean, context?: HistoryContext) {
  const { key, label, rows, info } = group;
  const box = element("details", "agent-log");
  box.dataset.agent = key;
  const header = element("summary");
  const state = states[info?.state ?? rows.at(-1)?.agentState ?? ""];
  header.append(
    glyph(
      "M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM8 4h4v4M9 13v2m6-2v2M2 14h2m16 0h2",
    ),
    element("span", "clip", label),
  );
  if (state) header.append(element("span", "agent-state", state));
  header.append(glyph("m9 6 6 6-6 6"));
  box.append(header);
  header.title =
    "하위 에이전트 · " +
    [
      label,
      info?.type,
      state,
      info?.tokens !== undefined ? info.tokens.toLocaleString("ko-KR") + " 토큰" : "",
    ]
      .filter(Boolean)
      .join(" · ");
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
  if (!rows.length)
    feed.append(
      element("div", "agent-step", info?.result || "현재 기록에 표시할 대화가 없습니다."),
    );
  box.append(feed);
  box.open = open;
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
.transcript .agent-log{font-size:var(--chat-size);color:var(--quiet);padding:0 var(--step)}
.transcript .agent-log>summary{display:flex;gap:6px;align-items:center}
.transcript .agent-log>summary>:last-child{margin-left:auto}
.transcript .agent-log[open]>summary>:last-child,.transcript .patch-toggle[aria-expanded=true] svg{transform:rotate(90deg)}
.transcript .agent-state{font-size:var(--secondary-size);flex:none}
.transcript .agent-feed{margin-left:7px;border-left:1px solid var(--line);padding-left:12px;overflow:auto;scrollbar-width:thin;max-height:min(450px,48cqh)}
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
