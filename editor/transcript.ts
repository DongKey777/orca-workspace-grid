import { glyph, replyIcon, fileIcon } from "./glyph";
import { copyText } from "./clipboard";
import { commandPreview } from "./command-preview";
import { element, fileButton, markdown, setMarkdownContext } from "./markdown";
import { fileHref } from "./file-links";
import { attachmentCard } from "./attachment-preview";
import { imageStrip, type ImageRef } from "./images";
import { parseReply, replyChip } from "./reply";
import { responseLayout, messageTime, type Controls } from "./responses";

import {
  agentClusters,
  agentCluster,
  refreshAgentClocks,
  changedFile,
  changeSignature,
  revealDetail,
  toolDetail,
  transcriptDetailCss,
  type HistoryContext,
  type AgentInfo,
  type ChangeSet,
} from "./transcript-details";

export type Entry = {
  agentKey?: string;
  agentGroupKey?: string;
  agentLabel?: string;
  agentState?: string;
  roster?: AgentInfo[];
  embeddedCalls?: Entry[];
  steering?: boolean;
  recallable?: boolean;
  revision?: number;
  hostTruncated?: boolean;
  kind: string;
  itemId?: string;
  sequence?: number;
  turn?: string | null;
  timestamp?: number;
  settled?: { seconds: number; outcome: "done" | "failed" | "stopped" };
  images?: ImageRef[];
  files?: { name: string; key: string }[];
  file?: string;
  changed?: { path: string; deleted: boolean }[];
  role?: string;
  text?: string;
  name?: string;
  state?: string;
  detail?: string;
  output?: string;
  pending?: boolean;
  receipt?: string;
  shortened?: boolean;
};

const statuses = new Map([
  ["running", "실행 중"],
  ["working", "실행 중"],
  ["in_progress", "실행 중"],
  ["pending", "대기"],
  ["completed", "완료"],
  ["done", "완료"],
  ["success", "완료"],
  ["succeeded", "완료"],
  ["failed", "실패"],
  ["error", "실패"],
  ["interrupted", "중단"],
  ["aborted", "중단"],
  ["cancelled", "중단"],
  ["canceled", "중단"],
]);

const toolKinds = {
  command: [
    "명령 ",
    "개",
    "실행",
    "M7 11l2-2-2-2M11 13h4M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z",
  ],
  integration: [
    "연동 ",
    "개",
    "사용",
    "M12 22v-5M15 8V2M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1zM9 8V2",
  ],
  web: [
    "웹 ",
    "회",
    "검색",
    "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0h20M12 2q-8 10 0 20 8-10 0-20",
  ],
  read: ["파일 ", "개", "읽기", "M2 12Q12-6 22 12 12 30 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0"],
  modify: ["파일 ", "개", "수정", "M3 16 17 2q2-2 5 3L8 19l-6 2 1-5Zm12-11 4 4"],
  search: ["", "회", "검색", "M3 11a8 8 0 1 0 16 0 8 8 0 1 0-16 0M17 17l4 4"],
  list: [
    "디렉터리 ",
    "개",
    "나열",
    "M4 3h5l3 3h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z",
  ],
  plan: ["계획 ", "회", "업데이트", "M13 5h8M13 12h8M13 19h8M3 17l2 2 4-4M3 7l2 2 4-4"],
  agent: [
    "에이전트 ",
    "개",
    "실행",
    "M8 4h4v4M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM2 14h2m16 0h2M9 13v2m6-2v2",
  ],
  tool: [
    "도구 ",
    "개",
    "사용",
    "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z",
  ],
} as const;

function toolType(name = ""): keyof typeof toolKinds {
  const key = name.toLowerCase().trim();
  if (key.includes("/") || /^mcp(__|[.:])/.test(key)) return "integration";
  if (
    /^(bash|shell|powershell|terminal|execute|exec|local_shell|run_commands?|run_shell_command|shell_command|exec_command|run_terminal_cmd|run_terminal_command)$/.test(
      key,
    )
  )
    return "command";
  if (/^(web_search|web search|websearch|webfetch|search_web|read_url_content)$/.test(key))
    return "web";
  if (/^(read|read_file|view_file)$/.test(key)) return "read";
  if (
    /^(write|edit|str_replace|apply_patch|write_to_file|write_file|edit_file|multi_replace_file_content|replace_file_content|multiedit|diff)$/.test(
      key,
    )
  )
    return "modify";
  if (/^(grep|glob|search|grep_search|find_by_name)$/.test(key)) return "search";
  if (/^(list|list_dir)$/.test(key)) return "list";
  if (/^(task|agent|subagent)$/.test(key)) return "agent";
  if (/^(update_plan|todowrite|update_steps)$/.test(key)) return "plan";
  return "tool";
}

export function toolSummary(items: Entry[], live?: boolean) {
  let failed = 0,
    interrupted = 0,
    completed = 0;
  const counts = new Map<keyof typeof toolKinds, number>();
  const lines = items.map((item) => {
    const kind = toolType(item.name);
    counts.set(kind, 1 + (counts.get(kind) ?? 0));
    const state = statuses.get(item.state ?? "") ?? "미확인";
    if (state === "실패") failed++;
    if (state === "중단") interrupted++;
    if (state === "완료") completed++;
    const name = item.name || "도구";
    const detail = item.detail || item.text || "";
    const preview =
      kind === "command"
        ? commandPreview(detail) || name
        : [name, detail].filter(Boolean).join(" ");
    return { kind, state, name, detail, preview, output: item.output };
  });
  const active = live ?? lines.some(({ state }) => state === "실행 중" || state === "대기");
  const pieces = Array.from(counts, ([kind, n]) => {
    if (kind === "plan" && n === 1) return active ? "계획 업데이트 중" : "계획을 업데이트했습니다";
    const [label, unit, verb] = toolKinds[kind];
    const action = kind === "read" ? (active ? "읽는 중" : "읽음") : verb + (active ? " 중" : "함");
    return label + n + unit + " " + action;
  });
  const last = pieces.pop() ?? "";
  return {
    sentence:
      !active && lines.length === 1 && lines[0].kind === "command" && lines[0].detail
        ? lines[0].preview
        : pieces.length
          ? pieces.join(", ") + " 및 " + last
          : last,
    lines,
    latest: active ? (lines.at(-1)?.preview ?? "") : "",
    icon: counts.size === 1 ? lines[0].kind : "tool",
    failed,
    interrupted,
    succeeded: !active && !!completed && completed === items.length,
  } as const;
}

