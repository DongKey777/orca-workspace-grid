import { createAttachments, type Attachment } from "./attachments";
import { withUploads } from "./upload";
import { element as el, markdown } from "./markdown";
import { glyph } from "./glyph";
import { newId } from "./sync";

export type QuestionPrompt = {
  key: string;
  kind: "async" | "blocking";
  pending?: boolean;
  questions: {
    title: string;
    options: { label: string; description?: string; preview?: string }[];
    header?: string;
    multi: boolean;
    allowText: boolean;
    allowEmpty?: boolean;
    allowFiles?: boolean;
    multiline?: boolean;
    placeholder?: string;
    initialValue?: string;
    skippable?: boolean;
  }[];
};
export type Answer = { selected: number[]; other?: string; attachments?: string[] };
type Choice = { selected: number[]; text: string; typed: boolean; files?: Attachment[] };
type Form = { index: number; choices: Choice[] };
const draftForms = new Map<string, Form>();
const check = "M20 6 9 17l-5-5";

export function choiceLabel(label: string) {
  const shown = label.replace(/\s*\(recommended\)\s*$/i, "");
  return { shown: shown || label, recommended: !!shown && shown !== label };
}

type Question = QuestionPrompt["questions"][number];
function typedAnswer(choice: Choice, q?: Question) {
  if (q?.allowEmpty && !q.options.length) return choice.text;
  if (!choice.typed) return;
  const text = q?.allowEmpty ? choice.text : choice.text.trim();
  return text || undefined;
}

export function answerValues(form: Choice[], questions?: Question[]): Answer[] {
  return form.map((choice, i) => {
    const other = typedAnswer(choice, questions?.[i]);
    return {
      selected: [...choice.selected].sort((a, b) => a - b),
      ...(other === undefined ? {} : { other }),
    };
  });
}

function formFor(prompt: QuestionPrompt) {
  const saved = draftForms.get(prompt.key);
  if (saved) return saved;
  const form: Form = {
    index: 0,
    choices: prompt.questions.map((q) => ({
      selected: [],
      text: q.initialValue ?? "",
      typed: !q.options.length && !!q.initialValue,
    })),
  };
  if (draftForms.size >= 32) draftForms.delete(draftForms.keys().next().value!);
  draftForms.set(prompt.key, form);
  return form;
}

