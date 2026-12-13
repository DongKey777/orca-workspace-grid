import { glyph } from "./glyph";
import { element as el } from "./markdown";
import { statusLabel, type Session } from "./protocol";
import { transcriptCss } from "./transcript";

const paths = {
  branch:
    "M6 3v12 M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M18 9a9 9 0 0 1-9 9",
  activity: "M2 12h5l3-8 4 16 3-8h5",
  zoom: "M8 4H4v4 M16 4h4v4 M4 16v4h4 M20 16v4h-4",
  shrink: "M4 8h4V4 M20 8h-4V4 M4 16h4v4 M20 16h-4v4",
  panels: "M3 4h18v16H3z M12 4v16 M12 12h9",
  queued: "M4 5h16M4 11h10M4 17h6M17 13v8M13 17h8",
  reset: "M4 4h16v16H4z M12 4v16",
  grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  swap: "m6 9 6 6 6-6",
  close: "M6 6l12 12 M18 6 6 18",
  send: "M12 19V5 M5 12l7-7 7 7",
  stop: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z",
  down: "M12 5v14 M5 12l7 7 7-7",
  plus: "M12 5v14M5 12h14",
  sync: "M20 11a8 8 0 1 0-2 6 M20 4v7h-7",
  search: "M19 19l-4-4 M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
};
export function icon(key: keyof typeof paths) {
  return glyph(paths[key]);
}
export function button(label: string, css: string, glyph?: keyof typeof paths) {
  const b = el("button", css);
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  if (glyph) b.append(icon(glyph));
  else b.textContent = label;
  return b;
}
export function title(s: Session) {
  return s.title || s.workspace || s.agent || "채팅";
}
export function subtitle(s: Session) {
  return [s.project, s.workspace, s.agent]
    .filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i)
    .join(" · ");
}
export function dot(state: string) {
  const n = el("span", "dot");
  n.dataset.state = state;
  n.title = statusLabel(state);
  return n;
}

