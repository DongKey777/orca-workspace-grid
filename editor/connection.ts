import { element as el } from "./markdown";
import { button, icon } from "./view";
import type { StreamWelcome } from "./protocol";

const issues = new Map([
  ["invalid_params", "‘이 컴퓨터’ 전용 액세스 링크 전체를 붙여넣으세요."],
  ["not_permitted", "Orca가 연결을 허용하지 않았어요. 링크와 기기 권한을 확인하세요."],
  ["unavailable", "Orca에 연결할 수 없어요. 설정에서 이 컴퓨터의 공유 상태를 확인하세요."],
  [
    "restore_failed",
    "저장된 연결을 복원하지 못했어요. 잠시 후 다시 시도하거나 연결을 해제한 뒤 새로 연결하세요.",
  ],
  ["reconnecting", "실시간 연결을 다시 시도하고 있어요."],
  ["conflict", "연결 상태가 바뀌었어요. 창을 다시 열어 확인하세요."],
  [
    "not_trusted",
    "자동 연결을 사용하려면 Mac의 시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 Orca 권한을 확인하세요. 아래에 링크를 직접 입력해도 돼요.",
  ],
  ["busy", "이미 연결을 확인하고 있어요. 잠시 후 다시 시도하세요."],
  ["not_available", "여기서는 자동 연결을 사용할 수 없어요."],
  [
    "pending_link",
    "아직 사용하지 않은 링크가 있어 새로 만들지 않았어요. Orca 설정에서 먼저 확인하세요.",
  ],
  ["wrong_window", "현재 Orca 창을 확인할 수 없어요. Grid가 열린 창에서 다시 시도하세요."],
  [
    "existing_link",
    "Orca 설정에 기존 링크가 표시되어 있어요. 공유 상태를 확인한 후 직접 연결하세요.",
  ],
  [
    "check_link",
    "새 링크의 연결을 확인하지 못했어요. Orca 설정에서 이 컴퓨터의 링크와 연결된 기기를 확인하세요.",
  ],
  ["ui_changed", "Orca 설정 화면을 확인할 수 없어 자동 연결을 멈췄어요."],
  [
    "share_control",
    "‘이 컴퓨터’의 공유 또는 관리 버튼을 찾지 못했어요. 설정에서 직접 링크를 만들어 연결하세요.",
  ],
  ["not_local", "이 컴퓨터에서만 사용할 수 있는 링크인지 확인하지 못했어요."],
  ["timeout", "연결 확인 시간이 지났어요. Orca 설정에서 연결 상태를 확인하세요."],
  ["already_linked", "기존 연결이 있어요. Orca 설정에서 연결 상태를 확인하세요."],
  ["cancelled", "자동 연결이 취소됐어요."],
  ["pending", "Orca 설정에서 연결 중이에요. 완료될 때까지 창을 그대로 두세요."],
]);

type Request =
  | { action: "status" | "disconnect" }
  | { action: "auto"; remember: boolean }
  | { action: "connect"; code: string; remember: boolean };

