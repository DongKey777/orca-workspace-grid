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
  stopped: "중지됨",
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
  mark.append(dots);
  title.dataset.workerDockPillTitle = "";
  pill.append(mark, title, glyph("m6 15 6-6 6 6", "worker-arrow"));
  card.id = "worker-list-" + ++dockId;
  card.dataset.workerDockPanel = "";
  card.setAttribute("role", "region");
  card.hidden = true;
  pill.setAttribute("aria-controls", card.id);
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
    // Keep focus and pointer targets stable while unrelated transcript text streams.
    const signature = JSON.stringify(
      workers.map(({ key, label, state, kind, detail }) => [
        key,
        label,
        state,
        kind,
        detail,
        kind === "agent" && !!findAgent(key),
      ]),
    );
    if (drawn === signature) return;
    drawn = signature;
    const selected = card.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.workerDockRow
      : undefined;
    const rows = workers.map((worker) => {
      const row = element("button", "worker-row");
      row.type = "button";
      row.dataset.workerDockRow = worker.key;
      row.dataset.state = worker.state;
      const label = element("span", "clip", worker.label);
      const icon =
        worker.kind === "agent"
          ? "M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM8 4h4v4M9 13v2m6-2v2M2 14h2m16 0h2"
          : "M3 4h18v16H3z M7 9l3 3-3 3 M13 15h4";
      row.append(glyph(icon), label, element("span", "worker-state", status[worker.state]));
      if (worker.detail) row.append(element("span", "worker-detail clip", worker.detail));
      row.title = [worker.label, worker.detail].filter(Boolean).join("\n");
      row.disabled = worker.kind !== "agent" || !findAgent(worker.key);
      row.onclick = () => reveal(worker.key);
      return row;
    });
    card.replaceChildren(...rows);
    if (selected) {
      const active = rows.find((r) => r.dataset.workerDockRow === selected && !r.disabled);
      (active ?? pill).focus();
    }
  }
  function outside(event: Event) {
    if (event.target instanceof Node && !node.contains(event.target)) close();
  }
  function close() {
    card.hidden = true;
    drawn = "";
    card.replaceChildren();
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
    workers = [...next].sort(
      (a, b) =>
        priority(a) - priority(b) ||
        (b.settledAt ?? b.startedAt ?? 0) - (a.settledAt ?? a.startedAt ?? 0),
    );
    node.hidden = !workers.length;
    if (!workers.length) {
      title.textContent = "";
      pill.removeAttribute("aria-label");
      return;
    }
    const first = workers[0];
    title.textContent = workerLabel(workers);
    mark.dataset.state = ["failed", "working", "waiting", "completed"][priority(first)];
    const agents = workers.some((w) => w.kind === "agent");
    const tasks = workers.some((w) => w.kind === "task");
    const region = agents
      ? tasks
        ? "서브에이전트 및 백그라운드 명령"
        : "서브에이전트"
      : "백그라운드 명령";
    card.setAttribute("aria-label", region);
    pill.setAttribute("aria-label", title.textContent + ", 최근 작업 " + first.label);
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
.worker-dock .worker-dots{display:grid;grid-template-columns:repeat(3,2px);gap:1px;color:var(--orca-agent-working,#eba91e)}
.worker-dock .worker-dots>span{background:currentColor;border-radius:1px;height:2px}
@media(prefers-reduced-motion:no-preference){.worker-dock .worker-dots>span{animation:worker-dock-wave 2s ease-in-out both infinite}.worker-dock .worker-arrow{transition:transform .15s}}
@keyframes worker-dock-wave{0%,60%,100%{opacity:.3}25%{opacity:.9}}
.worker-dock .worker-mark:not([data-state=working]) .worker-dots{display:none}
.worker-dock .worker-mark:not([data-state=working])::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--muted)}
.worker-dock .worker-mark[data-state=waiting]::before{background:var(--orca-agent-working,#eba91e)}
.worker-dock .worker-mark[data-state=completed]::before{background:var(--success)}
.worker-dock .worker-mark[data-state=failed]::before{background:var(--danger)}
.worker-dock .worker-list{width:min(100%,36.25rem);max-height:312px;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:4px;box-shadow:0 5px 24px #0002}
.worker-dock .worker-row{width:100%;display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:2px 8px;text-align:left;padding:8px}
.worker-dock .worker-row:disabled{opacity:1;cursor:default}
.worker-dock :is(.worker-state,.worker-detail,.worker-row svg){color:var(--muted)}
.worker-dock .worker-row[data-state=failed] .worker-state{color:var(--danger)}
.worker-dock .worker-detail{grid-column:2/-1}
.body:has(>.worker-dock:not([hidden]))>.latest{bottom:36px}
.body:has(>.worker-dock:not([hidden]))>.transcript{padding-bottom:calc(var(--step)*8 + 26px)}
`;