export function style(extras: string) {
  const css = el("style");
  css.textContent =
    `
 @font-face{font-family:"Geist";src:url("./Geist-Variable.woff2") format("woff2");font-weight:100 900;font-style:normal;font-display:swap}
 :root{--app-font:var(--orca-font-sans,"Geist",-apple-system,system-ui,sans-serif);--chat-font:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;--chat-canvas:light-dark(var(--bg),color-mix(in srgb,var(--fg) 5%,var(--bg)));--chat-ui-size:14px;--code-font:var(--orca-font-mono,ui-monospace,SFMono-Regular,Menlo,monospace);--chat-size:13px;--chat-line:20px;--code-size:12px;--reader-width:46rem;--bg:var(--orca-background,#fff);--fg:var(--orca-foreground,#252525);--muted:var(--orca-muted-foreground,#737373);--line:var(--orca-border,color-mix(in srgb,var(--fg) 15%,transparent));--hover:var(--orca-accent,color-mix(in srgb,var(--fg) 7%,var(--bg)));--accent:var(--orca-primary,var(--fg));--danger:var(--orca-destructive,#d14a40);--success:light-dark(#188254,#66cd9d)}
 :root.dark{color-scheme:dark} :root.light{color-scheme:light}
 *{box-sizing:border-box}
 body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 var(--app-font);letter-spacing:.01em;-webkit-font-smoothing:antialiased;height:100vh;display:flex;flex-direction:column;overflow:hidden}
 button,input,textarea{font:inherit;color:inherit;background:transparent;border:none;outline:none}
 button{cursor:pointer;display:inline-flex;align-items:center;justify-content:center;border-radius:6px;padding:4px 7px;gap:5px;white-space:nowrap;user-select:none}
 button:disabled{opacity:.46;cursor:default}
 button:enabled:hover,.result.pointed{background:var(--hover);color:var(--fg)}
 button:focus-visible{outline:1px solid var(--accent);outline-offset:-1px}
 svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round;flex-shrink:0}
 [hidden]{display:none!important}
 .pane-head,.meta{display:flex;align-items:center;gap:4px}
  .icon{padding:4px;color:var(--muted);flex-shrink:0}
 .recent{color:var(--muted);font-size:12px;white-space:nowrap}
 .status{font-size:12px;color:var(--danger);padding:5px 10px;border-bottom:1px solid var(--line)}
 .grid-frame{display:flex;position:relative;flex:1;min-height:0}
 .stage{min-height:0;min-width:0;flex:1;overflow:auto}
 @media(max-width:759px){.grid-frame .session-rail{position:absolute;inset:0 auto 0 0;z-index:12;max-width:100%;box-shadow:3px 0 14px color-mix(in srgb,var(--fg) 7%,transparent)}}
 .grid{height:100%;position:relative}
 .pane{display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden;container-type:size}
 .pane-head{height:36px;flex:none;border-bottom:1px solid var(--line);font-size:12px}
 .choose{min-width:0;padding:4px 8px;color:var(--muted);margin-right:auto}

 .choose svg{height:13px;width:13px;color:var(--muted)}
 .clip{white-space:nowrap;overflow:hidden;min-width:0;text-overflow:ellipsis;display:block}
 .dot{display:inline-block;width:7px;height:7px;flex:none;border-radius:50%;background:var(--muted);opacity:.58}
 .dot[data-state=working]{background:var(--success);opacity:1}
 .dot[data-state=waiting],.dot[data-state=blocked]{background:light-dark(#ad6a09,#f4b961);opacity:1}
 .dot[data-state=failed]{background:var(--danger);opacity:1}
 .empty{display:grid;flex:1;place-items:center;color:var(--muted);min-height:0}
 .pick{padding:6px 12px;border:1px solid var(--line);font-size:12px}
 .pane{background:var(--chat-canvas)}
 .pane-head,.empty{background:var(--bg)}
 .body,.foot{font-family:var(--chat-font);letter-spacing:0}
 .body{position:relative;min-height:0;flex:1}
 .transcript{height:100%;overflow:auto;scrollbar-width:thin;overscroll-behavior:contain;margin:auto}
 .history-status{position:absolute;top:4px;left:50%;transform:translateX(-50%);z-index:1;pointer-events:none;width:max-content;max-width:calc(100% - 24px);padding:3px 9px;border-radius:8px;background:var(--chat-canvas);color:var(--muted);font-size:12px;text-align:center;box-shadow:0 1px 4px #0001}
 .body:has(>.find-dock:not([hidden]))>.history-status{top:44px}
 .latest{position:absolute;bottom:10px;left:50%;transform:translateX(-50%);border:1px solid var(--line);border-radius:50%;background:var(--bg);box-shadow:0 1px 5px #0001;width:29px;height:29px}
 .foot{flex:none;width:calc(100% - 24px);margin:0 auto;max-height:calc(100cqh - 46px);overflow-y:auto;scrollbar-width:thin}
 textarea{display:block;resize:none;min-height:22px;width:100%;padding:0;line-height:20px;max-height:min(18vh,140px);overflow-y:auto}
 ::placeholder{color:var(--muted)}
 .meta{font-size:11px;color:var(--muted);margin-top:4px;min-width:0}
 .where{flex:1}
 .chat-context{display:flex;align-items:center;height:28px;gap:4px;color:var(--muted);font-size:12px}
 .chat-context button{padding:4px 6px;min-width:0;gap:5px}
 .chat-context svg{width:13px;height:13px}
 .chat-context .context-workspace{justify-content:flex-start}
 .chat-context .context-stream{margin-left:auto;flex:none}
 .chat-context .context-stream[aria-pressed=true]{color:var(--fg)}
 .foot:has(.chat-context:not([hidden])){padding-bottom:2px}
 @container(max-height:429px){.chat-context{display:none}.pane .foot:has(.chat-context:not([hidden])){padding-bottom:6px}}
 .compose :is(.stop,.send){width:32px;height:32px;border-radius:50%;padding:0;flex:none;transition:background-color .15s}
 .compose .send{color:var(--orca-primary-foreground,var(--bg));background:var(--accent)}
 .compose .send:enabled:hover{color:var(--orca-primary-foreground,var(--bg));background:color-mix(in srgb,var(--accent) 90%,transparent)}
 .compose .stop{color:var(--orca-secondary-foreground,var(--fg));background:var(--orca-secondary,var(--hover))}
 .compose .stop:enabled:hover{color:var(--orca-secondary-foreground,var(--fg));background:color-mix(in srgb,var(--orca-secondary,var(--hover)) 80%,transparent)}
 .compose :is(.send,.stop):disabled{color:var(--muted);background:color-mix(in srgb,var(--fg) 12%,transparent);opacity:1}
 .compose .send svg{width:16px;height:16px;stroke-width:2}
 .compose .stop svg{width:14px;height:14px;fill:currentColor;stroke-width:2}
 .note{font-size:11px;padding:0 4px 5px;color:var(--muted);max-height:48px;overflow:auto}
 .error{color:var(--danger)}
 .pane-head{padding:5px 7px;gap:2px;user-select:none}
 .choose{cursor:pointer;touch-action:none;height:26px;max-width:calc(100% - 94px);border:1px solid transparent;background:color-mix(in srgb,var(--fg) 3.5%,var(--bg));font-weight:500}
 .choose[aria-expanded=true],.selected .choose{background:color-mix(in srgb,var(--fg) 9%,var(--bg));color:var(--fg)}
 .choose:active{cursor:grabbing}
 .pane-head .icon{width:24px;height:24px;opacity:.72}
 .pane-head .icon:hover,.pane-head .icon:focus-visible,.pane-head .icon[aria-expanded=true]{opacity:1}
 .pane-head .maximize{opacity:0}
 .pane-head:hover .maximize,.pane-head:focus-within .maximize,.zoomed .maximize{opacity:1}
 .pane-head .layout-trigger svg{width:16px;height:16px}
 .pane-head .grid-toggle:not([hidden])+.choose{max-width:calc(100% - 115px)}
 .pane-head .close svg{width:14px;height:14px}
 .pane.drag-over::after{content:"";position:absolute;inset:2px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--accent);background:color-mix(in srgb,var(--accent) 6%,transparent);pointer-events:none;z-index:6}
 .dragging .pane *{cursor:grabbing!important;user-select:none!important}
 .drag-origin .choose{opacity:.55}
 .empty-inner{display:flex;flex-direction:column;align-items:center;gap:6px}
 .empty .recent{font-size:11px;color:var(--muted)}
 .pane[data-unread=true] .choose::after{content:"";width:6px;height:6px;background:light-dark(#266ebb,#83bfff);border-radius:50%;flex:none}
 .dot[data-state=working]{animation:pulse 1.65s ease-in-out infinite}
 @keyframes pulse{50%{opacity:.45}}
 @media(prefers-reduced-motion:reduce){.dot[data-state=working]{animation:none}}
 .status{display:flex;align-items:center;gap:8px;justify-content:center}
 .foot{max-width:var(--reader-width);padding:8px 0 10px}
 .compose{--composer-faint:light-dark(var(--muted),color-mix(in srgb,var(--muted) 83%,var(--chat-canvas)));background:light-dark(var(--chat-canvas),color-mix(in srgb,var(--fg) 4%,transparent));border:1px solid light-dark(color-mix(in srgb,var(--fg) 11%,transparent),color-mix(in srgb,var(--fg) 9%,transparent));border-radius:14px;box-shadow:0 1px 2px #0000000d;padding:6px;contain:paint}
 .compose textarea{padding:4px 8px;color:color-mix(in srgb,var(--fg) 98%,var(--chat-canvas));font-family:var(--chat-font);font-size:var(--chat-size);line-height:var(--chat-line);min-height:48px;max-height:min(30cqh,calc(8lh + 8px))}
 .compose textarea::placeholder{color:var(--composer-faint)}
 .compose .meta{gap:6px;font-size:12px;min-height:32px;margin-top:2px;color:var(--composer-faint)}
 .where{font-size:min(var(--chat-size),calc(var(--chat-ui-size)*12/14));text-align:right}
 .note{padding:0 2px 5px;font-size:12px}
 .meta .state{font-size:11px;flex:none}
 .transcript{--gutter:calc(var(--step)*3);max-width:calc(var(--reader-width) + var(--gutter)*2);padding:calc(var(--step)*10) calc(var(--gutter) + 5px) calc(var(--step)*8)}
 @media(min-width:640px){.transcript{--gutter:calc(var(--step)*4)}}
 @container(min-width:512px){.transcript{--gutter:calc(var(--step)*9)}.foot{width:calc(100% - 32px)}}
 @container(max-height:540px){.compose textarea{min-height:28px}.foot{padding-block:4px 6px}}
 @container(max-height:330px){.foot:has(.queue[data-editing]) .compose{display:none}}
 .transcript .md-block code,.transcript .reply code,.transcript pre{font-family:var(--code-font)}
 .latest.has-unread{width:auto;gap:5px;padding-inline:10px;white-space:nowrap;border-radius:14px;font-size:12px}
 .ack{font-size:11px;text-decoration:underline}
 @container(max-width:340px){.compose :is(.stop,.send){width:26px;height:26px}.compose .meta{min-height:26px}}
 @container(max-width:300px){.pane-head{padding-inline:5px}.foot{width:calc(100% - 14px)}.compose{padding:6px 6px 4px}}
 @container(max-height:265px){.foot{padding-block:2px 5px}.compose{padding:4px 7px}.compose .meta{margin:0}}
 ` +
    transcriptCss +
    extras;
  document.head.append(css);
}
