import { element as el, markdown } from "./markdown";
import { button } from "./view";
import { glyph } from "./glyph";
import type { Entry } from "./transcript";

type SearchPage = {
  entries: { itemId: string; role: "assistant" | "user"; text: string }[];
  itemId: string;
  occurrence: number;
};
type SearchInput = { id: string; scope: string; before: number; query: string; index?: number };
declare module "orca" {
  interface PluginRequests {
    "grid.find": { input: SearchInput; output: { count: number; window?: SearchPage } };
  }
}

type Transcript = {
  id: string | null;
  scope?: string;
  entries: Entry[];
  older: boolean;
  active: boolean;
};
type Span = {
  root: HTMLElement;
  key: string;
  selector?: string;
  offset: number;
  length: number;
  text?: Text;
};
const perHighlight = 400;
const segments =
  ".prose, .request-body, .system-error, .tool-entry, .tool-log > div.tool-line, .agent-step .tool-detail, .agent-step .agent-verb";

// Count literal matches. Fold punctuation without changing offsets in the original DOM.
function fold(s: string) {
  return s.replace(/[‘’‚‛′‵‹›＇]/g, "'").replace(/[“”„‟″‶«»＂]/g, '"');
}

export function findExpression(query: string) {
  return new RegExp(fold(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

function scan(container: HTMLElement, entries: Entry[], query: string) {
  const pattern = findExpression(query);
  const rows = new Map(
    entries.flatMap((entry) => (entry.itemId ? [[entry.itemId, entry] as const] : [])),
  );
  const found: Span[] = [];

  function add(root: HTMLElement, key: string, text: string, selector?: string, node?: Text) {
    const value = fold(text);
    pattern.lastIndex = 0;
    for (let m = pattern.exec(value); m; m = pattern.exec(value)) {
      // Bound the allocation even for a one-character search into a very long tool log.
      if (found.length === 20000) return;
      found.push({ root, key, offset: m.index, length: m[0].length, selector, text: node });
    }
  }
  for (const root of container.querySelectorAll<HTMLElement>(segments)) {
    if (found.length === 20000) break;
    const key = root.closest<HTMLElement>("[data-item-id],[data-message-id]")?.dataset;
    const id = key?.itemId ?? key?.messageId ?? "";
    const row = rows.get(id);
    if (root.classList.contains("tool-entry")) {
      const summary = root.querySelector("summary");
      if (summary) add(root, id, summary.textContent ?? "", "summary");
      const details = root.querySelectorAll<HTMLElement>("pre.tool-detail");
      // Tool output is lazy. Its input is already searchable in the summary.
      if (row?.output || details.length > (row?.detail ? 1 : 0)) {
        add(
          root,
          id,
          details[details.length - 1]?.textContent ?? row?.output ?? "",
          "pre.tool-detail:last-of-type",
        );
      }
    } else {
      // A result cannot span unrelated paragraphs. Highlighted code, however, is a single run.
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let lastCode: HTMLElement | undefined;
      for (
        let n = walk.nextNode() as Text | null;
        n && found.length < 20000;
        n = walk.nextNode() as Text | null
      ) {
        const parent = n.parentElement;
        if (!parent || parent.closest(".md-bar,style,script")) continue;
        const code = parent.closest("code");
        if (!code) add(parent, id, n.data, undefined, n);
        else if (code !== lastCode) {
          lastCode = code;
          add(code, id, code.textContent ?? "");
        }
      }
    }
  }
  return found;
}

function asRange(hit: Span) {
  const node = hit.selector ? hit.root.querySelector(hit.selector) : hit.root;
  if (!node?.isConnected) return;
  const range = document.createRange();
  if (hit.text) {
    if (!hit.text.isConnected || hit.text.length < hit.offset + hit.length) return;
    range.setStart(hit.text, hit.offset);
    range.setEnd(hit.text, hit.offset + hit.length);
    return range;
  }
  const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let at = 0,
    started = false;
  for (let text = walk.nextNode(); text; text = walk.nextNode()) {
    const end = at + (text.textContent?.length ?? 0);
    if (!started && hit.offset < end) {
      range.setStart(text, hit.offset - at);
      started = true;
    }
    if (started && hit.offset + hit.length <= end) {
      range.setEnd(text, hit.offset + hit.length - at);
      return range;
    }
    at = end;
  }
}

function unfold(root: HTMLElement) {
  const hidden = root.closest<HTMLElement>("[hidden]");
  if (hidden) {
    for (let prev = hidden.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (prev.matches("button.turn-status")) {
        if (prev.getAttribute("aria-expanded") === "false") (prev as HTMLElement).click();
        break;
      }
    }
  }
  root.closest(".folded")?.parentElement?.querySelector<HTMLButtonElement>(".prompt-fold")?.click();
  for (let p: HTMLElement | null = root; p; p = p.parentElement)
    if (p instanceof HTMLDetailsElement) p.open = true;
}

function center(range: Range | undefined, root: HTMLElement, viewport: HTMLElement) {
  if (!root.isConnected || !viewport.contains(root)) return;
  // Scroll only this pane. scrollIntoView would also move the horizontally scrolled Grid.
  for (let parent: HTMLElement | null = root; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight || parent.scrollWidth > parent.clientWidth) {
      const at = range?.getBoundingClientRect() ?? root.getBoundingClientRect();
      const edge = parent.getBoundingClientRect();
      if (at.height && parent.clientHeight && parent.scrollHeight > parent.clientHeight)
        parent.scrollTop += at.top + at.height / 2 - edge.top - parent.clientHeight / 2;
      if (
        at.width &&
        parent.scrollWidth > parent.clientWidth &&
        (at.left < edge.left || at.right > edge.right)
      )
        parent.scrollLeft += at.left - edge.left - parent.clientWidth / 3;
    }
    if (parent === viewport) break;
  }
}

export function createFind(stream: HTMLElement, read: () => Transcript, leaveBottom: () => void) {
  const trigger = button("대화 찾기 (⌘F)", "icon find-trigger", "search");
  const bar = el("div", "find-dock");
  const line = el("div", "find-bar");
  line.setAttribute("role", "search");
  const input = el("input");
  input.type = "text";
  input.placeholder = "대화 찾기";
  input.maxLength = 512;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "대화 찾기");
  const count = el("span", "find-count");
  count.setAttribute("role", "status");
  const prev = button("이전 결과 (⇧Enter)", "icon");
  prev.replaceChildren(glyph("m6 15 6-6 6 6"));
  const next = button("다음 결과 (Enter)", "icon", "down");
  const close = button("찾기 닫기 (Esc)", "icon", "close");
  const archive = el("div", "find-archive");
  const live = button("현재 대화로 돌아가기", "find-return", "down");
  live.append("현재 대화로 돌아가기");
  const history = el("div", "find-history");
  archive.append(live, history);
  archive.hidden = bar.hidden = true;
  line.append(input, count, prev, next, close);
  bar.append(line, archive);
  const controller = new AbortController();
  const signal = controller.signal;
  const highlights = new Map<Highlight, Range[]>();
  let hits: Span[] = [],
    local = -1,
    before = 0,
    old = -1,
    scope: string | undefined;
  let request: SearchInput | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0,
    paint = 0,
    pending = false,
    partial = false;
  let prior: HTMLElement | undefined;
  function clear() {
    for (const [layer, ranges] of highlights) for (const range of ranges) layer.delete(range);
    highlights.clear();
    stream.querySelector(".find-focus")?.classList.remove("find-focus");
  }
  function mark(name: string, ranges: Range[]) {
    if (!globalThis.CSS?.highlights || !globalThis.Highlight) return;
    let layer = CSS.highlights.get(name);
    if (!layer) {
      layer = new Highlight();
      CSS.highlights.set(name, layer);
    }
    for (const range of ranges) layer.add(range);
    highlights.set(layer, ranges);
  }
  function label() {
    const total = before + hits.length;
    const pos = old >= 0 ? old : local >= 0 ? before + local : -1;
    const amount = total.toLocaleString() + (hits.length === 20000 ? "+" : "");
    count.textContent = !input.value.trim()
      ? ""
      : pending
        ? "검색 중…"
        : (pos + 1).toLocaleString() + " / " + amount + (partial ? "*" : "");
    count.title = partial ? "불러온 대화만 검색했어요." : "";
    prev.disabled = next.disabled = total === 0 || pending;
  }
  function draw(items: Span[], i: number, viewport: HTMLElement, scroll: boolean) {
    clear();
    const token = ++paint;
    const hit = items[i];
    if (!hit) return;
    if (scroll) unfold(hit.root);
    const position = () => {
      if (paint !== token || bar.hidden || !hit.root.isConnected) return;
      const current = asRange(hit);
      const start = Math.max(0, i - Math.floor(perHighlight / 2));
      const ranges = items
        .slice(start, start + perHighlight)
        .filter((x) => x !== hit)
        .map(asRange)
        .filter((r): r is Range => !!r);
      mark("grid-find-hit", ranges);
      if (current && globalThis.CSS?.highlights) mark("grid-find-active", [current]);
      else hit.root.classList.add("find-focus");
      if (scroll) center(current, hit.root, viewport);
    };
    // details loads its payload on toggle, after the click handler.
    if (scroll && hit.selector?.startsWith("pre")) setTimeout(position, 24);
    else requestAnimationFrame(position);
  }
  function hideArchive() {
    old = -1;
    history.replaceChildren();
    history.classList.remove("transcript");
    archive.hidden = true;
    stream.removeAttribute("inert");
  }
  function select(i: number) {
    ++seq;
    pending = false;
    hideArchive();
    local = i;
    label();
    if (hits[i]) leaveBottom();
    draw(hits, i, stream, true);
  }
  function showPage(page: SearchPage) {
    history.replaceChildren();
    for (const row of page.entries) {
      const article = el("article", row.role === "user" ? "prompt" : "reply");
      article.dataset.itemId = row.itemId;
      const prose = el("div", "prose");
      markdown(prose, row.text);
      for (const link of prose.querySelectorAll(".md-file"))
        link.replaceWith(link.textContent ?? "");
      if (row.role === "user") {
        const bubble = el("div", "prompt-bubble");
        bubble.append(prose);
        article.append(bubble);
      } else article.append(prose);
      history.append(article);
    }
    history.classList.add("transcript");
    archive.hidden = false;
    stream.setAttribute("inert", "");
    history.scrollTop = history.scrollHeight;
    const matches = scan(history, [], input.value);
    const targets = matches.filter((x) => x.key === page.itemId);
    if (targets.length)
      draw(matches, matches.indexOf(targets[page.occurrence] ?? targets[0]), history, true);
    else count.title = "본문 일부가 생략되어 이 메시지에서 강조할 수 없어요.";
  }
  async function search(index?: number) {
    if (!request) return;
    const token = ++seq;
    pending = true;
    label();
    try {
      const answer = await orca.plugin.request("grid.find", {
        ...request,
        ...(index === undefined ? {} : { index }),
      });
      if (token !== seq || read().scope !== scope || bar.hidden) return;
      before = answer.count;
      partial = false;
      pending = false;
      if (answer.window && index !== undefined) {
        old = index;
        showPage(answer.window);
      } else if (!hits.length && before && index === undefined) return void search(before - 1);
      else if (index !== undefined) select(hits.length ? 0 : -1);
      label();
    } catch {
      if (token !== seq || bar.hidden) return;
      partial = true;
      pending = false;
      before = 0;
      select(local);
      if (!hits.length) count.textContent = "검색 실패";
    }
  }
  function move(delta: number) {
    if (pending) return;
    const n = before + hits.length;
    if (!n) return;
    const at = old >= 0 ? old : before + local;
    const i = (at + n + delta) % n;
    if (i < before) void search(i);
    else select(i - before);
  }
  function update(reset = false) {
    if (bar.hidden) return;
    const state = read();
    if (!state.id || scope !== state.scope) {
      input.value = "";
      dismiss(false);
      return;
    }
    const query = input.value;
    const prior = hits[local];
    hits = query.trim() ? scan(stream, state.entries, query) : [];
    const first = state.entries.find((row) => row.sequence !== undefined)?.sequence;
    const canSearch = !!(query.trim() && state.older && first && state.scope);
    // A moving live tail must not displace an older result the user is reading.
    if (reset || (old < 0 && (canSearch !== !!request || (request && first !== request.before)))) {
      ++seq;
      ++paint;
      clearTimeout(timer);
      hideArchive();
      before = 0;
      pending = false;
      request =
        query.trim() && state.older && first && state.scope
          ? { id: state.id, query, scope: state.scope, before: first }
          : undefined;
      partial = !!query.trim() && state.older && !request;
      if (request) {
        pending = true;
        timer = setTimeout(() => void search(), 220);
      }
    }
    const found =
      prior && !reset
        ? hits.findIndex(
            (hit) =>
              hit.key === prior.key &&
              hit.offset === prior.offset &&
              hit.selector === prior.selector,
          )
        : -1;
    local = found >= 0 ? found : hits.length - 1;
    if (old < 0) {
      if (reset && hits.length) leaveBottom();
      draw(hits, local, stream, reset);
    }
    label();
  }
  function open() {
    if (!read().id) return;
    if (bar.hidden) {
      if (scope !== read().scope) input.value = "";
      prior = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      bar.hidden = false;
      scope = read().scope;
      trigger.setAttribute("aria-expanded", "true");
      const selected = document.getSelection();
      if (
        selected?.anchorNode &&
        stream.contains(selected.anchorNode) &&
        selected.toString().trim()
      )
        input.value = selected.toString().slice(0, 512);
      update(true);
    }
    input.focus({ preventScroll: true });
    input.select();
  }
  function dismiss(restore = true) {
    ++seq;
    ++paint;
    clearTimeout(timer);
    clear();
    hideArchive();
    bar.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    hits = [];
    request = undefined;
    if (restore && read().active)
      (prior?.isConnected ? prior : stream).focus({ preventScroll: true });
    prior = undefined;
  }
  trigger.onclick = () => (bar.hidden ? open() : dismiss());
  close.onclick = () => dismiss();
  live.onclick = () => dismiss();
  prev.onclick = () => move(-1);
  next.onclick = () => move(1);
  input.oninput = (e) => {
    if (!(e as InputEvent).isComposing) update(true);
  };
  input.addEventListener("compositionend", () => update(true));
  bar.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    } else if (e.key === "Enter" && e.target === input) {
      e.preventDefault();
      move(e.shiftKey ? -1 : 1);
    }
  };
  document.addEventListener(
    "keydown",
    (e) => {
      if (
        !e.isTrusted ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.altKey ||
        e.shiftKey ||
        !(e.metaKey || e.ctrlKey) ||
        e.code !== "KeyF" ||
        !read().active
      )
        return;
      if (
        (e.target instanceof Element && e.target.closest(".file-pane,.session-rail")) ||
        document.querySelector("dialog[open],.picker,.layout-menu,.file-menu")
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      open();
    },
    { capture: true, signal },
  );
  return {
    button: trigger,
    bar,
    open,
    update: () => update(),
    dispose() {
      controller.abort();
      dismiss(false);
    },
  };
}