const check = "M20 6 9 17l-5-5";

function fileRow(path: string, deleted = false) {
  const name = path.split("/").at(-1) || path;
  const href = !deleted && fileHref(path, "tool");
  const row = href ? fileButton(name, href) : element("div");
  row.className = "file-row";
  if (href) {
    row.removeAttribute("role");
    row.removeAttribute("aria-haspopup");
    row.title = /\.html?$/i.test(name)
      ? "Orca 브라우저에서 열기 (현재 버전)"
      : "파일 열기 (현재 버전)";
    row.setAttribute("aria-label", "파일 열기 · " + path);
  }
  const badge = element("span", "file-badge");
  badge.append(glyph(fileIcon));
  row.replaceChildren(badge, element("span", "clip file-name", name));
  if (path !== name)
    row.append(element("span", "clip file-directory", path.slice(0, -name.length)));
  row.append(
    element(
      "span",
      "file-type",
      deleted ? "삭제됨" : name.match(/\.([^.]+)$/)?.[1].toUpperCase() || "FILE",
    ),
  );
  return row;
}

function changedRows(files: ChangeSet, context: HistoryContext | undefined, opened: Set<string>) {
  const render = ([path, { deleted, edits }]: [string, { deleted: boolean; edits: Entry[] }]) =>
    changedFile(path, edits, fileRow(path, deleted), context, opened.has(path));
  const group = element("div", "changed-files");
  group.append(element("div", "changed-title", "변경된 파일 " + files.size + "개"));
  const paths = Array.from(files);
  group.append(...paths.slice(0, 20).map(render));
  if (paths.length > 20) {
    const more = element("button", "file-more", paths.length - 20 + "개 더 보기");
    more.type = "button";
    more.onclick = () => more.replaceWith(...paths.slice(20).map(render));
    group.append(more);
  }
  return group;
}

type Disclosure = { scroll?: number[] };
function renderRun(
  items: Entry[],
  live: boolean,
  expanded: Map<string, Disclosure>,
  context?: HistoryContext,
) {
  const group = element("details", "tool-group");
  const summary = element("summary");
  const list = element("div", "tool-log");
  const { sentence, lines, latest, icon, failed, interrupted, succeeded } = toolSummary(
    items,
    live,
  );
  if (live) group.classList.add("live");
  summary.setAttribute("aria-live", "polite");
  summary.append(glyph(toolKinds[icon][3]), element("span", "tool-title", sentence));
  const marks = [failed && failed + " 실패", interrupted && interrupted + " 중단됨"].filter(
    Boolean,
  );
  if (marks.length) summary.append(element("span", "tool-count", "· " + marks.join(", ")));
  if (succeeded) {
    const done = glyph(check);
    done.classList.add("tool-done");
    summary.append(done);
  }
  if (latest) {
    const label = element("span", "tool-latest", latest);
    label.title = latest;
    summary.append(label);
  }
  for (const [index, { kind, state, name, detail, preview, output }] of lines.entries()) {
    const id = items[index].itemId;
    const previous = id ? expanded.get(id) : undefined;
    if (previous) group.open = true;
    const disclosure = detail || output || items[index].shortened;
    const head = element(disclosure ? "summary" : "div", "tool-line");
    head.title = preview + " · " + state;
    head.setAttribute("aria-label", head.title);
    if (state === "실패") head.classList.add("tool-failed");
    const mcp = /^mcp__([^\s]+?)__(\S+)$/.exec(name);
    const label = mcp
      ? (mcp[1].charAt(0).toUpperCase() + mcp[1].slice(1) + " / " + mcp[2]).replace(/[_-]+/g, " ")
      : name;
    head.append(glyph(toolKinds[kind][3]));
    if (kind !== "command" || !detail) head.append(element("span", "clip", label));
    if (detail)
      head.append(element("span", "clip tool-target", kind === "command" ? preview : detail));
    if (state === "실패" || state === "중단" || (live && state === "실행 중"))
      head.append(element("span", "tool-state", state));
    if (disclosure) {
      head.append(glyph("m9 6 6 6-6 6"));
      const line = element("details", "tool-entry");
      if (id) line.dataset.toolId = line.dataset.itemId = id;
      line.append(head);
      const showDetails = () => {
        const path = items[index].file;
        if (path) line.append(fileRow(path));
        line.append(...toolDetail(items[index], context));
      };
      const scroll = previous?.scroll;
      if (scroll) {
        line.open = true;
        showDetails();
        if (scroll.some(Boolean))
          requestAnimationFrame(() => {
            line.querySelectorAll("pre").forEach((block, n) => {
              block.scrollTop = scroll[n] ?? 0;
            });
          });
      } else line.addEventListener("toggle", showDetails, { once: true });
      list.append(line);
    } else {
      if (id) head.dataset.toolId = head.dataset.itemId = id;
      list.append(head);
    }
  }
  group.append(summary, list);
  return group;
}

function requestRow(entry: Entry) {
  const approval = entry.kind === "approval";
  const text = entry.text ?? "";
  const row = element("details", "chat-request");
  const summary = element("summary");
  const label = approval ? "승인 요청" : entry.pending ? "사용자 입력을 기다리는 중:" : "질문:";
  summary.append(
    glyph(
      approval
        ? "M12 2 4 5v7q0 6 8 10 8-4 8-10V5ZM9 12l2 2 4-4"
        : "M4 3h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7l-5 3V5a2 2 0 0 1 2-2ZM8 11h.01M12 11h.01M16 11h.01",
    ),
    element("span", entry.pending ? "request-label live" : "request-label", label),
    element("span", "clip", text),
    glyph("m9 6 6 6-6 6"),
  );
  const body = element("div", "request-body");
  markdown(body, text);
  if (entry.pending && approval) body.append(element("small", "", "원본 채팅에서 응답하세요."));
  if (entry.receipt) body.append(element("div", "answer-receipt", entry.receipt));
  row.append(summary, body);
  return row;
}

