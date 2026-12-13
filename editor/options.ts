import { glyph } from "./glyph";
import { element as el } from "./markdown";
import { button, icon } from "./view";

type OptionKey = "model" | "effort" | "serviceTier" | "fastMode";
type SpeedChoice = { value: string; label: string };

export type SessionOptions = {
  version: string;
  agent: string;
  model?: string;
  effort?: string;
  permission?: string;
  permissionSource?: string;
  interactionMode?: "plan" | "default";
  accountControls?: boolean;
  speed?: {
    key: "serviceTier" | "fastMode";
    choices: SpeedChoice[];
    value?: string;
    cooldown?: boolean;
  };
  models: {
    id: string;
    label: string;
    efforts: { value: string; label: string }[];
    defaultEffort?: string;
  }[];
  fallbackModel?: string;
  reportedEffort?: string;
};

// The same provider glyphs as Orca's AgentIcon (MIT, see LICENSE).
const codex =
  "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z";
const claude =
  "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";
const sliders = "M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-4M13 20H3M14 2v4M8 10v4M17 18v4";
const shield = "M12 2 4 5v7q0 7 8 10 8-3 8-10V5z";
const levels = new Map([
  ["default", "기본"],
  ["none", "없음"],
  ["off", "꺼짐"],
  ["minimal", "최소"],
  ["low", "낮음"],
  ["medium", "중간"],
  ["high", "높음"],
  ["xhigh", "매우 높음"],
  ["max", "최대"],
  ["ultra", "울트라"],
]);
const modes = new Map([
  [
    "ask",
    [
      "승인 요청",
      "M18 11V6a2 2 0 0 0-4 0v5-7a2 2 0 0 0-4 0v7-5a2 2 0 0 0-4 0v8l-1-1a2 2 0 0 0-3 3l4 4q2 2 5 2h4a7 7 0 0 0 7-7V9a2 2 0 0 0-4 0z",
    ],
  ],
  [
    "accept-edits",
    [
      "편집 허용",
      "M12 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l5 5v2 M14 2v6h5 M20 12l2 2-6 6-3 1 1-3z",
    ],
  ],
  ["auto", ["대신 승인", shield + " M8 12l3 3 5-6"]],
  ["full-access", ["전체 액세스", shield + " M12 8v4m0 4h.01"]],
  ["plan", ["계획 모드", "M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1"]],
  ["read-only", ["읽기 전용", shield]],
]);
function effortLabel(value: string, label?: string) {
  return levels.get(value.toLowerCase()) ?? (label || value);
}

function permissionSummary(options: SessionOptions) {
  switch (options.permission) {
    case "ask":
      return "미리 허용된 작업 외에는 실행 전에 승인을 요청합니다.";
    case "accept-edits":
      return "파일 편집은 허용하고 그 밖의 작업은 승인을 요청합니다.";
    case "auto":
      return "에이전트가 승인 요청을 검토합니다.";
    case "full-access":
      return "파일 편집과 명령 실행에 별도 승인을 요청하지 않습니다.";
    default:
      return "";
  }
}

const bolt = "M13 2 3 14h8l-1 8 11-13h-9z";
const fast = (choice: SpeedChoice) =>
  choice.value.toLowerCase() === "fast" || choice.label.toLowerCase() === "fast";
const speedLabel = (choice: SpeedChoice) =>
  choice.label === "Standard" ? "표준" : fast(choice) ? "빠름" : choice.label;