export function createQuestions(
  current: () => boolean,
  send: (payload: {
    key: string;
    nonce: string;
    action: "answer" | "skip";
    answers?: Answer[];
  }) => Promise<void>,
  refresh: () => void,
  session: () => string | null = () => null,
) {
  const node = el("section", "ask-card");
  node.hidden = true;
  node.tabIndex = -1;
  node.dataset.nativeChatQuestionCard = "";
  node.setAttribute("role", "group");
  const heading = el("div", "ask-heading");
  const list = el("div", "ask-list");
  const free = el("label", "ask-free");
  const field = el("textarea");
  field.rows = 1;
  field.dataset.nativeChatAnswerField = "";
  field.placeholder = "답변을 입력하세요";
  field.setAttribute("aria-label", field.placeholder);
  free.append(el("span", "ask-number"), field);
  const footer = el("div", "ask-footer");
  const note = el("span", "ask-error");
  note.setAttribute("role", "status");
  const confirm = el("button", "ask-confirm");
  confirm.type = "button";
  footer.append(note, confirm);

  let attachments: ReturnType<typeof createAttachments> | undefined;
  let prompt: QuestionPrompt | undefined;
  let form: Form;
  let enabled = false,
    busy = false,
    folded = false,
    composing = false,
    disposed = false;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const rows: HTMLButtonElement[] = [];
  const blocked = () =>
    !prompt || !!prompt.pending || !enabled || disposed || busy || !!node.hidden;
  const interactive = () => !blocked() && current() && node.isConnected && !document.hidden;
  const answered = (i: number) => {
    const choice = form.choices[i];
    return !!(
      choice.selected.length ||
      choice.files?.length ||
      typedAnswer(choice, prompt?.questions[i]) !== undefined
    );
  };
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
  }
  function issue(text = "") {
    note.textContent = text;
    note.hidden = !text;
  }
  function dimensions() {
    field.style.height = "auto";
    const multiline = !!prompt?.questions[form.index].multiline;
    field.rows = multiline ? 3 : 1;
    field.style.height =
      Math.min(multiline ? 240 : 120, Math.max(multiline ? 64 : 20, field.scrollHeight)) + "px";
  }
  function paint() {
    if (!prompt || node.hidden) return;
    const { index, choices } = form;
    const q = prompt.questions[index],
      choice = choices[index];
    const last = index === choices.length - 1;
    const skip =
      prompt.kind === "async" &&
      !answered(index) &&
      (!last || !choices.some((_, i) => answered(i)));
    const missing =
      prompt.kind === "blocking" &&
      prompt.questions.some((item, i) => !item.skippable && i !== index && !answered(i));
    confirm.textContent = prompt.pending
      ? "전달 확인 중…"
      : busy
        ? "전송 중…"
        : skip
          ? "건너뛰기"
          : last && !missing
            ? "제출"
            : "다음";
    confirm.classList.toggle("skip", skip);
    const required = prompt.kind === "blocking" && !q.skippable;
    confirm.disabled =
      blocked() ||
      (required && !answered(index)) ||
      (last && !skip && !choices.some((_, i) => answered(i)));
    field.disabled = blocked();
    attachments?.setDisabled(blocked());
    node.setAttribute("aria-busy", String(busy || !!prompt.pending));
    for (const control of heading.querySelectorAll<HTMLButtonElement>(".ask-control"))
      control.disabled = blocked() || control.dataset.end === "true";
    rows.forEach((button, i) => {
      button.disabled = blocked();
      const selected = choice.selected.includes(i);
      button.setAttribute("aria-pressed", String(selected));
      button.firstElementChild!.replaceChildren(selected ? glyph(check) : String(i + 1));
      const preview = button.querySelector<HTMLElement>("pre");
      if (preview) preview.hidden = !selected;
    });
    free.hidden = folded || !q.allowText;
    list.hidden = folded || !q.options.length;
    footer.hidden = folded;
    const typed = choice.typed && typedAnswer(choice, q) !== undefined;
    free.classList.toggle("picked", typed);
    free.firstElementChild!.replaceChildren(
      glyph(typed ? check : "m4 16 13-13 4 4-13 13-5 1zM14 6l4 4"),
    );
  }
  async function submit(action: "answer" | "skip") {
    cancel();
    if (!interactive() || !prompt) return;
    const { key } = prompt;
    if (action === "skip" && prompt.kind !== "async") return;
    if (action === "answer" && prompt.kind === "blocking") {
      const missing = prompt.questions.findIndex((q, i) => !q.skippable && !answered(i));
      if (missing >= 0) {
        go(missing);
        return;
      }
    }
    const answers = answerValues(form.choices, prompt.questions);
    const files = action === "answer" ? form.choices.flatMap((c) => c.files ?? []) : [];
    const sizes = form.choices.map((c) => c.files?.length ?? 0);
    const hadFocus = node.contains(document.activeElement);
    if (action === "answer" && new TextEncoder().encode(JSON.stringify(answers)).length > 56000) {
      issue("답변을 조금 줄여 주세요.");
      return;
    }
    busy = true;
    issue();
    paint();
    try {
      const submitAnswers = () =>
        send({ key, nonce: newId(), action, ...(action === "answer" ? { answers } : {}) });
      if (files.length) {
        const id = session();
        if (!id) throw Error("unavailable");
        await withUploads(
          id,
          files,
          async (parts) => {
            if (!parts.every((p): p is string => typeof p === "string"))
              throw Error("invalid_params");
            let at = 0;
            for (const [i, count] of sizes.entries()) {
              if (count) answers[i].attachments = parts.slice(at, at + count);
              at += count;
            }
            return submitAnswers();
          },
          async () => {
            if (disposed || !enabled || prompt?.key !== key || prompt.pending || session() !== id)
              throw Object.assign(Error("conflict"), { code: "conflict" });
          },
        );
      } else await submitAnswers();
      if (disposed || prompt?.key !== key) return;
      // Async sends can be rejected or withdrawn after the host receives them.
      if (action === "skip" || prompt.kind === "blocking") draftForms.delete(key);
      node.hidden = true;
      if (hadFocus)
        requestAnimationFrame(() => {
          if (disposed || !current() || !node.hidden || document.activeElement !== document.body)
            return;
          node.parentElement
            ?.querySelector<HTMLTextAreaElement>(".compose textarea:enabled")
            ?.focus({ preventScroll: true });
        });
    } catch (e) {
      if (disposed || prompt?.key !== key) return;
      const code = (e as { code?: string })?.code;
      issue(
        code === "conflict"
          ? "질문이 바뀌었어요. 새 질문을 확인하세요."
          : code === "too_large"
            ? "답변을 조금 줄여 주세요."
            : "응답을 확인하지 못했어요. 원본 채팅을 확인하세요.",
      );
    } finally {
      if (!disposed && prompt?.key === key) {
        busy = false;
        paint();
        refresh();
      }
    }
  }
  function proceed() {
    cancel();
    if (!interactive() || !prompt || confirm.disabled) return;
    if (form.index < form.choices.length - 1) go(form.index + 1);
    else void submit(form.choices.some((_, i) => answered(i)) ? "answer" : "skip");
  }
  function pick(i: number, enter = false) {
    if (!interactive() || !prompt) return;
    const q = prompt.questions[form.index];
    const choice = form.choices[form.index];
    if (!q.options[i]) return;
    cancel();
    issue();
    const picked = choice.selected.includes(i);
    const preview = !q.multi && q.options.some((o) => o.preview);
    if (picked && !q.multi && (enter || preview)) {
      if (enter) proceed();
      return;
    }
    if (q.multi)
      choice.selected = picked ? choice.selected.filter((n) => n !== i) : [...choice.selected, i];
    else {
      choice.typed = false;
      choice.selected = picked ? [] : [i];
    }
    paint();
    if (!q.multi && !picked && !preview) timer = setTimeout(proceed, 200);
  }
  function go(i: number) {
    if (!prompt || !prompt.questions[i] || blocked()) return;
    cancel();
    form.index = i;
    issue();
    draw();
    node.focus({ preventScroll: true });
  }
  function draw() {
    if (!prompt) return;
    const { questions, kind } = prompt;
    const { index } = form;
    const q = questions[index];
    const title = el("div", "ask-title");
    markdown(title, q.title);
    const nav = el("div", "ask-nav");
    function control(label: string, icon: string, run: () => void, atEnd = false) {
      const b = el("button", "ask-control");
      b.type = "button";
      b.title = label;
      b.setAttribute("aria-label", label);
      b.dataset.end = String(atEnd);
      b.append(glyph(icon));
      b.onclick = (e) => {
        if (e.isTrusted && interactive()) {
          cancel();
          run();
        }
      };
      nav.append(b);
    }
    if (questions.length > 1) {
      nav.append(el("span", "", index + 1 + " / " + questions.length));
      control("이전 질문", "m15 6-6 6 6 6", () => go(index - 1), index === 0);
      control("다음 질문", "m9 6 6 6-6 6", () => go(index + 1), index === questions.length - 1);
    }
    if (kind === "async") control("취소", "M6 6l12 12M18 6 6 18", () => void submit("skip"));
    else
      control(
        folded ? "질문 펼치기" : "질문 접기",
        folded ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6",
        () => {
          folded = !folded;
          draw();
          node.focus();
        },
      );
    node.setAttribute("aria-label", q.title);
    node.dataset.nativeChatQuestionOptions = String(q.options.length);
    heading.replaceChildren(
      glyph(
        "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01",
      ),
      title,
      nav,
    );
    rows.length = 0;
    q.options.forEach((option, i) => {
      const row = el("button", "ask-choice");
      row.type = "button";
      const { shown, recommended } = choiceLabel(option.label);
      const text = el("span", "ask-option-text", shown);
      if (recommended) text.append(el("span", "ask-recommended", "추천"));
      if (option.description) text.append(el("span", "ask-description", option.description));
      if (option.preview) text.append(el("pre", "ask-preview", option.preview));
      row.append(el("span", "ask-number"), text);
      row.onclick = (e) => {
        if (e.isTrusted) pick(i);
      };
      rows.push(row);
    });
    list.replaceChildren(...rows);
    field.placeholder = q.placeholder || "답변을 입력하세요";
    field.setAttribute("aria-label", field.placeholder);
    field.value = form.choices[index].text;
    attachments?.dispose();
    attachments?.node.remove();
    attachments?.button.remove();
    attachments = undefined;
    if (kind === "blocking" && q.allowFiles && q.allowText && !folded && session()) {
      const choice = form.choices[index];
      const controls = createAttachments(field, node, () => {
        cancel();
        const files = controls.items();
        if (files.length > 10) {
          controls.reset(choice.files ?? []);
          issue("답변마다 파일 10개까지 첨부할 수 있어요.");
          return;
        }
        issue();
        choice.files = files;
        paint();
      });
      attachments = controls;
      controls.button.addEventListener("pointerdown", cancel);
      controls.button.addEventListener("click", cancel);
      controls.reset(choice.files ?? []);
      footer.prepend(controls.button);
      node.insertBefore(controls.node, footer);
    }
    node.scrollTop = 0;
    paint();
    dimensions();
  }
  free.addEventListener("pointerdown", cancel);
  free.addEventListener("click", (e) => {
    if (!prompt || !e.isTrusted || blocked()) return;
    cancel();
    const choice = form.choices[form.index];
    if (choice.text.trim()) {
      choice.typed = true;
      if (!prompt.questions[form.index].multi) choice.selected = [];
      paint();
    }
  });
  field.addEventListener("blur", () => {
    composing = false;
  });
  node.addEventListener("dragenter", cancel);
  field.addEventListener("paste", cancel);
  field.addEventListener("compositionstart", () => {
    composing = true;
    cancel();
  });
  field.addEventListener("compositionend", () => {
    composing = false;
  });
  field.oninput = () => {
    if (!prompt || blocked()) return;
    cancel();
    issue();
    const choice = form.choices[form.index];
    if (!prompt.questions[form.index].multiline && /[\r\n\u2028\u2029]/.test(field.value)) {
      const at = field.selectionEnd;
      field.value = field.value.replace(/[\r\n\u2028\u2029]/g, " ");
      field.setSelectionRange(at, at);
    }
    choice.text = field.value;
    choice.typed = !!choice.text.trim();
    if (choice.typed && !prompt.questions[form.index].multi) choice.selected = [];
    paint();
    dimensions();
  };
  confirm.onclick = (e) => {
    if (e.isTrusted) proceed();
  };
  function keydown(e: KeyboardEvent) {
    if (
      e.defaultPrevented ||
      !e.isTrusted ||
      !interactive() ||
      !prompt ||
      e.isComposing ||
      composing ||
      e.keyCode === 229 ||
      e.metaKey ||
      e.altKey ||
      e.ctrlKey
    )
      return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (
      !node.contains(target) &&
      (!/^[1-9]$/.test(e.key) || target.closest("textarea,input,[contenteditable=true],button"))
    )
      return;
    const typed = target === field;
    if (e.key === "Escape" && node.contains(target)) {
      cancel();
      if (prompt.kind === "blocking") {
        folded = !folded;
        draw();
        node.focus();
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (folded || e.shiftKey) return;
    const row = rows.indexOf(target as HTMLButtonElement);
    if (!typed && /^[1-9]$/.test(e.key) && rows[Number(e.key) - 1]) {
      e.preventDefault();
      if (!e.repeat) {
        const i = Number(e.key) - 1;
        const q = prompt.questions[form.index];
        if (!q.multi && q.options.some((o) => o.preview)) {
          cancel();
          rows[i].focus();
        } else pick(i);
      }
    } else if (e.key === "Enter" && (typed || row >= 0 || target === node)) {
      if (typed && prompt.questions[form.index].multiline) return;
      e.preventDefault();
      if (!e.repeat) {
        if (row >= 0) pick(row, true);
        else if (answered(form.index)) proceed();
      }
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const up = e.key === "ArrowUp";
      if (
        typed &&
        (field.selectionStart !== field.selectionEnd ||
          field.selectionStart !== (up ? 0 : field.value.length))
      )
        return;
      const stops: HTMLElement[] = free.hidden ? [...rows] : [...rows, field];
      if (!stops.length) return;
      e.preventDefault();
      cancel();
      const i = stops.indexOf(target);
      stops[
        i === -1 ? (up ? stops.length - 1 : 0) : (i + (up ? -1 : 1) + stops.length) % stops.length
      ].focus();
    } else if (!typed && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      if (!e.repeat) go(form.index + (e.key === "ArrowLeft" ? -1 : 1));
    }
  }
  return {
    node,
    keydown,
    update(next: QuestionPrompt | undefined, canAnswer: boolean) {
      const availabilityChanged = enabled !== canAnswer;
      enabled = canAnswer;
      if (!enabled) cancel();
      if (node.hidden && next === prompt) return;
      if (next?.key === prompt?.key && (!next || !node.hidden)) {
        const changed = next?.pending !== prompt?.pending;
        prompt = next;
        if (next?.pending) cancel();
        if (prompt && (availabilityChanged || changed)) paint();
        return;
      }
      cancel();
      busy = false;
      composing = false;
      issue();
      prompt = next;
      folded = false;
      node.hidden = !next;
      if (!next) {
        attachments?.dispose();
        attachments?.button.remove();
        attachments = undefined;
        node.replaceChildren();
        list.replaceChildren();
        field.value = "";
        heading.replaceChildren();
        return;
      }
      node.replaceChildren(heading, list, free, footer);
      form = formFor(next);
      draw();
      // Blocking questions replace the active composer. Async cards never steal focus.
      if (
        next.kind === "blocking" &&
        current() &&
        node.closest(".pane")?.contains(document.activeElement)
      ) {
        if (!next.questions[form.index].options.length && next.questions[form.index].allowText)
          field.focus({ preventScroll: true });
        else node.focus({ preventScroll: true });
      }
    },
    blocking: () => !!prompt && !node.hidden && prompt.kind === "blocking",
    dispose() {
      disposed = true;
      attachments?.dispose();
      cancel();
    },
  };
}

export const questionCss = `
.ask-card{--ask-color:var(--orca-chat-foreground,var(--fg));--ask-fill:color-mix(in srgb,var(--fg) 5%,var(--bg));color:var(--ask-color);background:var(--bg);border:1px solid color-mix(in srgb,var(--accent) 28%,transparent);border-radius:12px;box-shadow:0 1px 3px #0001;outline:none;max-height:clamp(132px,calc(100cqh - 228px),55cqh);min-width:0;overflow:auto;scrollbar-width:thin;overscroll-behavior:contain;margin-bottom:8px;font:14px/20px var(--app-font);letter-spacing:.01em}
.ask-heading{display:flex;align-items:flex-start;gap:6px;flex-wrap:wrap;background:color-mix(in srgb,var(--accent) 9%,var(--bg));padding:8px 6px 8px 14px;min-height:36px}
.ask-heading>svg{margin-top:3px;width:14px;height:14px;color:var(--accent)}
.ask-title{flex:1;min-width:min(19ch,calc(100% - 54px));font-weight:500;overflow-wrap:anywhere;user-select:text}
.ask-title p{margin:0}.ask-title p+p{margin-top:8px}
.ask-title :is(ol,ul){padding-left:20px;margin-block:4px}
.ask-title .md-link{display:inline;white-space:normal;padding:0;vertical-align:baseline;overflow-wrap:anywhere;text-decoration:underline;color:var(--orca-chat-link,light-dark(#094d9c,#8abafa))}
.ask-title :is(pre,code){white-space:pre-wrap;font:12px/18px var(--code-font)}
.ask-nav{display:flex;align-items:center;gap:4px;justify-content:flex-end;flex-wrap:wrap;margin-left:auto;font-size:12px;color:var(--muted)}
.ask-control{width:24px;height:24px;padding:0}
.ask-list{display:flex;flex-direction:column;gap:6px;padding:10px 14px 4px}
.ask-choice,.ask-free{display:flex;align-items:flex-start;gap:10px;justify-content:flex-start;text-align:left;white-space:normal;border-radius:10px;background:var(--ask-fill);padding:10px 12px;width:100%;min-width:0}
.ask-choice:enabled:hover{background:color-mix(in srgb,var(--fg) 8%,var(--bg))}
.ask-choice:focus-visible,.ask-free:focus-within{outline:2px solid color-mix(in srgb,var(--fg) 45%,transparent);outline-offset:2px}
.ask-number{flex:none;width:22px;height:22px;display:flex;align-items:center;justify-content:center;border-radius:6px;font-size:12px;font-weight:600;background:var(--bg);box-shadow:inset 0 0 0 1px var(--line)}
.ask-number svg{width:14px;height:14px;stroke-width:2}
.ask-choice[aria-pressed=true],.ask-free.picked{box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--fg) 45%,transparent)}
.ask-choice[aria-pressed=true] .ask-number,.picked .ask-number,.ask-confirm{background:var(--accent);color:var(--orca-primary-foreground,var(--bg))}
.ask-option-text{min-width:0;overflow-wrap:anywhere;font-size:14px;font-weight:500}
.ask-description{display:block;margin-top:2px;color:var(--muted);font-size:13px;font-weight:400}
.ask-recommended{display:inline-block;border-radius:20px;margin-left:6px;padding-inline:6px;font-size:11px;line-height:16px;font-weight:600;color:var(--success);background:color-mix(in srgb,var(--success) 16%,transparent)}
.ask-preview{margin:6px 0 0;white-space:pre-wrap;font-size:12px}
.ask-free{margin:8px 14px 0;width:auto;padding-block:8px}
.ask-free:not(.picked) .ask-number{box-shadow:none;background:none;color:var(--muted)}
.ask-free textarea[rows="3"]{min-height:64px;max-height:240px}.ask-footer .attachment-trigger{margin-right:auto}.ask-card>.attachment-list{padding:5px 14px 0}.ask-free textarea{min-width:0;min-height:20px;max-height:120px;padding:1px 0;resize:none;line-height:20px;scrollbar-width:thin}
.ask-footer{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 14px 14px}
.ask-error{min-width:0;font-size:12px;color:var(--danger);overflow-wrap:anywhere}
.ask-confirm{flex:none;min-width:92px;height:32px;padding:0 12px;border-radius:10px;font-weight:600}
.ask-confirm:enabled:hover{background:color-mix(in srgb,var(--accent) 90%,var(--bg));color:var(--orca-primary-foreground,var(--bg))}
.ask-confirm.skip{color:var(--fg);background:none;border:1px solid var(--line)}
.ask-confirm.skip:enabled:hover{color:var(--fg);background:var(--hover)}
@container(max-width:310px){.ask-heading{padding-left:9px}.ask-list,.ask-footer{padding-inline:8px}.ask-choice,.ask-free{gap:7px;padding-inline:8px}.ask-free{margin-inline:8px}}
`;