type ReplyTo = (author: "user" | "assistant", text: string, source: HTMLElement) => void;
function messageActions(
  row: HTMLElement,
  body: HTMLElement,
  entry: Entry,
  mode: Controls,
  onReply?: ReplyTo,
) {
  const text = entry.text ?? "";
  const user = entry.role === "user";
  const actions = element("div", "message-actions");
  if (mode === "hover") actions.classList.add("hover-strip");
  if (text) {
    const copy = element("button");
    copy.type = "button";
    const normal = glyph(
      "M9 8h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2",
    );
    const setCopy = (label: string, icon: SVGSVGElement) => {
      copy.setAttribute("aria-label", label);
      copy.title = label;
      copy.replaceChildren(icon);
    };
    setCopy("메시지 복사", normal);
    let timer = 0;
    copy.onmousedown = (e) => e.preventDefault();
    copy.onclick = (e) => {
      if (!e.isTrusted) return;
      if (copyText(text)) {
        setCopy("복사됨", glyph(check));
      } else {
        window.getSelection()?.selectAllChildren(body);
        setCopy("선택됨 · 복사 키 사용", normal);
      }
      clearTimeout(timer);
      timer = window.setTimeout(() => setCopy("메시지 복사", normal), 1500);
    };
    actions.append(copy);
    if (onReply && !entry.shortened) {
      const reply = element("button");
      reply.type = "button";
      reply.title = "답장";
      reply.setAttribute("aria-label", reply.title);
      reply.append(glyph(replyIcon));
      reply.onclick = (e) => {
        if (e.isTrusted) onReply(user ? "user" : "assistant", text, row);
      };
      actions.append(reply);
    }
  }
  if (!user) {
    const up = element("button");
    up.type = "button";
    up.title = "이 메시지를 맨 위로 스크롤";
    up.setAttribute("aria-label", up.title);
    up.append(glyph("M12 20V4m-7 7 7-7 7 7"));
    up.onclick = () => {
      const stream = row.parentElement;
      if (stream)
        stream.scrollTop += row.getBoundingClientRect().top - stream.getBoundingClientRect().top;
    };
    actions.append(up);
  }
  const stamp = entry.timestamp && messageTime(entry.timestamp, new Date());
  if (stamp) {
    const time = element("time", "", stamp.display);
    time.title = stamp.full;
    time.dateTime = stamp.iso;
    time.setAttribute("aria-label", stamp.full);
    if (user) time.tabIndex = 0;
    actions.append(time);
  }
  if (actions.childElementCount) row.append(actions);
}

function renderMessage(entry: Entry, mode: Controls, onReply?: ReplyTo, context?: HistoryContext) {
  const row = messageContent(entry, mode, onReply);
  if (entry.itemId) row.dataset.itemId = row.dataset.messageId = entry.itemId;
  if (entry.embeddedCalls?.length) {
    const tools = renderRun(
      entry.embeddedCalls,
      entry.embeddedCalls.some((t) => t.state === "running"),
      new Map(),
      context,
    );
    tools.classList.add("embedded");
    row.insertBefore(tools, row.querySelector(".message-actions"));
  }
  if (entry.steering)
    row.querySelector(".prompt-bubble")?.append(element("div", "steer-note", "전달 중…"));
  if (entry.shortened) {
    const button = revealDetail(context, entry, "전체 메시지 표시", (full) => {
      if (full.text === undefined) return;
      const expanded = { ...entry, text: full.text, shortened: full.partial };
      const fresh = messageContent(expanded, "none");
      const before = row.querySelector(".tool-group:not(.embedded)");
      const images = row.querySelector(".tool-images");
      row.replaceChildren(...Array.from(fresh.childNodes), button);
      if (full.detail || full.output)
        row.append(...toolDetail({ kind: "tool", detail: full.detail, output: full.output }));
      if (before) row.append(before);
      if (images) row.append(images);
      const body = row.querySelector<HTMLElement>(".prose");
      if (body && mode !== "none") messageActions(row, body, expanded, mode, onReply);
    });
    const area = row.querySelector(".prompt-bubble") ?? row;
    area.insertBefore(button, area.querySelector(":scope > .tool-group,:scope > .message-actions"));
  }
  return row;
}

function messageContent(entry: Entry, mode: Controls, onReply?: ReplyTo) {
  const text = entry.text ?? "";
  const row = element("article");
  const user = entry.kind === "message" && entry.role === "user";
  if (user || (entry.kind === "message" && entry.role === "assistant")) {
    row.className = user ? "prompt" : "reply";
    if (entry.itemId) row.dataset.messageId = entry.itemId;
    const surface = user ? element("div", "prompt-bubble") : row;
    if (user) row.append(surface);
    const quote = user ? parseReply(text) : null;
    if (quote) surface.append(replyChip(quote));
    if (entry.images?.length) surface.append(imageStrip(entry.images, entry.role));
    for (const file of entry.files ?? []) surface.append(attachmentCard(file));
    const body = element("div", "prose");
    const prose = quote?.rest ?? text;
    if (prose) {
      markdown(body, prose);
      surface.append(body);
    }
    if (user && (prose.length > 600 || prose.split("\n").length > 8)) {
      const toggle = element("button", "prompt-fold", "전체 메시지 표시");
      toggle.type = "button";
      toggle.setAttribute("aria-expanded", "false");
      body.classList.add("folded");
      requestAnimationFrame(() => {
        if (
          body.isConnected &&
          body.clientHeight &&
          body.scrollHeight <= body.clientHeight &&
          body.classList.contains("folded")
        ) {
          body.classList.remove("folded");
          toggle.remove();
        }
      });
      toggle.onclick = () => {
        const collapsed = body.classList.toggle("folded");
        toggle.textContent = collapsed ? "전체 메시지 표시" : "접기";
        toggle.setAttribute("aria-expanded", String(!collapsed));
        if (collapsed) row.scrollIntoView({ block: "nearest" });
      };
      surface.append(toggle);
    }
    if (mode !== "none") messageActions(row, body, entry, mode, onReply);
  } else if (entry.kind === "approval" || entry.kind === "question") {
    return requestRow(entry);
  } else if (entry.role === "reasoning") {
    const thought = element("details", "thought");
    const head = element("summary");
    head.append(
      glyph(
        "M12 5a4 4 0 0 0-8 1q-4 4-1 7-2 5 3 6a3 3 0 0 0 6 0V5a4 4 0 0 1 8 1q4 4 1 7 2 5-3 6a3 3 0 0 1-6 0M12 8q0 3-3 3m3 1q0 3 3 3",
      ),
      element("span", "clip", "추론"),
      glyph("m9 6 6 6-6 6"),
    );
    const content = element("div", "prose");
    markdown(content, text);
    thought.append(head, content);
    return thought;
  } else if (entry.kind === "error") {
    row.className = "system-error";
    row.append(
      glyph("M12 8v4m0 4h.01 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0"),
      element("span", "", text),
    );
  } else if (entry.role === "system" && text === "Context cleared") {
    row.className = "context-clear";
    row.setAttribute("role", "separator");
    row.textContent = "컨텍스트 지워짐";
  } else {
    row.className = "notice prose";
    markdown(row, text || entry.name || "시스템 알림");
  }
  return row;
}