export const findCss = `
.body:has(>.find-dock:not([hidden])){display:flex;flex-direction:column}
.body:has(>.find-dock:not([hidden]))>.transcript{width:100%;min-height:0;flex:1}
.find-dock{flex:none;z-index:3}
.find-bar{display:flex;align-items:center;gap:3px;min-width:0;height:36px;padding:4px 6px;border-bottom:1px solid var(--line);background:var(--bg)}
.find-bar input{flex:1;width:0;min-width:0;padding:2px 6px;font-size:13px;border-radius:6px;height:26px;border:1px solid var(--line)}
.find-bar input:focus{border-color:var(--accent)}
.find-bar .icon{flex:none;width:23px;height:23px;justify-content:center;padding:0}
.find-count{color:var(--muted);white-space:nowrap;font-size:11px;font-variant-numeric:tabular-nums}
.find-archive{display:flex;position:absolute;inset:36px 0 0;background:var(--bg);flex-direction:column;min-height:0;z-index:3}
.find-archive .find-return{color:var(--muted);border-radius:0;font-size:12px;flex:none}
.find-archive .find-history{flex:1;width:100%;min-height:0;padding-block:1rem}
.find-focus{outline:1px solid var(--accent);outline-offset:1px}
::highlight(grid-find-hit){background-color:light-dark(#fef1b4,#59481a)}
::highlight(grid-find-active){background-color:light-dark(#ffbc66,#965723);text-decoration:underline}
@container(max-width:310px){.pane-head .find-trigger,.find-bar .icon{width:19px}}
`;
