import { workerBreakdown } from "./agent-counts";
import { glyph } from "./glyph";
import { element } from "./markdown";

export type WorkerItem = {
  key: string;
  label: string;
  kind: "agent" | "task";
  state:
    | "working"
    | "monitoring"
    | "waiting"
    | "blocked"
    | "idle"
    | "completed"
    | "stopped"
    | "failed"
    | "unverifiable";
  membership?: "live" | "settled";
  detail?: string;
  changedAt?: number;
  order?: number;
  startedAt?: number;
  settledAt?: number;
};

const status = {
  working: "실행 중",
  monitoring: "실행 중",
  waiting: "코디네이터 대기 중",
  blocked: "코디네이터 대기 중",
  idle: "유휴",
  completed: "완료",
  stopped: "예기치 않게 중지됨",
  failed: "실패",
  unverifiable: "상태를 확인할 수 없음",
};
function priority(w: WorkerItem) {
  if (w.state === "failed" || w.state === "stopped") return 0;
  if (w.membership === "settled") return 3;
  if (w.state === "working" || w.state === "monitoring") return 1;
  if (w.state === "waiting" || w.state === "blocked" || w.state === "unverifiable") return 2;
  return 3;
}

export function workerLabel(workers: WorkerItem[]) {
  const agents = workers.filter((w) => w.kind === "agent").length;
  const tasks = workers.length - agents;
  const failed = workers.filter((w) => priority(w) === 0).length;
  const running = workers.filter((w) => priority(w) === 1).length;
  if (!workers.length) return "";
  if (failed === workers.length) return failed + "개 실패";
  if (!failed && !tasks && running) return running + "개 실행 중";
  return [
    failed && "확인 필요 " + failed + "개",
    agents && "서브에이전트 " + agents + "개",
    tasks && (agents ? "명령 " : "백그라운드 명령 ") + tasks + "개",
  ]
    .filter(Boolean)
    .join(" · ");
}

function changedAt(w: WorkerItem) {
  return w.changedAt ?? w.settledAt ?? w.startedAt;
}

export function compareWorkers(a: WorkerItem, b: WorkerItem) {
  if (a.kind !== b.kind) return a.kind === "agent" ? -1 : 1;
  return (
    priority(a) - priority(b) ||
    (changedAt(b) ?? 0) - (changedAt(a) ?? 0) ||
    (a.order ?? Infinity) - (b.order ?? Infinity) ||
    (a.key === b.key ? 0 : a.key < b.key ? -1 : 1)
  );
}

export function workerTime(at: number, now = Date.now()) {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return "지금";
  if (minutes < 60) return minutes + "분";
  if (minutes < 1440) return Math.floor(minutes / 60) + "시간";
  return Math.floor(minutes / 1440) + "일";
}

export function refreshWorkerClocks(container: HTMLElement) {
  for (const clock of container.querySelectorAll<HTMLElement>(".worker-clock[data-at]")) {
    const text = workerTime(Number(clock.dataset.at));
    if (clock.textContent !== text) clock.textContent = text;
  }
}

