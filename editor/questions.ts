import { glyph } from "./glyph";
import { element as el, markdown } from "./markdown";
import { workspaceAction } from "./queue";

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
    skippable?: boolean;
  }[];
};
type Question = QuestionPrompt["questions"][number];

export function choiceLabel(label: string) {
  const shown = label.replace(/\s*\(recommended\)\s*$/i, "");
  return { shown: shown || label, recommended: !!shown && shown !== label };
}

export function questionHint(question: Question) {
  return [
    question.header,
    question.multi && "복수 선택",
    question.allowText && (question.options.length ? "직접 입력 가능" : "직접 입력"),
    question.skippable && "건너뛰기 가능",
  ]
    .filter(Boolean)
    .join(" · ");
}

function questionRow(question: Question, index: number, questions: Question[]) {
  const row = el("section", "ask-question");
  const heading = el("div", "ask-heading");
  const title = el("div", "ask-title");
  const hint = questionHint(question);
  const position = questions.length > 1 ? `질문 ${index + 1} / ${questions.length}` : "";
  const caption = [position, hint].filter(Boolean).join(" · ");
  if (caption) title.append(el("div", "ask-hint", caption));
  markdown(title, question.title);
  heading.append(
    glyph(
      "M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01",
    ),
    title,
  );
  row.append(heading);
  if (!question.options.length) return row;
  const list = el("ol", "ask-list");
  question.options.forEach((option, i) => {
    const choice = el("li", "ask-choice");
    const { shown, recommended } = choiceLabel(option.label);
    const text = el("div", "ask-option-text", shown);
    if (recommended) text.append(el("span", "ask-recommended", "추천"));
    if (option.description) text.append(el("div", "ask-description", option.description));
    if (option.preview) text.append(el("pre", "ask-preview", option.preview));
    const number = el("span", "ask-number", String(i + 1));
    number.setAttribute("aria-hidden", "true");
    choice.append(number, text);
    list.append(choice);
  });
  row.append(list);
  return row;
}

export function createQuestions(openWorkspace: () => Promise<void>) {
  const node = el("section", "ask-card");
  node.hidden = true;
  node.tabIndex = -1;
  node.dataset.nativeChatQuestionCard = "";
  node.setAttribute("role", "group");
  node.setAttribute("aria-label", "에이전트 질문");
  const body = el("div", "ask-body");
  const footer = el("div", "ask-footer");
  const status = el("span", "ask-status");
  status.setAttribute("role", "status");
  const action = workspaceAction(openWorkspace, "원본 채팅에서 질문에 답변하세요.");
  footer.append(status, action.open);
  node.append(body, footer, action.notice);

  let prompt: QuestionPrompt | undefined;
  function update(next: QuestionPrompt | undefined, canOpen: boolean) {
    action.update(canOpen ? next?.key : undefined);
    if (next === prompt) return;
    node.hidden = !next;
    if (prompt?.key !== next?.key) {
      body.replaceChildren(...(next?.questions ?? []).map(questionRow));
      body.scrollTop = 0;
    }
    if (next) {
      const message = next.pending ? "답변 확인 중" : "원본 채팅에서 답변하세요.";
      if (status.textContent !== message) status.textContent = message;
    }
    prompt = next;
  }
  return { node, update, blocking: () => prompt?.kind === "blocking" };
}

export const questionCss = `
.ask-card{color:var(--orca-chat-foreground,var(--fg));background:var(--bg);border:1px solid color-mix(in srgb,var(--accent) 28%,transparent);border-radius:12px;box-shadow:0 1px 3px #0001;min-width:0;margin-bottom:8px;overflow:hidden;font:14px/20px var(--app-font);letter-spacing:.01em}
.ask-card:focus-visible{outline:1px solid var(--accent);outline-offset:-1px}
.ask-body{max-height:clamp(84px,calc(100cqh - 265px),44cqh);overflow:auto;scrollbar-width:thin;overscroll-behavior:contain;user-select:text;overflow-wrap:anywhere}
.ask-question+.ask-question{border-top:1px solid var(--line)}
.ask-heading{display:flex;align-items:flex-start;gap:6px;background:color-mix(in srgb,var(--accent) 9%,var(--bg));padding:8px 12px}
.ask-heading>svg{margin-top:3px;width:14px;height:14px;color:var(--accent)}
.ask-hint,.ask-status{font:12px/18px var(--app-font);color:var(--muted)}
.ask-title{min-width:0;font-weight:500}
.ask-title p{margin:0}.ask-title p+p{margin-top:8px}
.ask-title :is(h1,h2,h3,h4,h5,h6){margin:0;font:inherit;font-weight:600}
.ask-title blockquote{margin:4px 0;border-left:2px solid var(--line);padding-left:8px}
.ask-title :is(ol,ul){padding-left:20px;margin-block:4px}
.ask-title .md-link{display:inline;white-space:normal;padding:0;vertical-align:baseline;overflow-wrap:anywhere;text-decoration:underline;color:var(--orca-chat-link,light-dark(#094d9c,#8abafa))}
.ask-title :is(pre,code),.ask-preview{white-space:pre-wrap;font:12px/18px var(--code-font)}
.ask-title .md-table{overflow-x:auto}
.ask-list{display:flex;flex-direction:column;gap:4px;padding:8px 12px;margin:0}
.ask-choice{display:flex;align-items:flex-start;gap:8px;border-radius:8px;background:color-mix(in srgb,var(--fg) 5%,var(--bg));padding:7px 9px}
.ask-number{flex:none;min-width:20px;text-align:center;border-radius:5px;font-size:12px;font-weight:600;background:var(--bg);box-shadow:inset 0 0 0 1px var(--line)}
.ask-option-text{min-width:0;font-weight:500;white-space:pre-wrap}
.ask-description{margin-top:2px;color:var(--muted);font-size:13px;font-weight:400}
.ask-recommended{display:inline-block;border-radius:20px;margin-left:6px;padding-inline:6px;font-size:11px;line-height:16px;font-weight:600;color:var(--success);background:color-mix(in srgb,var(--success) 16%,transparent)}
.ask-preview{margin:4px 0 0}
.ask-footer{display:flex;align-items:center;flex-wrap:wrap;gap:4px;padding:6px 12px;border-top:1px solid var(--line)}
.ask-footer .workspace-jump{margin-left:auto;padding:6px 9px;border-radius:8px;color:var(--orca-primary-foreground,var(--bg));background:var(--accent)}
.ask-footer .workspace-jump:enabled:hover{color:var(--orca-primary-foreground,var(--bg));background:color-mix(in srgb,var(--accent) 90%,var(--bg))}
.ask-footer .workspace-jump:focus-visible{outline-color:var(--orca-primary-foreground,var(--bg));outline-offset:-3px}
@container(max-width:310px){.ask-heading,.ask-list,.ask-footer{padding-inline:8px}.ask-choice{gap:6px;padding-inline:7px}}
`;