type Item = { node: HTMLElement; signature: string; source: Entry[] };
const mounted = new WeakMap<HTMLElement, Item[]>();
const sessions = new WeakMap<HTMLElement, string | undefined>();

export function turnDuration(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const minutes = Math.floor(value / 60);
  const hours = Math.floor(minutes / 60);
  return (hours ? hours + "h " : "") + (minutes ? (minutes % 60) + "m " : "") + (value % 60) + "s";
}

const displayedDay = new WeakMap<HTMLElement, string>();
export function refreshElapsed(container: HTMLElement) {
  refreshAgentClocks(container);
  const now = new Date();
  const day = now.toDateString();
  if (displayedDay.get(container) !== day) {
    if (displayedDay.has(container)) {
      for (const time of container.querySelectorAll<HTMLTimeElement>(".message-actions time")) {
        const stamp = messageTime(Date.parse(time.dateTime), now);
        if (stamp) time.textContent = stamp.display;
      }
    }
    displayedDay.set(container, day);
  }
  const row = container.querySelector<HTMLElement>(".turn-elapsed");
  if (!row) return;
  const label = turnDuration((Date.now() - Number(row.dataset.start)) / 1000) + " 작업 중";
  if (row.textContent !== label) row.textContent = label;
}

export function renderTranscript(
  container: HTMLElement,
  entries: Entry[],
  options: {
    state: string;
    activeTurn?: string;
    context?: HistoryContext;
    onReply?: ReplyTo;
    truncated: boolean;
    older?: () => void;
    olderFailed?: boolean;
    unreadFrom?: number;
    startedAt?: number;
    activity?: string;
  },
): void {
  const { context } = options;
  setMarkdownContext(container, context);
  const same = sessions.get(container) === context?.scope;
  sessions.set(container, context?.scope);
  const previous = same ? (mounted.get(container) ?? []) : [];
  const openedAgents = new Set(
    same
      ? [...container.querySelectorAll<HTMLElement>(".agent-log[open]")].map((x) => x.dataset.agent)
      : [],
  );
  const openedPatches = new Set(
    same
      ? [
          ...container.querySelectorAll<HTMLElement>(
            '.file-patch:has(.patch-toggle[aria-expanded="true"])',
          ),
        ].map((x) => x.dataset.path!)
      : [],
  );
  const cache = new Map<string, HTMLElement[]>();
  const expanded = new Map<string, Disclosure>();
  for (const { signature, node, source } of previous) {
    if (node.parentElement !== container) continue;
    if (node.matches("details[open], .reply:has(> .tool-group[open])")) {
      // The first entry can slide out of the history window while the group is open.
      const lines = node.querySelectorAll<HTMLDetailsElement>(
        ".tool-group:not(.embedded) > .tool-log > *",
      );
      source.forEach(({ itemId }, n) => {
        if (!itemId) return;
        const child = lines[n];
        const scroll = child?.open
          ? Array.from(child.querySelectorAll("pre"), (block) => block.scrollTop)
          : undefined;
        expanded.set(itemId, { scroll });
      });
    }
    const list = cache.get(signature) ?? [];
    list.push(node);
    cache.set(signature, list);
  }
  const rows: Item[] = [];
  function add(signature: string, create: () => HTMLElement, source: Entry[] = []) {
    const node = cache.get(signature)?.shift() ?? create();
    rows.push({ signature, node, source });
  }
  if (options.older)
    add(options.olderFailed ? "older-retry" : "older", () => {
      const button = element(
        "button",
        "history-older",
        options.olderFailed ? "이전 대화 다시 불러오기" : "이전 대화 불러오기",
      );
      button.type = "button";
      button.onclick = () => options.older?.();
      return button;
    });
  else if (options.truncated)
    add("limit", () =>
      element("div", "notice history-note", "일부 기록은 원본 채팅에서 확인하세요."),
    );
  const working = options.state === "working";
  const { turns, controls, folds } = responseLayout(entries, options.state, options.activeTurn);
  // Keep the latest version of each edited file accessible outside folded tool logs.
  const agents = agentClusters(entries);
  const changes = new Map<number | string, { end: number; files: ChangeSet }>();
  let unreadFrom = options.unreadFrom;
  if (unreadFrom !== undefined) {
    const first = entries[unreadFrom];
    const turn = first?.turn;
    if (turn && folds.get(turn)?.has(unreadFrom)) {
      const start = entries.findIndex((e) => e.turn === turn && e.settled);
      if (start >= 0) unreadFrom = start;
    }
  }
  entries.forEach((entry, i) => {
    const key = turns[i] ?? "item-" + i;
    let group = changes.get(key);
    if (entry.changed?.length && !group) {
      group = { end: i, files: new Map() };
      changes.set(key, group);
    }
    if (!group) return;
    group.end = i;
    for (const file of entry.changed ?? []) {
      const row = group.files.get(file.path) ?? { deleted: false, edits: [] };
      row.deleted = file.deleted;
      row.edits.push(entry);
      group.files.set(file.path, row);
    }
  });
  const modeKey = (i: number) =>
    controls[i] === "none" ? "none" : "actions" + Boolean(options.onReply);
  const detailsByTurn = new Map<string, { button: HTMLButtonElement; children: HTMLElement[] }>();
  const started = options.startedAt;
  let afterPrompt = 0;
  if (working && started && Number.isFinite(started)) {
    entries.forEach((entry, i) => {
      if (entry.kind === "message" && entry.role === "user") afterPrompt = i + 1;
    });
  }
  const addElapsed = () => {
    if (!working || !started || !Number.isFinite(started) || started < 0) return;
    add("elapsed" + started, () => {
      const row = element("div", "turn-elapsed");
      row.dataset.start = String(started);
      return row;
    });
  };
  // A late child event must not split its parent's tool summary in two.
  if (
    unreadFrom !== undefined &&
    unreadFrom < entries.length &&
    ["tool", "subagent"].includes(entries[unreadFrom].kind)
  ) {
    while (
      unreadFrom > 0 &&
      turns[unreadFrom - 1] === turns[unreadFrom] &&
      ["tool", "subagent"].includes(entries[unreadFrom - 1].kind)
    )
      unreadFrom--;
  }
  for (let i = 0; i < entries.length; ) {
    if (i === unreadFrom)
      add("unread", () => {
        const line = element("div", "unread", "새 메시지");
        line.setAttribute("role", "separator");
        line.setAttribute("aria-label", "새 메시지");
        return line;
      });
    if (i === afterPrompt) addElapsed();
    const index = i;
    const entry = entries[i++];
    const status = entry.settled;
    const turn = entry.turn;
    const fold = turn ? folds.get(turn) : undefined;
    if (turn && status && fold) {
      const label =
        turnDuration(status.seconds) +
        (status.outcome === "stopped"
          ? " 후 중단됨"
          : status.outcome === "failed"
            ? " 후 실패"
            : " 작업 완료");
      add("status:" + turn + label + Boolean(fold.size), () => {
        if (!fold.size) return element("div", "turn-status", label);
        const button = element("button", "turn-status", label);
        button.type = "button";
        button.setAttribute("aria-label", "턴 세부 정보 전환");
        button.setAttribute("aria-expanded", "false");
        button.append(glyph("m9 6 6 6-6 6"));
        return button;
      });
      const button = rows[rows.length - 1].node;
      if (button instanceof HTMLButtonElement) {
        const children: HTMLElement[] = [];
        detailsByTurn.set(turn, { button, children });
        button.onclick = () => {
          const open = button.getAttribute("aria-expanded") !== "true";
          button.setAttribute("aria-expanded", String(open));
          for (const child of children) child.hidden = !open;
        };
      }
    }
    const start = rows.length;
    const lead =
      entry.kind === "message" &&
      entry.role === "assistant" &&
      entries[i]?.kind === "tool" &&
      turns[index] !== undefined &&
      turns[i] === turns[index] &&
      unreadFrom !== i;
    if (entry.kind === "tool" || lead) {
      const run = lead ? [entries[i++]] : [entry];
      while (i !== unreadFrom && i < entries.length && turns[i] === turns[index]) {
        const next = entries[i];
        if (next.kind === "tool") run.push(next);
        else if (next.kind !== "subagent") break;
        i++;
      }
      const live = i === entries.length && options.state === "working";
      const signature =
        (live ? "live" : "settled") +
        JSON.stringify(run) +
        (lead ? modeKey(index) + JSON.stringify(entry) : "");
      const images = [
        ...new Map(run.flatMap((e) => e.images ?? []).map((ref) => [ref.key, ref])).values(),
      ];
      add(
        signature,
        () => {
          const group = renderRun(run, live, expanded, context);
          if (!entry.itemId) {
            const old = previous[rows.length]?.node;
            if (
              old?.parentElement === container &&
              old.matches(".tool-group[open], .reply:has(> .tool-group[open])")
            )
              group.open = true;
          }
          if (!lead) return group;
          const message = renderMessage(entry, controls[index], options.onReply, context);
          const actions = message.querySelector(".message-actions");
          message.insertBefore(group, actions);
          if (images.length) message.insertBefore(imageStrip(images, "tool"), actions);
          return message;
        },
        run,
      );
      if (!lead && images.length)
        add("images:" + JSON.stringify(images), () => imageStrip(images, "tool"));
    } else if (entry.kind !== "subagent") {
      const next = entries[i];
      const continues =
        controls[index] === "none" &&
        turns[index] !== undefined &&
        turns[index] === turns[i] &&
        (entry.role === "assistant" || entry.role === "reasoning") &&
        (next?.kind === "tool" || next?.role === "assistant" || next?.role === "reasoning");
      add(
        modeKey(index) + JSON.stringify(entry),
        () => {
          const message = renderMessage(entry, controls[index], options.onReply, context);
          if (message instanceof HTMLDetailsElement && entry.itemId && expanded.has(entry.itemId))
            message.open = true;
          return message;
        },
        [entry],
      );
      rows[rows.length - 1].node.classList.toggle("continues", continues);
    }
    const details = turn && fold?.has(index) ? detailsByTurn.get(turn) : undefined;
    if (controls[index] !== "none")
      rows[start].node
        .querySelector(".message-actions")
        ?.classList.toggle("hover-strip", controls[index] === "hover");
    for (let n = start; n < rows.length; n++) {
      const node = rows[n].node;
      node.hidden = !!details && details.button.getAttribute("aria-expanded") !== "true";
      details?.children.push(node);
    }
    for (let n = index; n < i; n++) {
      for (const members of agents.get(n) ?? []) {
        add(
          "agent:" + JSON.stringify(members),
          () => agentCluster(members, openedAgents, context),
          members.flatMap((group) => group.rows),
        );
      }
    }
    const updated = changes.get(turns[i - 1] ?? "item-" + (i - 1));
    if (updated && updated.end === i - 1)
      add("changed:" + changeSignature(updated.files), () =>
        changedRows(updated.files, context, openedPatches),
      );
  }
  if (afterPrompt === entries.length) addElapsed();
  if (working && !entries.some((entry) => entry.pending)) {
    const label = options.activity?.trim() || "작업 중…";
    add("progress:" + label, () => {
      const row = element("div", "working");
      row.setAttribute("role", "status");
      const spin = element("span", "working-spinner");
      spin.setAttribute("aria-hidden", "true");
      spin.append(
        glyph("M21 12a9 9 0 1 1-6.219-8.56"),
        glyph(
          "M5 22h14M5 2h14M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2",
        ),
      );
      row.append(spin, element("span", "clip", label));
      return row;
    });
  } else if (!entries.length && !options.truncated) {
    add("empty", () => element("div", "notice history-note", "아직 대화가 없습니다."));
  }
  // Reuse untouched nodes to keep text selections, expanded tools and copied snippets intact.
  if (
    rows.length === container.childElementCount &&
    rows.every((row, i) => row.node === container.children[i])
  )
    return refreshElapsed(container);
  const keep = new Set(rows.map((row) => row.node));
  for (const child of Array.from(container.childNodes)) {
    if (!(child instanceof HTMLElement) || !keep.has(child)) child.remove();
  }
  rows.forEach(({ node }, i) => {
    const position = container.childNodes[i];
    if (node !== position) container.insertBefore(node, position ?? null);
  });
  mounted.set(container, rows);
  refreshElapsed(container);
}