let dockId = 0;
export function createWorkerDock(stream: HTMLElement) {
  const node = element("div", "worker-dock");
  const pill = element("button");
  const mark = element("span", "worker-mark");
  const title = element("span", "clip");
  const card = element("div", "worker-list");
  let scope: string | undefined;
  let workers: WorkerItem[] = [];
  let drawn = "";
  const breakdown = element("div", "worker-breakdown");
  const list = element("div", "worker-rows");

  node.hidden = true;
  node.dataset.workerDockFloat = "";
  pill.type = "button";
  pill.dataset.workerDockPill = "";
  pill.setAttribute("aria-expanded", "false");
  mark.setAttribute("aria-hidden", "true");
  const dots = element("span", "worker-dots");
  for (let i = 0; i < 9; i++) {
    const dot = element("span");
    dot.style.animationDelay = ((Math.floor(i / 3) + (i % 3)) * 2000) / 7.5 + "ms";
    dots.append(dot);
  }
  mark.append(dots, glyph("M5 6l6 6-6 6m8 0h7", "worker-terminal"));
  title.dataset.workerDockPillTitle = "";
  pill.append(mark, title, glyph("m6 15 6-6 6 6", "worker-arrow"));
  card.id = "worker-list-" + ++dockId;
  card.dataset.workerDockPanel = "";
  card.setAttribute("role", "region");
  card.hidden = true;
  pill.setAttribute("aria-controls", card.id);
  card.append(breakdown, list);
  node.append(pill, card);

  function findAgent(key: string) {
    return stream.querySelector<HTMLDetailsElement>(
      'details.agent-log[data-agent="' + CSS.escape(key) + '"]',
    );
  }
  function reveal(key: string) {
    const target = findAgent(key);
    if (!target) return;
    close();
    let box: HTMLDetailsElement | null = target;
    while (box) {
      box.open = true;
      box = box.parentElement?.closest("details") ?? null;
    }
    target.querySelector("summary")?.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center", inline: "nearest" });
  }
  function draw() {
    // Avoid replacing a user's selection on every text chunk.
    const targets = new Set(
      [...stream.querySelectorAll<HTMLElement>("details.agent-log[data-agent]")].map(
        (e) => e.dataset.agent,
      ),
    );
    const signature = JSON.stringify(
      workers.map((w) => [
        w.key,
        w.label,
        w.state,
        w.kind,
        w.detail,
        w.membership,
        changedAt(w),
        targets.has(w.key),
      ]),
    );
    if (drawn === signature) return;
    drawn = signature;
    const selected = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.workerDockRow
      : undefined;
    const scroll = list.scrollTop;
    const mixed = workers.some((w) => w.kind === "agent") && workers.some((w) => w.kind === "task");
    const rows: HTMLElement[] = [];
    let group: WorkerItem["kind"] | undefined;
    for (const worker of workers) {
      const kind = worker.kind === "agent" ? "서브에이전트" : "백그라운드 명령";
      if (mixed && group !== worker.kind) {
        const heading = element("div", "worker-heading", kind);
        heading.dataset.workerDockGroupLabel = "";
        rows.push(heading);
        group = worker.kind;
      }
      const row = element("button", "worker-row");
      row.type = "button";
      row.dataset.workerDockRow = worker.key;
      row.dataset.state = worker.state;
      row.dataset.kind = worker.kind;
      const running = priority(worker) === 1;
      const state = status[worker.state];
      const indicator = element("span", "worker-indicator");
      indicator.setAttribute("aria-hidden", "true");
      indicator.dataset.level = ["failed", "running", "waiting", "done"][priority(worker)];
      row.append(indicator, element("span", "worker-name clip", worker.label));
      if (!running) row.append(element("span", "worker-state clip", state));
      const at = changedAt(worker);
      if (at !== undefined && Number.isFinite(new Date(at).getTime())) {
        const time = element("time", "worker-clock", workerTime(at));
        time.dataset.at = String(at);
        time.title = new Date(at).toLocaleString("ko-KR");
        row.append(time);
      }
      row.title = [worker.label, state, worker.detail].filter(Boolean).join("\n");
      row.setAttribute(
        "aria-label",
        [mixed && kind, worker.label, state, worker.detail].filter(Boolean).join(" · "),
      );
      row.disabled = worker.kind !== "agent" || !targets.has(worker.key);
      row.onclick = () => reveal(worker.key);
      rows.push(row);
    }
    list.replaceChildren(...rows);
    list.scrollTop = scroll;
    if (selected) {
      const active = rows.find(
        (r) => r.dataset.workerDockRow === selected && r.matches("button:enabled"),
      );
      (active ?? pill).focus({ preventScroll: true });
    }
  }
  function outside(event: Event) {
    if (event.target instanceof Node && !node.contains(event.target)) close();
  }
  function close() {
    card.hidden = true;
    drawn = "";
    list.replaceChildren();
    list.scrollTop = 0;
    pill.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("focusin", outside, true);
  }
  function open() {
    draw();
    card.hidden = false;
    pill.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
  }
  pill.onclick = () => (card.hidden ? open() : close());
  node.onkeydown = (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key === "Escape" && !card.hidden) {
      close();
      pill.focus();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (card.hidden) open();
      const options = [...card.querySelectorAll<HTMLButtonElement>("button:enabled"), pill];
      const index = options.indexOf(document.activeElement as HTMLButtonElement);
      const next = index + (event.key === "ArrowUp" ? -1 : 1);
      options[(next + options.length) % options.length].focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  function update(next: WorkerItem[], nextScope?: string) {
    if (scope !== nextScope || !next.length) close();
    scope = nextScope;
    workers = [...next].sort(compareWorkers);
    node.hidden = !workers.length;
    if (!workers.length) {
      title.textContent = "";
      pill.removeAttribute("aria-label");
      pill.removeAttribute("title");
      breakdown.textContent = "";
      return;
    }
    const first = workers.reduce((best, row) => (priority(row) < priority(best) ? row : best));
    title.textContent = workerLabel(workers);
    mark.dataset.state = ["failed", "working", "waiting", "completed"][priority(first)];
    const agents = workers.some((w) => w.kind === "agent");
    const tasks = workers.some((w) => w.kind === "task");
    const region = agents
      ? tasks
        ? "서브에이전트 및 백그라운드 명령"
        : "서브에이전트"
      : "백그라운드 명령";
    mark.classList.toggle("commands-only", !agents);
    const counts = workerBreakdown(workers);
    breakdown.hidden = workers.every((w) => priority(w) === 1);
    breakdown.textContent = counts;
    card.setAttribute("aria-label", region);
    card.setAttribute("aria-description", counts);
    pill.setAttribute("aria-label", title.textContent + ", 최근: " + first.label);
    pill.title = counts;
    if (!card.hidden) draw();
  }
  return { node, update, dispose: close };
}

export const workerDockCss = `
.worker-dock{pointer-events:none;position:absolute;inset:6px 8px 0;display:flex;flex-direction:column-reverse;align-items:center;gap:8px;z-index:2;font-size:12px;line-height:16px}
.worker-dock :is([data-worker-dock-pill],.worker-list){pointer-events:auto;background:light-dark(var(--chat-canvas),color-mix(in srgb,var(--fg) 4%,var(--chat-canvas)));border:1px solid var(--line);border-radius:12px;box-shadow:0 1px 3px #0001,0 1px 2px #0001}
.worker-dock [data-worker-dock-pill]{max-width:100%;min-height:26px;padding:0 10px 0 12px;gap:8px}
.worker-dock [data-worker-dock-pill][aria-expanded=true]{background:var(--hover)}
.worker-dock .worker-arrow{width:12px;height:12px;color:var(--muted)}
.worker-dock [aria-expanded=true] .worker-arrow{transform:rotate(180deg)}
.worker-dock .worker-mark{display:grid;place-items:center;width:12px;height:12px;flex:none}
.worker-dock .worker-dots{display:grid;grid-template-columns:repeat(3,2px);gap:1px;color:var(--orca-agent-working,#c45100)}
.worker-dock .worker-dots>span{background:currentColor;border-radius:1px;height:2px}
@media(prefers-reduced-motion:no-preference){.worker-dock .worker-dots>span{animation:worker-dock-wave 2s ease-in-out both infinite}.worker-dock .worker-arrow{transition:transform .15s}}
@keyframes worker-dock-wave{0%,60%,100%{opacity:.3}25%{opacity:.9}}
.worker-dock .worker-mark:not([data-state=working])>*,.worker-dock .worker-mark:not(.commands-only) .worker-terminal,.worker-dock .commands-only .worker-dots{display:none}
.worker-dock .worker-terminal{width:12px;height:12px;color:var(--orca-agent-working,#c45100)}
.worker-dock .worker-mark:not([data-state=working])::before,.worker-dock .worker-indicator{content:"";width:8px;height:8px;border-radius:50%;background:var(--muted)}
.worker-dock .worker-mark[data-state=waiting]::before,.worker-dock .worker-indicator[data-level=waiting]{background:transparent;border:1.5px solid var(--muted)}
.worker-dock .worker-mark[data-state=completed]::before,.worker-dock .worker-indicator[data-level=done]{background:var(--success)}
.worker-dock .worker-mark[data-state=failed]::before,.worker-dock .worker-indicator[data-level=failed]{background:var(--danger)}
.worker-dock .worker-list{display:flex;flex-direction:column;width:min(100%,36.25rem);max-height:312px;min-height:0;overflow:hidden;padding:6px;box-shadow:0 5px 24px #0002}
.worker-dock .worker-breakdown{padding:5px 8px 7px;border-bottom:1px solid var(--line);line-height:17px;text-wrap:pretty;color:var(--muted);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.worker-dock .worker-rows{overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;min-height:0}
.worker-dock .worker-heading{padding:4px 8px 4px 32px;color:var(--muted)}
.worker-dock .worker-heading:not(:first-child){border-top:1px solid var(--line);padding-top:8px;margin-top:4px}
.worker-dock .worker-row{width:100%;display:grid;grid-template-columns:12px minmax(0,1fr) auto;gap:0 10px;text-align:left;padding:6px 8px 6px 10px;align-items:center}
.worker-dock .worker-row:has(.worker-state){padding-block:8px}
.worker-dock .worker-row:disabled{opacity:1;cursor:default}
.worker-dock .worker-indicator{justify-self:center}
.worker-dock .worker-indicator[data-level=running]{width:10px;height:10px;color:var(--orca-agent-working,#c45100);background:none;border:1.5px solid color-mix(in srgb,currentColor 23%,transparent);border-right-color:currentColor}
@media(prefers-reduced-motion:no-preference){.worker-dock .worker-indicator[data-level=running]{animation:worker-spin 1s linear infinite}}
@keyframes worker-spin{to{transform:rotate(360deg)}}
.worker-dock .worker-name{font-size:13px;line-height:20px;font-weight:500}
.worker-dock .worker-row[data-kind=task] .worker-name{font:12px/20px var(--code-font)}
.worker-dock .worker-clock,.worker-dock .worker-state{font-size:11px;color:var(--muted);line-height:16px}
.worker-dock .worker-state{grid-row:2;grid-column:2/-1}
.worker-dock .worker-clock{grid-row:1;grid-column:3;font-variant-numeric:tabular-nums}
.worker-dock .worker-row[data-state=failed] .worker-state,.worker-dock .worker-row[data-state=stopped] .worker-state{color:var(--danger)}
.body:has(>.worker-dock:not([hidden]))>.latest{bottom:36px}
.body:has(>.worker-dock:not([hidden]))>.transcript{padding-bottom:calc(var(--step)*8 + 26px)}
`;