export function connectionDialog(welcome?: StreamWelcome) {
  if (document.querySelector(".stream-dialog[open]")) return false;
  const dialog = el("dialog", "stream-dialog");
  if (welcome) dialog.classList.add("stream-welcome");
  const title = el("div", "stream-title");
  const close = button("닫기", "icon", "close");
  const heading = el("strong", "", welcome ? "실시간 연결" : "실시간 응답");
  heading.id = "stream-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  if (welcome) {
    heading.tabIndex = -1;
    heading.autofocus = true;
    title.append(icon("activity"));
  }
  title.append(heading, close);
  const field = el("input");
  field.type = "password";
  field.setAttribute("aria-label", "이 컴퓨터 전용 페어링 링크");
  field.placeholder = "orca://pair?…";
  field.autocomplete = "off";
  field.spellcheck = false;
  const hint = el("p");
  const feedback = el("div", "stream-feedback");
  feedback.setAttribute("role", "status");
  const auto = button(welcome ? "실시간 연결" : "자동 연결", "stream-auto");
  const manual = button("링크 직접 입력", "stream-manual");
  const action = button("연결", "stream-submit");
  const extra = button("연결 해제", "stream-remove");
  const later = button("나중에", "stream-later");
  const done = button("확인", "stream-done");
  later.title = "나중에 ‘분할 및 배치 → 실시간 응답 연결’에서 설정";
  later.onclick = done.onclick = () => dialog.close();
  done.hidden = later.hidden = true;
  const form = el("form");
  action.type = "submit";
  const detail = el("small");
  const usage = el(
    "small",
    "stream-usage",
    "추천 프롬프트를 켜면 추천 한 건마다 에이전트 요청이 하나 추가돼요.",
  );
  const remember = el("input");
  remember.type = "checkbox";
  const choice = el("label", "stream-remember");
  choice.append(remember, el("span", "", "이 컴퓨터에서 연결 기억"));
  if (welcome) choice.append(el("small", "", "암호화 저장"));
  usage.hidden = !!welcome;
  const row = el("div", "stream-actions");
  row.append(extra, manual, later, auto, action, done);
  form.append(hint, field, detail, usage, choice, row);
  form.hidden = true;
  dialog.append(title, feedback, form);
  close.onclick = () => dialog.close();
  dialog.onkeydown = (e) => e.stopPropagation();
  dialog.addEventListener("paste", (e) => e.stopPropagation());

  let mode: "auto" | "manual" | "connected" = "manual";
  let busy = false;
  let poll: number | undefined;
  let until = 0;
  function refreshStatus() {
    if (poll !== undefined && !document.hidden && dialog.open) {
      clearTimeout(poll);
      poll = undefined;
      void run({ action: "status" });
    }
  }
  let restoring = false;
  function onChange() {
    if (restoring && !busy && dialog.open && !document.hidden) {
      restoring = false;
      void run({ action: "status" });
    }
  }
  let subscription: { dispose(): void } | undefined;
  document.addEventListener("visibilitychange", refreshStatus);
  document.addEventListener("visibilitychange", onChange);
  dialog.onclose = () => {
    clearTimeout(poll);
    subscription?.dispose();
    document.removeEventListener("visibilitychange", refreshStatus);
    document.removeEventListener("visibilitychange", onChange);
    field.value = "";
    dialog.remove();
  };

  function show(next: typeof mode) {
    mode = next;
    field.value = "";
    field.hidden = action.hidden = mode !== "manual";
    auto.hidden = mode !== "auto";
    later.hidden = !welcome || mode === "connected";
    done.hidden = !welcome || mode !== "connected";
    if (welcome && mode === "connected") extra.hidden = true;
    const label = mode === "auto" ? "링크 직접 입력" : "자동 연결로 돌아가기";
    manual.textContent = manual.title = label;
    manual.setAttribute("aria-label", label);
    if (mode === "connected") return;
    if (welcome && mode === "auto") {
      hint.textContent = "답변을 더 빨리 보려면 실시간으로 연결하세요.";
      detail.textContent =
        "macOS 손쉬운 사용으로 연결하면 Grid가 이 Mac에서 Orca를 제어할 수 있어요." +
        (choice.hidden ? " 연결은 현재 실행 중에만 유지돼요." : "");
      return;
    }
    hint.textContent =
      mode === "auto"
        ? "macOS 손쉬운 사용으로 Orca 설정을 열어 ‘이 컴퓨터’ 전용 링크를 만들고 연결해요. 설정이 닫힐 때까지 Orca 창을 그대로 두세요."
        : "Orca 설정 → 원격 Orca 서버 → 공유 또는 관리 → 이 컴퓨터에서 ‘링크 만들기’를 누른 뒤 액세스 링크를 붙여넣으세요.";
    const privacy =
      mode === "auto"
        ? "LAN 공유를 켜지 않고 링크를 클립보드나 로그에 남기지 않아요."
        : "링크를 채팅에 보내거나 다른 사람과 공유하지 마세요.";
    detail.textContent =
      "연결된 기기는 Orca를 제어할 수 있어요. " +
      privacy +
      (choice.hidden
        ? " 연결 정보는 메모리에만 유지돼요."
        : " 연결 기억을 선택하면 Orca가 연결 정보를 암호화해 보관해요.");
  }

  async function run(input: Request, first?: StreamWelcome) {
    if (busy || !dialog.open) return;
    busy = true;
    field.value = "";
    for (const control of [field, auto, manual, action, extra, remember, later])
      control.disabled = true;
    const checking = input.action === "auto" || until !== 0;
    feedback.textContent = checking ? issues.get("pending")! : "연결 확인 중…";
    try {
      const state = first
        ? { ...first, connected: false, saved: false, configured: false, issue: undefined }
        : await orca.plugin.request("grid.stream", input, { timeoutMs: 60000 });
      if (!dialog.open) return;
      if (state.issue === "pending") {
        until ||= Date.now() + 60000;
        if (Date.now() < until) {
          feedback.textContent = issues.get("pending")!;
          poll = window.setTimeout(refreshStatus, 1000);
          return;
        }
      }
      const issue =
        state.issue === "pending"
          ? "timeout"
          : (state.issue ?? (checking ? "not_available" : undefined));
      until = 0;
      form.hidden = false;
      extra.hidden = !state.configured;
      choice.hidden = state.connected || !state.canSave;
      if (input.action === "disconnect" || !state.canSave) remember.checked = false;
      const available = !!state.auto && !state.connected && !state.configured;
      manual.hidden = !available || !!(first && available);
      feedback.textContent =
        state.connected || !issue ? "" : (issues.get(issue) ?? "자동 연결을 확인하지 못했어요.");
      restoring = state.issue === "reconnecting";
      if (restoring) subscription ??= orca.plugin.on?.("grid.changed", onChange);
      if ((state.issue === "restore_failed" || restoring) && state.configured && !state.connected) {
        mode = "manual";
        field.hidden =
          auto.hidden =
          manual.hidden =
          action.hidden =
          choice.hidden =
          done.hidden =
            true;
        extra.hidden = false;
        later.hidden = !welcome;
        hint.textContent = restoring
          ? "다시 연결될 때까지 저장된 대화를 표시합니다."
          : "연결을 해제해도 기존 대화와 배치는 유지돼요.";
        detail.textContent = "Orca에 등록된 기기 권한은 원본 설정에서 별도로 취소할 수 있어요.";
      } else if (state.connected) {
        show("connected");
        hint.textContent = "이 컴퓨터의 Orca에 연결됐어요. 보이는 채팅의 실시간 응답을 표시합니다.";
        detail.textContent =
          (state.saved
            ? "연결 정보는 Orca 비밀 저장소에 암호화되어 있어요."
            : "현재 실행 중인 워커의 메모리에서만 연결을 유지해요.") +
          " 기기 권한을 취소하려면 Orca 설정에서 연결된 기기를 제거하세요.";
        if (welcome) {
          heading.textContent = "실시간 응답이 연결됐어요";
          hint.textContent = "‘분할 및 배치’에서 연결을 변경할 수 있어요.";
          done.focus();
        }
      } else {
        show(available && !issue && input.action !== "connect" ? "auto" : "manual");
      }
    } catch (error) {
      if (!dialog.open) return;
      until = 0;
      const code = (error as { code?: string })?.code;
      feedback.textContent =
        issues.get(code ?? "") ?? "연결 상태를 확인하지 못했어요. 다시 열어 확인하세요.";
      if (form.hidden) {
        choice.hidden = manual.hidden = extra.hidden = true;
        form.hidden = false;
      }
      if (input.action !== "disconnect") show("manual");
    } finally {
      busy = false;
      if (poll === undefined) {
        for (const control of [field, auto, manual, action, extra, remember, later])
          control.disabled = false;
      }
    }
  }
  manual.onclick = (e) => {
    if (!e.isTrusted || busy || manual.disabled || manual.hidden) return;
    show(mode === "auto" ? "manual" : "auto");
    (field.hidden ? auto : field).focus();
  };
  auto.onclick = (e) => {
    if (!e.isTrusted || e.detail > 1 || busy || auto.disabled || mode !== "auto") return;
    void run({ action: "auto", remember: !choice.hidden && remember.checked });
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    if (e.isTrusted && mode === "manual" && !action.disabled && field.value.trim())
      void run({
        action: "connect",
        code: field.value.trim(),
        remember: !choice.hidden && remember.checked,
      });
  };
  extra.onclick = (e) => {
    if (e.isTrusted && !extra.hidden && !extra.disabled) void run({ action: "disconnect" });
  };
  document.body.append(dialog);
  dialog.showModal();
  void run({ action: "status" }, welcome);
  return true;
}
export const connectionCss = `
.stream-dialog{width:min(402px,calc(100vw - 20px));max-height:calc(100vh - 20px);overflow:auto;padding:16px;border:1px solid var(--line);color:var(--fg);background:var(--orca-popover,var(--bg));border-radius:12px;box-shadow:0 8px 36px #0002;word-break:keep-all;overflow-wrap:anywhere}
.stream-dialog::backdrop{background:rgb(0 0 0/.27)}
.stream-title,.stream-actions{display:flex;align-items:center;gap:8px}
.stream-title{justify-content:space-between;font-size:14px}
.stream-dialog p{font-size:13px;line-height:1.6;margin:12px 0 8px}
.stream-dialog small{display:block;color:var(--muted);font-size:12px;line-height:1.55}
.stream-dialog .stream-usage{margin-top:6px}
.stream-dialog input[type=password]{width:100%;border:1px solid var(--line);border-radius:8px;padding:7px 9px;margin-bottom:8px}
.stream-remember{display:flex;align-items:center;gap:7px;margin:12px 0 0;cursor:pointer}
.stream-remember input{appearance:auto;width:14px;height:14px;margin:0;accent-color:var(--fg)}
.stream-dialog input:focus{border-color:var(--muted)}
.stream-feedback:not(:empty){font-size:12px;color:var(--fg);margin-top:10px;padding:8px 10px;border-radius:8px;background:var(--orca-muted,var(--hover))}
.stream-actions{margin-top:16px;justify-content:flex-end;flex-wrap:wrap}
.stream-dialog :is(.stream-submit,.stream-auto,.stream-done){color:var(--bg);background:var(--fg);padding:6px 14px}
.stream-dialog :is(.stream-submit,.stream-auto,.stream-done):enabled:hover{color:var(--bg);background:color-mix(in srgb,var(--fg) 88%,var(--bg))}
.stream-welcome .stream-title strong{flex:1;outline:none}
.stream-welcome .stream-title>svg{width:17px;height:17px}
.stream-welcome .stream-actions{margin-top:18px}
.stream-welcome .stream-manual{margin-right:auto;color:var(--muted)}
.stream-welcome .stream-remember{font-size:12px}
.stream-welcome .stream-remember small{font-size:11px}
.stream-remove{color:var(--danger)}
`;