export const transcriptCss =
  transcriptDetailCss +
  `
 .transcript {
  --step: calc(var(--chat-ui-size,14px) / 3.5);
  --message-action-size: calc(var(--step)*6);
  --secondary-size: min(var(--chat-size),calc(var(--step)*3));
  --paper: var(--chat-canvas,light-dark(var(--bg),color-mix(in srgb,var(--fg) 5%,var(--bg))));
  --text: var(--chat-foreground,color-mix(in srgb,var(--fg) 88%,var(--paper)));
  --strong: var(--chat-foreground-strong,color-mix(in srgb,var(--fg) 98%,var(--paper)));
  --quiet: var(--chat-foreground-faint,var(--orca-chat-muted-foreground,light-dark(var(--muted),color-mix(in srgb,var(--muted) 83%,var(--paper)))));
  --code-line: color-mix(in srgb,var(--fg) 7%,transparent);
  --code-bg: var(--orca-chat-code-block,light-dark(color-mix(in srgb,var(--fg) 2%,var(--paper)),color-mix(in srgb,var(--fg) 3.5%,transparent)));
  font-family:var(--chat-font,inherit);font-size:var(--chat-size,13px);line-height:var(--chat-line,1.5385);letter-spacing:0;-webkit-font-smoothing:antialiased;
  color:var(--text);background:var(--paper);overflow-wrap:anywhere;user-select:text;-webkit-user-select:text;
}
.transcript > *{margin:0;min-width:0}
.transcript .history-older{display:flex;margin:0 auto;font-size:var(--secondary-size);color:var(--quiet)}
.transcript > *+*{margin-top:calc(var(--step)*4)}
.transcript > :is(.turn-elapsed,.turn-status)+:is(.tool-group,.thought),.transcript > .continues:not([hidden])+:is(.reply,.tool-group,.thought){margin-top:calc(var(--step)*2)}
.transcript :is(.prompt,.reply){position:relative}
.transcript .reply{display:flow-root;line-height:1.625}
.transcript .reply > :is(.tool-group,.tool-images){margin-top:calc(var(--step)*2)}
.transcript .prompt{display:flex;flex-direction:column;align-items:flex-end;gap:calc(var(--step)*.5)}
.transcript .prompt-bubble{
  background:var(--orca-chat-user-message,var(--orca-chat-user-surface,light-dark(color-mix(in srgb,var(--fg) 4%,var(--paper)),color-mix(in srgb,var(--fg) 7%,var(--paper)))));
  color:var(--strong);border:1px solid light-dark(var(--code-line),color-mix(in srgb,var(--fg) 6%,transparent));
  border-radius:14px;padding:calc(var(--step)*2.5) calc(var(--step)*3.5);width:fit-content;max-width:80%;box-sizing:border-box;margin-inline-start:auto
}
.transcript .prose{line-height:var(--chat-prose-line-height,var(--chat-line))}
.transcript :is(.prose,.request-body) :is(p,blockquote,li){white-space:normal}
.transcript :is(.prose,.request-body) p.plain-block{white-space:pre-wrap}
.transcript :is(p,ul,ol){margin:calc(var(--step)*2.5) 0}
.transcript :is(h1,h2,h3,h4,h5,h6){font-weight:600;line-height:inherit;font-size:inherit;margin:calc(var(--step)*3) 0 var(--step)}
.transcript :is(h1,h2,h3){line-height:1.25;margin-bottom:calc(var(--step)*2)}
.transcript :is(h1,h2){font-size:1.1428571429em;margin-top:calc(var(--step)*4)}
.transcript h1{font-size:1.2857142857em}.transcript h3{font-size:1.0714285714em}.transcript :is(b,strong){color:var(--orca-chat-bold-foreground,inherit);font-weight:600}
.transcript :is(p,h1,h2,h3,h4,h5,h6):first-child{margin-top:0}
.transcript p:last-child{margin-bottom:0}
.transcript :is(ul,ol){padding:0;margin-inline-start:calc(var(--step)*5)}
.transcript li:not(:last-child){margin-bottom:calc(var(--step)*.75)}
.transcript blockquote{margin:calc(var(--step)*3) 0;padding-inline-start:calc(var(--step)*3);border-inline-start:2px solid color-mix(in srgb,var(--line) 70%,transparent);color:var(--quiet)}
.transcript hr{border:0;border-top:1px solid var(--line);margin:calc(var(--step)*4) 0}
.transcript .prompt .folded{max-height:calc(var(--step)*44);overflow:hidden;mask-image:linear-gradient(black calc(100% - 28px),transparent)}
.transcript .prompt-fold{display:flex;margin:4px -6px -4px auto;font-size:var(--secondary-size)}
.transcript .message-actions{display:flex;align-items:center;gap:var(--step);width:fit-content;max-width:100%;user-select:none;color:var(--quiet)}
.transcript .reply .message-actions{margin-left:calc(var(--step)*-1.25);height:calc(var(--step)*5)}
.transcript .message-actions button{flex:none;color:var(--quiet);width:var(--message-action-size);height:var(--message-action-size);padding:0}
.transcript .message-actions time{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--secondary-size);line-height:1.333333;font-variant-numeric:tabular-nums}
@media (hover:hover){
  .transcript :is(.reply,.prompt)>.hover-strip{position:absolute;inset:100% 0 auto;width:auto;max-width:none;height:calc(var(--step)*4);opacity:0;pointer-events:none;transition:opacity .15s}
  .transcript .prompt>.hover-strip{justify-content:flex-end;padding-top:calc(var(--step)*2)}
  .transcript :is(.reply,.prompt):is(:hover,:has(:focus-visible))>.hover-strip{opacity:1;pointer-events:auto;z-index:10}
  .transcript .reply:has(>.hover-strip)+.unread{margin-top:calc(var(--step)*6)}
  .transcript .prompt:has(>.hover-strip)+.unread{margin-top:calc(var(--step)*7)}
}
@media(prefers-reduced-motion:reduce){.transcript .hover-strip{transition:none}}
.transcript button.md-link{display:inline;padding:0;white-space:normal;word-break:normal;overflow-wrap:anywhere;text-align:inherit;vertical-align:baseline;color:var(--orca-chat-link,light-dark(#205fa5,#8abafa));font:inherit;text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 40%,transparent);text-underline-offset:.25em}
.transcript button.md-file{color:var(--chat-link,var(--orca-chat-link,light-dark(#094d9c,#8abafa)));user-select:text;border-radius:3px}
.transcript button.md-file svg{vertical-align:-.12em;width:1em;height:1em;margin-inline-end:.18em}
.transcript button.md-file:hover{text-decoration-color:currentColor}
.transcript button.md-file:focus-visible{outline-offset:2px}
.transcript button[data-file-href][aria-busy]{cursor:progress}
.transcript .changed-files{font-size:var(--secondary-size);color:var(--quiet);min-width:0}
.transcript .changed-title{margin-bottom:var(--step);font-weight:500}
.transcript .file-row{display:flex;align-items:center;justify-content:flex-start;gap:calc(var(--step)*1.5);min-height:calc(var(--step)*6);padding:0 var(--step);min-width:0;width:100%;color:var(--text);font:var(--secondary-size)/1.5 var(--code-font)}
.transcript .file-row svg{width:calc(var(--step)*3.5);height:calc(var(--step)*3.5);color:var(--quiet)}
.transcript .file-badge{width:20px;height:20px;flex:none;display:grid;place-items:center;border-radius:4px;background:var(--code-bg)}
.transcript .file-type{margin-left:auto;color:var(--quiet)}
.transcript .file-row .file-name{flex:0 1 auto}
.transcript .file-directory{flex:1 3 0;text-align:left;color:var(--quiet);direction:rtl;unicode-bidi:plaintext}
.transcript .file-type{font-family:var(--chat-font)}
.transcript ::selection{background:var(--orca-chat-selection,color-mix(in srgb,var(--orca-chat-link,light-dark(#3280cc,#73b6ff)) 28%,var(--bg)));color:var(--fg)}
.transcript .syntax-comment{color:var(--muted);font-style:italic}
.transcript .syntax-key{color:light-dark(#9a2452,#fca0bb)}
.transcript .syntax-string{color:light-dark(#0f6358,#92d4b8)}
.transcript .syntax-name{color:light-dark(#6241a1,#c7a9fc)}
.transcript .syntax-number{color:light-dark(#1a5ea9,#92c5ff)}
.transcript .md-block,.transcript .md-table{margin-block:calc(var(--step)*3);border-radius:10px;border:1px solid var(--code-line);min-width:0;overflow:auto}
.transcript .md-block{background:var(--code-bg)}
.transcript .md-bar{display:flex;gap:6px;padding:4px 8px 2px 12px;font:inherit;font-size:.923em;align-items:center;justify-content:space-between;color:var(--muted)}
.transcript .md-bar button{flex:none;border:0;border-radius:5px;color:inherit;background:none;font:inherit;cursor:pointer;padding:2px 5px}
.transcript .md-bar button:hover{color:var(--fg);background:color-mix(in srgb,var(--fg) 5%,transparent)}
.transcript :is(summary,button):focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.transcript :is(code,pre){font-family:var(--code-font,ui-monospace);font-size:var(--code-size,12px)}
.transcript :not(pre)>code{padding:1px 5px;border:1px solid var(--orca-chat-inline-code-border,light-dark(color-mix(in srgb,var(--fg) 9%,transparent),color-mix(in srgb,var(--fg) 8%,transparent)));border-radius:6px;background:var(--orca-chat-inline-code,light-dark(color-mix(in srgb,var(--fg) 4%,var(--paper)),color-mix(in srgb,var(--fg) 6%,transparent)));color:var(--orca-chat-inline-code-foreground,color-mix(in srgb,var(--fg) 85%,var(--paper)))}
.transcript pre{padding:2px 14px 12px;line-height:1.333333;margin:0;overflow:auto;white-space:pre;tab-size:2}
.transcript table{border-collapse:separate;border-spacing:0;width:100%;font-size:.928571em;line-height:1.5;text-align:start}
.transcript :is(td,th){text-align:start;padding:6px 10px;border-inline-end:1px solid var(--line);border-bottom:1px solid var(--line);min-width:calc(var(--step)*18)}
.transcript th{background:var(--hover);font-weight:600}
.transcript tr > :last-child{border-inline-end:0}
.transcript tbody tr:last-child td{border-bottom:0}
.transcript :is(.notice,.tool-group,.thought,.chat-request,.context-clear){color:var(--quiet)}
.transcript .answer-receipt{font-size:12px;color:var(--quiet);padding-left:9px;border-left:2px solid var(--line);margin:5px 0;white-space:pre-wrap}
.transcript .history-note{text-align:center;font-size:var(--secondary-size)}
.transcript small{display:block;font-size:var(--secondary-size);color:var(--quiet);margin-top:var(--step)}
.transcript .system-error{display:flex;align-items:flex-start;gap:calc(var(--step)*2);white-space:pre-wrap;border:1px solid var(--line);background:color-mix(in oklab,var(--orca-muted,var(--hover)) 20%,transparent);border-radius:8px;padding:calc(var(--step)*3);color:var(--danger)}
.transcript .system-error > span{min-width:0;flex:1}
.transcript .context-clear{display:flex;align-items:center;gap:calc(var(--step)*3);padding-block:calc(var(--step)*2);font-size:var(--secondary-size);line-height:1.333333}
.transcript .context-clear:before,.transcript .context-clear:after{content:"";height:1px;flex:1;background:var(--line)}
.transcript .unread{display:flex;align-items:center;gap:12px;margin:16px 0;pointer-events:none;font-size:.846em;font-weight:600;letter-spacing:.05em;color:var(--orca-chat-unread,light-dark(#205fa5,#8abafa))}
.transcript .unread:after{content:"";height:1px;flex:1;background:currentColor;opacity:.5}
.transcript svg{flex:none;width:calc(var(--step)*3.5);height:calc(var(--step)*3.5);fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.transcript .system-error svg,.transcript .working svg{width:calc(var(--step)*4);height:calc(var(--step)*4)}
.transcript .system-error svg{margin-top:calc(var(--step)*.5)}
.transcript summary,.transcript .tool-line,.transcript .working{display:flex;align-items:center;min-height:calc(var(--step)*6);gap:calc(var(--step)*1.5);border-radius:8px;line-height:1.625}
.transcript summary{padding-block:calc(var(--step)*.5);cursor:pointer}
.transcript summary::-webkit-details-marker{display:none}
.transcript .tool-group > summary{align-items:flex-start}
.transcript .tool-group > summary svg{margin-top:calc((1lh - var(--step)*3.5)/2)}
.transcript .tool-group > summary .tool-done{width:calc(var(--step)*3);height:calc(var(--step)*3);margin-top:calc((1lh - var(--step)*3)/2)}
.transcript .tool-title{min-width:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.transcript .live .tool-title{flex-shrink:0;color:var(--text);max-width:72%}
.transcript summary:hover :is(.tool-title,.tool-count),.transcript .tool-line:hover,.transcript .thought summary:hover,.transcript .chat-request .clip,.transcript .request-body,.transcript .tool-target{color:var(--text)}
.transcript :is(.tool-count,.tool-latest,.tool-state){font-size:var(--secondary-size);line-height:calc(var(--chat-size)*1.625);white-space:nowrap}
.transcript .tool-count,.transcript .tool-state{flex:none;font-variant-numeric:tabular-nums}
.transcript .tool-latest{min-width:0;overflow:hidden;text-overflow:ellipsis}
.transcript .tool-log{margin:calc(var(--step)*.5) 0 0 calc(var(--step)*1.75);padding-inline-start:calc(var(--step)*3.25);border-inline-start:1px solid var(--code-line)}
.transcript .tool-line{min-height:calc(var(--step)*6.5);padding:0;line-height:var(--chat-line)}
.transcript .tool-state,.transcript .tool-entry > summary svg:last-child{margin-left:auto}
.transcript .tool-entry .tool-state+svg:last-child{margin-left:0}
.transcript .tool-failed svg:first-child{color:color-mix(in srgb,var(--danger) 70%,transparent)}
.transcript .tool-failed .tool-state{color:var(--danger)}
.transcript .tool-detail{padding:calc(var(--step)*2);margin:var(--step) 0 var(--step) calc(var(--step)*5);max-height:calc(var(--step)*64);overflow:auto;border-radius:10px;border:1px solid var(--code-line);color:var(--text);background:var(--code-bg);white-space:pre-wrap;overflow-wrap:anywhere;scrollbar-width:thin}
.transcript :is(.thought,.chat-request) > summary svg:last-child{opacity:0}
.transcript :is(.thought,.chat-request) > summary:is(:hover,:focus-visible) svg:last-child{opacity:1}
.transcript :is(.thought,.chat-request,.tool-entry)[open] > summary svg:last-child{opacity:1;transform:rotate(90deg)}
.transcript .chat-request[open] summary .clip{display:none}
.transcript .request-label{flex-shrink:0;max-width:80%}
.transcript .request-body,.transcript .thought .prose{padding-inline-start:calc(var(--step)*5.5);max-height:calc(var(--step)*80);overflow:auto;scrollbar-width:thin}
.transcript .thought .prose{margin-top:var(--step)}
.transcript :is(.turn-elapsed,.turn-status){display:flex;align-items:center;min-height:calc(var(--step)*6);font-variant-numeric:tabular-nums;color:var(--quiet)}
.transcript .turn-status{width:100%;padding:0;gap:var(--step);justify-content:flex-start}
.transcript button.turn-status:enabled:hover{color:var(--strong);background:transparent}
.transcript .turn-status[aria-expanded=true] svg{transform:rotate(90deg)}
.transcript .working-spinner{display:inline-flex;flex:none;color:var(--quiet)}
.transcript .working-spinner svg:first-child{display:none}
@keyframes grid-chat-pulse{0%,100%{opacity:1}50%{opacity:.5}}
@keyframes grid-chat-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:no-preference){
  .transcript .working-spinner svg:first-child{display:block}
  .transcript .working-spinner svg:last-child{display:none}
  .transcript .live .tool-title,.transcript .request-label.live{animation:grid-chat-pulse 2s cubic-bezier(.4,0,.6,1) infinite}
  .transcript .working-spinner{animation:grid-chat-spin 1s steps(12) infinite}
}
`;