function speedControl(
  speed: NonNullable<SessionOptions["speed"]>,
  apply: (key: OptionKey, value: string) => void,
  enabled: boolean,
  place: () => void,
) {
  const [standard, first, ...rest] = speed.choices;
  if (!rest.length && fast(first)) {
    const active = speed.value === first.value;
    const chip = button("빠른 모드", "option-speed");
    chip.replaceChildren(glyph(bolt), el("span", "", "빠름"));
    chip.setAttribute("aria-pressed", String(active));
    chip.disabled = !enabled;
    chip.title = speed.cooldown
      ? "빠른 모드 대기 중"
      : active
        ? "표준 속도로 변경"
        : "빠른 모드 사용";
    chip.onclick = (e) => {
      if (e.isTrusted) apply(speed.key, active ? standard.value : first.value);
    };
    return chip;
  }
  const selected = speed.choices.find((choice) => choice.value === speed.value);
  const name = selected ? speedLabel(selected) : "속도";
  const chip = button("속도 · " + name, "option-speed");
  chip.replaceChildren(el("span", "clip", name), icon("swap"));
  chip.disabled = !enabled;
  chip.setAttribute("aria-expanded", "false");
  const list = el("div", "option-tiers");
  list.setAttribute("role", "radiogroup");
  list.setAttribute("aria-label", "속도");
  const rows = speed.choices.map((choice, i) => {
    const row = button(speedLabel(choice), "option-tier");
    row.setAttribute("role", "radio");
    row.setAttribute("aria-checked", String(choice === selected));
    if (choice === selected) row.append(glyph("M20 6 9 17l-5-5"));
    row.onclick = (e) => {
      if (e.isTrusted) apply(speed.key, choice.value);
    };
    row.onkeydown = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        list.remove();
        chip.setAttribute("aria-expanded", "false");
        place();
        chip.focus();
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        rows[(i + rows.length + (e.key === "ArrowUp" ? -1 : 1)) % rows.length].focus();
      }
    };
    list.append(row);
    return row;
  });
  chip.onclick = (e) => {
    if (!e.isTrusted) return;
    if (list.isConnected) list.remove();
    else chip.parentElement?.after(list);
    chip.setAttribute("aria-expanded", String(list.isConnected));
    place();
    if (list.isConnected)
      (rows.find((r) => r.getAttribute("aria-checked") === "true") ?? rows[0]).focus();
  };
  return chip;
}

export function createOptions(
  change: (key: OptionKey, value: string, version: string) => Promise<void>,
  reveal: () => Promise<void>,
) {
  const permission = button("권한", "permission-trigger");
  const model = button("모델 및 추론 수준", "model-trigger");
  let data: SessionOptions | undefined;
  let writable = false,
    revealable = false,
    pending = false,
    disposed = false;
  let menu: { anchor: HTMLButtonElement; close: (restore?: boolean) => void } | undefined;

  function display() {
    for (const b of [permission, model]) {
      b.hidden = !data;
      b.setAttribute("aria-busy", String(pending));
      b.setAttribute("aria-disabled", String(pending));
    }
    if (!data) return;
    const { agent, models, permissionSource } = data;
    const selected =
      models.find((m) => m.id === data?.fallbackModel) ?? models.find((m) => m.id === data?.model);
    const name = selected?.label || data.model || "모델";
    const effort = data.effort
      ? effortLabel(data.effort, selected?.efforts.find((e) => e.value === data?.effort)?.label)
      : "";
    const agentName = agent === "codex" ? "Codex" : agent === "claude" ? "Claude" : agent;
    const mode = modes.get(data.permission ?? "");
    const permissionName =
      mode?.[0] ?? (permissionSource === "own" ? agentName + " 설정" : "확인할 수 없음");
    const source =
      permissionSource === "own"
        ? agentName + " 권한 설정을 사용합니다."
        : "이 채팅의 권한 설정입니다.";
    permission.hidden = !permissionSource && !data.permission;
    permission.setAttribute("aria-label", "권한 · " + permissionName);
    permission.title = "권한 · " + permissionName + "\n" + source;
    permission.replaceChildren(glyph(mode?.[1] ?? shield));
    const label = el("span", "model-label");
    if (agent === "codex" || agent === "claude")
      label.append(glyph(agent === "codex" ? codex : claude, "option-provider " + agent));
    label.append(el("span", "clip model-name", name));
    if (effort) label.append(el("span", "model-effort", effort));
    const speed = data.speed?.choices.find((c) => c.value === data?.speed?.value);
    if (speed && fast(speed)) label.append(glyph(bolt));
    label.append(icon("swap"));
    model.title = [agentName, name, effort, speed && speedLabel(speed)].filter(Boolean).join(" · ");
    if (data.fallbackModel && data.model && data.fallbackModel !== data.model)
      model.title += "\n선택한 모델 · " + data.model;
    if (data.reportedEffort && data.reportedEffort !== data.effort)
      model.title += "\n실행 중인 추론 수준 · " + effortLabel(data.reportedEffort);
    if (data.interactionMode === "plan") model.title += "\n계획 모드";
    model.setAttribute("aria-label", "모델 및 추론 수준 · " + model.title);
    model.replaceChildren(label, glyph(sliders, "compact-options"));
  }

  function open(anchor: HTMLButtonElement) {
    if (disposed || !data || pending) return;
    const toggle = menu?.anchor === anchor;
    menu?.close(false);
    if (toggle) return;
    const events = new AbortController();
    const { signal } = events;
    const kind = anchor === model ? "model" : "permission";
    const pop = el("section", "session-options " + kind + "-options");
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", kind === "model" ? "세션 옵션" : "권한");
    const notice = el("div", "option-notice");
    notice.setAttribute("role", "status");
    const close = (restore = true) => {
      if (signal.aborted) return;
      events.abort();
      pop.remove();
      anchor.setAttribute("aria-expanded", "false");
      menu = undefined;
      if (restore && anchor.isConnected && !anchor.hidden) anchor.focus({ preventScroll: true });
    };
    const place = () => {
      if (!anchor.isConnected || !anchor.offsetWidth) return close(false);
      const r = anchor.getBoundingClientRect();
      const x = anchor === model ? r.right - pop.offsetWidth : r.left;
      pop.style.left = Math.max(6, Math.min(x, innerWidth - pop.offsetWidth - 6)) + "px";
      pop.style.top = Math.max(6, r.top - 4 - pop.offsetHeight) + "px";
    };
    async function run(fn: () => Promise<void>) {
      if (disposed || pending || signal.aborted) return;
      pending = true;
      pop.setAttribute("aria-busy", "true");
      notice.textContent = "";
      display();
      try {
        await fn();
        if (!signal.aborted) close(pop.contains(document.activeElement));
      } catch {
        if (!signal.aborted) {
          notice.textContent =
            fn !== reveal
              ? "모델 설정을 변경하지 못했어요. 다시 확인해 주세요."
              : "원본 채팅을 열 수 없어요.";
          refresh();
        }
      } finally {
        pending = false;
        if (!disposed) display();
        pop.removeAttribute("aria-busy");
      }
    }
    function refresh() {
      const current = data;
      if (!current) return close(false);
      const version = current.version;
      const active =
        current.models.find((m) => m.id === current.fallbackModel) ??
        current.models.find((m) => m.id === current.model);
      const apply = (key: OptionKey, value: string) => {
        if (!writable || pending || disposed || data?.version !== version) return;
        if (
          value ===
          (key === "model" ? active?.id : key === "effort" ? current.effort : current.speed?.value)
        )
          return close();
        void run(() => change(key, value, version));
      };
      function revealButton(label: string) {
        const go = button(label, "option-reveal");
        go.disabled = !revealable;
        go.onclick = (e) => {
          if (e.isTrusted && revealable) void run(reveal);
        };
        go.append(glyph("M14 3h7v7m0-7L10 14m0-9H4v16h15v-7"));
        return go;
      }
      if (kind === "permission") {
        const [title, hint] = permission.title.split("\n");
        const go = revealButton("원본 채팅 열기");
        pop.replaceChildren(
          el("strong", "option-title", title),
          el("p", "", [hint, permissionSummary(current)].filter(Boolean).join(" ")),
          el("p", "", "권한 변경과 도구 승인은 원본 채팅에서 진행하세요."),
          go,
          notice,
        );
        place();
        if (!go.disabled) go.focus({ preventScroll: true });
        else {
          pop.tabIndex = -1;
          pop.focus({ preventScroll: true });
        }
        return;
      }
      const header = el("div", "option-query");
      const search = el("input");
      search.placeholder = "모델 검색…";
      search.setAttribute("aria-label", "모델 검색");
      search.setAttribute("role", "combobox");
      search.setAttribute("aria-expanded", "true");
      search.setAttribute("aria-autocomplete", "list");
      search.spellcheck = false;
      search.autocomplete = "off";
      const list = el("div", "option-models");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "모델");
      list.id = "grid-model-choices";
      search.setAttribute("aria-controls", list.id);
      header.append(icon("search"), search);
      pop.replaceChildren(header, list);
      const choices = current.models;
      const rows = choices.map((choice, i) => {
        const row = button(choice.label, "option-model");
        row.id = list.id + "-" + i;
        row.tabIndex = -1;
        row.disabled = !writable;
        row.setAttribute("role", "option");
        row.setAttribute("aria-current", String(choice === active));
        row.title = choice.id;
        row.replaceChildren(el("span", "clip", choice.label));
        if (choice === active) row.append(glyph("M20 6 9 17l-5-5"));
        row.onmousedown = (e) => e.preventDefault();
        row.onpointermove = () => highlight(i);
        row.onclick = (e) => {
          if (e.isTrusted) apply("model", choice.id);
        };
        list.append(row);
        return row;
      });
      const empty = el(
        "div",
        "option-description",
        rows.length ? "일치하는 모델이 없습니다." : "사용 가능한 모델이 없습니다.",
      );
      list.append(empty);
      let index = -1;
      function highlight(i: number, scroll = false) {
        if (rows[index]) rows[index].setAttribute("aria-selected", "false");
        index = i;
        const row = rows[i];
        if (!row) return search.removeAttribute("aria-activedescendant");
        row.setAttribute("aria-selected", "true");
        search.setAttribute("aria-activedescendant", row.id);
        if (scroll) row.scrollIntoView({ block: "nearest" });
      }
      search.oninput = () => {
        const q = search.value.toLowerCase().trim();
        choices.forEach((choice, i) => {
          rows[i].hidden = ![choice.label, choice.id].some((s) => s.toLowerCase().includes(q));
        });
        const i = rows.findIndex((r) => !r.hidden);
        empty.hidden = i >= 0;
        place();
        highlight(i, true);
      };
      search.onkeydown = (e) => {
        if (e.isComposing || e.keyCode === 229 || pending) return;
        if (e.key === "Enter") {
          e.preventDefault();
          if (e.isTrusted && !e.repeat && choices[index]) apply("model", choices[index].id);
          return;
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        let i = index;
        for (let j = 0; j < rows.length; j++) {
          i = (i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
          if (!rows[i].hidden) return highlight(i, true);
        }
      };
      const order = [...levels.keys()];
      const stops = (active?.efforts ?? []).filter(
        (x) => !["arguments", "ultracode"].includes(x.value),
      );
      const rank = (value: string) => {
        const i = order.indexOf(value.toLowerCase());
        return i < 0 ? order.length : i;
      };
      stops.sort((a, b) => rank(a.value) - rank(b.value));
      if (stops.length || current.speed) {
        const line = el("div", "option-level");
        if (stops.length) {
          const output = el("span");
          const range = el("input");
          range.type = "range";
          range.min = "0";
          range.max = String(stops.length - 1);
          range.disabled = !writable || stops.length === 1 || active?.id !== current.model;
          range.setAttribute("aria-label", "추론 수준");
          const selected = stops.findIndex(
            (s) => s.value === (current.effort ?? active?.defaultEffort),
          );
          range.value = String(Math.max(0, selected));
          const preview = (index: number) => {
            const stop = stops[index];
            output.textContent = stop ? effortLabel(stop.value, stop.label) : "기본";
            range.setAttribute("aria-valuetext", output.textContent);
            range.style.setProperty(
              "--progress",
              (Math.max(0, index) / Math.max(1, stops.length - 1)) * 100 + "%",
            );
          };
          preview(selected);
          range.oninput = () => preview(Number(range.value));
          range.onchange = (e) => {
            if (e.isTrusted) apply("effort", stops[Number(range.value)].value);
          };
          line.append(el("span", "", "추론 수준"), output, range);
        }
        if (current.speed) {
          if (!stops.length) line.append(el("span", "option-speed-label", "속도"));
          line.append(speedControl(current.speed, apply, writable, place));
        }
        pop.append(line);
      }
      if (!writable)
        pop.append(el("div", "option-description", "현재 모델 설정을 변경할 수 없습니다."));
      if (current.accountControls || !rows.length) {
        pop.append(
          revealButton(
            current.accountControls
              ? "계정 및 사용량 · 원본 채팅 열기"
              : "로그인 및 모델 확인 · 원본 채팅 열기",
          ),
        );
      }
      pop.append(notice);
      empty.hidden = rows.length > 0;
      place();
      highlight(active ? choices.indexOf(active) : rows.length ? 0 : -1, true);
      search.focus({ preventScroll: true });
    }
    menu = { anchor, close };
    anchor.setAttribute("aria-expanded", "true");
    const outside = (e: Event) => {
      if (!pop.contains(e.target as Node) && !anchor.contains(e.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", outside, { capture: true, signal });
    document.addEventListener("focusin", outside, { signal });
    window.addEventListener("resize", place, { signal });
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    observer.observe(pop);
    signal.addEventListener("abort", () => observer.disconnect());
    pop.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        close();
      }
    };
    document.body.append(pop);
    refresh();
  }

  for (const trigger of [model, permission]) {
    trigger.hidden = true;
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-expanded", "false");
    trigger.onclick = (e) => {
      if (e.isTrusted) open(trigger);
    };
    trigger.onkeydown = (e) => {
      if (e.key === "ArrowDown" && !e.isComposing) {
        e.preventDefault();
        open(trigger);
      }
    };
  }
  function update(options: SessionOptions | undefined, canChange: boolean, canReveal: boolean) {
    if (
      disposed ||
      (data?.version === options?.version && writable === canChange && revealable === canReveal)
    )
      return;
    data = options;
    writable = canChange;
    revealable = canReveal;
    display();
    if (!pending) menu?.close(false);
  }
  function dispose() {
    disposed = true;
    menu?.close(false);
  }
  return { permission, model, update, dispose, openModel: () => open(model) };
}

export const optionsCss = `
.compose .permission-trigger,.compose .model-trigger{flex:none;gap:4px;height:28px;padding:0 6px;font-size:min(var(--chat-size),calc(var(--chat-ui-size)*12/14));color:var(--composer-faint)}
.compose .permission-trigger{padding:0;width:28px}
.compose .model-trigger{max-width:min(288px,50cqw);flex:0 1 auto;min-width:26px;margin-left:auto}
.compose .model-label{display:flex;align-items:center;min-width:0;gap:4px}
.compose .model-name{color:color-mix(in srgb,var(--fg) 88%,var(--chat-canvas))}
.compose .model-effort{flex:none}
.compose .model-label svg{width:12px;height:12px;stroke-width:2}
.compose .model-label .option-provider{fill:currentColor;stroke:none;fill-rule:evenodd}
.compose .option-provider.claude{color:#d97757;fill-rule:nonzero}
.compose .permission-trigger svg,.compose .compact-options{width:14px;height:14px;stroke-width:2}
.compose .compact-options{display:none}
.compose :is(.model-trigger,.permission-trigger)[aria-expanded=true]{background:var(--hover)}
.compose :is(.model-trigger,.permission-trigger)[aria-busy=true]{opacity:.6;cursor:wait}
@container(max-width:340px){.compose .model-trigger,.compose .permission-trigger{width:26px;height:26px;padding:0}.compose .model-label{display:none}.compose .compact-options{display:block}}
@container(max-width:255px){.compose .meta:has(.model-trigger:not([hidden])) .state{display:none}}
.session-options{position:fixed;z-index:95;display:flex;flex-direction:column;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;max-height:calc(100vh - 12px);width:min(384px,calc(100vw - 12px));padding:0;border-radius:10px;background:var(--orca-popover,var(--bg));color:var(--orca-popover-foreground,var(--fg));font:13px/1.5 var(--app-font);border:1px solid var(--line);box-shadow:0 4px 12px #0002,0 1px 3px #0001}
.session-options input{appearance:auto}
.option-query,.option-level,.option-model{display:flex;align-items:center;gap:8px}
.option-query,.option-level{flex:none;padding:0 12px;height:40px}
.option-query{border-bottom:1px solid var(--line);color:var(--muted)}
.option-query input{min-width:0;flex:1;height:100%;color:var(--fg)}
.option-models{min-height:45px;max-height:min(233px,60vh);overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:4px}
.option-model{width:100%;padding:6px 8px;min-height:30px;justify-content:space-between}
.option-model[aria-selected=true]{background:var(--hover);box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 10%,transparent)}
.option-model[aria-current=true] svg{width:14px;height:14px}
.option-level{border-top:1px solid var(--line);font-size:12px;font-weight:500}
.option-speed-label{margin-right:auto}
.option-speed{height:24px;min-width:0;max-width:40%;border-radius:6px;padding:2px 6px;color:var(--fg);font:inherit;border:1px solid var(--line);background:var(--bg);cursor:pointer;text-overflow:ellipsis}
.option-speed:focus-visible{outline:1px solid var(--accent)}
.option-speed[aria-pressed=true]{background:var(--hover);border-color:var(--muted)}
.option-speed svg{width:12px;height:12px}
.option-level input{width:0;min-width:40px;flex:1;cursor:pointer;appearance:none;height:28px;touch-action:none;margin:0}
.option-tiers{overflow:auto;max-height:140px;flex:none;padding:4px;border-top:1px solid var(--line);scrollbar-width:thin}
.option-tier{width:100%;min-height:30px;padding:6px 8px;justify-content:space-between;text-align:left;white-space:normal;overflow-wrap:anywhere}
.option-tier[aria-checked=true]{background:var(--hover)}
.option-tier svg{width:14px;height:14px}
.option-level input::-webkit-slider-runnable-track{height:16px;border-radius:9px;background:linear-gradient(to right,var(--accent) var(--progress),color-mix(in srgb,var(--accent) 20%,transparent) var(--progress))}
.option-level input::-webkit-slider-thumb{appearance:none;border-radius:50%;background:var(--orca-primary-foreground,var(--bg));width:22px;height:22px;margin-top:-3px;border:1px solid color-mix(in srgb,var(--accent) 40%,transparent);box-shadow:0 1px 3px #0002}
.session-options[aria-busy=true] :is(.option-models,.option-level,.option-reveal){pointer-events:none;opacity:.55}
.option-level input:focus-visible{outline:1px solid var(--accent);outline-offset:2px}
.option-level input:disabled{opacity:.5;cursor:default}
.option-level>span:nth-child(2){min-width:48px;max-width:28%;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.permission-options{width:min(278px,calc(100vw - 12px));padding:10px;gap:6px}
.permission-options p,.option-description,.option-notice{margin:0;font-size:12px;color:var(--muted);white-space:normal;overflow-wrap:anywhere}
.permission-options p,.option-title{padding:1px 5px}
.option-description,.option-notice{padding:8px 12px}
.option-notice{color:var(--danger)}
.option-notice:empty{display:none}
.option-reveal{justify-content:space-between;min-height:29px;white-space:normal;text-align:left}
.option-reveal svg{height:13px;width:13px;color:var(--muted)}
.model-options .option-reveal{padding:6px 12px;min-height:34px;border-top:1px solid var(--line);border-radius:0;color:var(--muted);font-size:12px}
`;
