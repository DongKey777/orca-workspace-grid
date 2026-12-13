export function run(args) {
  ObjC.import("ApplicationServices");
  ObjC.import("AppKit");
  ObjC.bindFunction("AXUIElementCreateApplication", ["id", ["int"]]);
  ObjC.bindFunction("AXUIElementCopyAttributeValue", ["int", ["id", "id", "id*"]]);
  ObjC.bindFunction("AXUIElementPerformAction", ["int", ["id", "id"]]);

  const pid = Number(args[0]),
    step = args[1];
  const abort = (code) => {
    throw new Error(code);
  };
  function get(el, key) {
    if (!el) return null;
    const ptr = Ref();
    return $.AXUIElementCopyAttributeValue(el, $(key), ptr) === 0 ? ptr[0] : null;
  }
  function value(el, key) {
    const v = get(el, key);
    return v == null ? null : ObjC.unwrap(v);
  }
  function children(el, key) {
    return value(el, key || "AXChildren") || [];
  }
  const role = (el) => value(el, "AXRole");
  function name(el) {
    const label =
      value(el, "AXTitle") ||
      value(el, "AXDescription") ||
      (role(el) === "AXStaticText" ? value(el, "AXValue") : null);
    return typeof label === "string" ? label.trim() : "";
  }
  const any = (en, ko) => [en, ko];
  const settings = any("Remote Orca Servers", "원격 Orca 서버");
  const share = any("Share this computer", "이 컴퓨터 공유");
  const shareAction = ["Share", "Manage", "공유", "관리"];
  const local = any("This computer", "이 컴퓨터");
  const destinations = [
    any("Another device", "다른 기기"),
    local,
    any("Custom address", "사용자 지정 주소"),
  ];
  const localOnly = any("Local-only link", "로컬 전용 링크");
  const create = any("Create link", "링크 만들기");
  const link = any("Access link", "액세스 링크");
  const done = any("Done", "완료");
  const back = any("Back to app", "앱으로 돌아가기");
  const close = any("Close settings", "설정 닫기");
  let app, window, web;
  function guard() {
    if (Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier) !== pid)
      abort("wrong_window");
    const win = get(app, "AXFocusedWindow");
    if (!win || !$.CFEqual(win, window) || value(win, "AXMinimized") === true)
      abort("wrong_window");
  }
  function press(el) {
    if (!el || Number(value(el, "AXEnabled")) !== 1) abort("ui_changed");
    guard();
    if ($.AXUIElementPerformAction(el, $("AXPress")) !== 0) abort("ui_changed");
  }
  function waitFor(check, ms, error = "timeout") {
    const limit = Date.now() + (ms || 4200);
    do {
      guard();
      const result = check();
      if (result) return result;
      delay(0.1);
    } while (Date.now() < limit);
    abort(error);
  }
  function find(root, match, limit) {
    const found = [],
      stack = [root];
    let count = 0;
    while (stack.length) {
      if (++count > (limit || 1800)) abort("ui_changed");
      const n = stack.pop(),
        r = role(n);
      if (!r) continue;
      if (match(n, r)) found.push(n);
      if (
        (r === "AXWebArea" && n !== root) ||
        [
          "AXStaticText",
          "AXTextField",
          "AXTextArea",
          "AXButton",
          "AXPopUpButton",
          "AXRadioButton",
          "AXImage",
          "AXLink",
          "AXTable",
          "AXOutline",
          "AXMenuItem",
        ].includes(r)
      )
        continue;
      const list = children(n);
      for (let i = list.length - 1; i >= 0; i--) stack.push(list[i]);
    }
    return found;
  }
  function unique(list) {
    if (list.length > 1) abort("ui_changed");
    return list[0] || null;
  }
  const buttons = (root, names) =>
    find(root, (n, r) => r === "AXButton" && names.includes(name(n)));
  const button = (root, names) => unique(buttons(root, names));
  function rootWeb() {
    return unique(find(window, (_, r) => r === "AXWebArea", 180));
  }
  function sharingControl() {
    web = rootWeb();
    if (!web) return null;
    const headings = find(web, (_, r) => r === "AXHeading").map(name);
    if (!headings.some((x) => settings.includes(x)) || !headings.some((x) => local.includes(x)))
      return null;
    const control = unique(
      find(web, (n, r) => {
        if (r !== "AXButton" && r !== "AXPopUpButton") return false;
        if (!shareAction.includes(name(n))) return false;
        const popup = value(n, "AXPopupValue");
        return popup === "dialog" || (r === "AXButton" && (!popup || popup === "false"));
      }),
    );
    return control && Number(value(control, "AXEnabled")) === 1 ? control : null;
  }
  function dialog() {
    const list = find(
      web,
      (n, r) =>
        r === "AXGroup" &&
        (value(n, "AXSubrole") === "AXApplicationDialog" ||
          value(n, "AXSubrole") === "AXDialog" ||
          value(n, "AXARIARole") === "dialog" ||
          value(n, "AXDOMAttributeRole") === "dialog"),
    );
    const d = unique(list);
    if (
      d &&
      !share.includes(name(d)) &&
      !find(d, (n, r) => r === "AXStaticText" && share.includes(name(n))).length
    )
      abort("ui_changed");
    return d;
  }
  function localState(d, after) {
    const radios = find(d, (_, r) => r === "AXRadioButton");
    const selected = unique(radios.filter((n) => local.includes(name(n))));
    if (!selected || radios.length !== 3) return null;
    if (
      radios.some(
        (n, i) =>
          !destinations[i].includes(name(n)) ||
          value(n, "AXValue") == null ||
          Number(value(n, "AXValue")) !== (i === 1 ? 1 : 0),
      )
    )
      return null;
    const labels = find(d, (_, r) => r === "AXStaticText").map(name);
    if (!labels.some((x) => localOnly.includes(x)) || !labels.includes("127.0.0.1")) return null;
    if (find(d, (_, r) => ["AXTextField", "AXComboBox", "AXPopUpButton"].includes(r)).length)
      abort("not_local");
    if (
      !after &&
      labels.some((x) =>
        /Not used yet|아직 사용되지 않음|Unused link expires|사용하지 않은 링크/i.test(x),
      )
    )
      abort("pending_link");
    if (!after && labels.some((x) => link.includes(x) || x.startsWith("orca://pair?")))
      abort("existing_link");
    return selected;
  }
  function openSettings() {
    const bar = get(app, "AXMenuBar");
    const menu = children(bar)[1];
    if (!menu) abort("wrong_window");
    const item = unique(
      find(
        menu,
        (n, r) =>
          r === "AXMenuItem" &&
          /^(설정|Settings|Preferences)(?:…|\.\.\.)?$/.test(name(n).split("\t")[0].trim()),
        150,
      ),
    );
    press(item);
    const pane = waitFor(() => {
      web = rootWeb();
      return web && button(web, settings);
    });
    press(pane);
    press(waitFor(sharingControl, 5500, "share_control"));
    const d = waitFor(dialog);
    const choice = waitFor(() =>
      unique(find(d, (n, r) => r === "AXRadioButton" && local.includes(name(n)))),
    );
    if (Number(value(choice, "AXValue")) !== 1) press(choice);
    waitFor(() => localState(d, false) && Number(value(button(d, create), "AXEnabled")) === 1);
    return "ready";
  }
  function issue() {
    const d = dialog();
    if (!d) abort("ui_changed");
    const b = button(d, create);
    const selected = localState(d, false);
    if (!selected || !b || Number(value(selected, "AXValue")) !== 1) abort("not_local");
    press(b);
    const code = waitFor(() => {
      if (!localState(d, true)) abort("not_local");
      const text = find(d, (_, r) => r === "AXStaticText").map(name);
      if (!text.some((v) => link.includes(v))) return null;
      return unique(
        text.filter((x) => /^orca:\/\/pair\?code=[a-zA-Z0-9_-]+$/.test(x) && x.length <= 32768),
      );
    }, 8500);
    // A completed offer is still valid if focus changes during the transition.
    // Never retry generation or press anything outside the original settings.
    try {
      press(button(d, done));
      const leave = waitFor(() => {
        web = rootWeb();
        return (
          web && !dialog() && button(web, settings) && (button(web, close) || button(web, back))
        );
      });
      press(leave);
    } catch {}
    return code;
  }
  try {
    if (!Number.isInteger(pid) || pid <= 1) abort("wrong_window");
    if (!$.AXIsProcessTrusted()) abort("not_trusted");
    const host = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (!host || ObjC.unwrap(host.bundleIdentifier) !== "com.stablyai.orca") abort("wrong_window");
    const bundle = ObjC.unwrap(host.bundleURL.path);
    if (
      ![
        "/Applications/Orca.app",
        ObjC.unwrap($.NSHomeDirectory()) + "/Applications/Orca.app",
      ].includes(bundle)
    )
      abort("wrong_window");
    app = $.AXUIElementCreateApplication(pid);
    if (step === "check") return "available";
    window = get(app, "AXFocusedWindow");
    if (!window) abort("wrong_window");
    guard();
    web = rootWeb();
    if (!web) abort("wrong_window");
    const raw = get(web, "AXURL");
    const url = raw && ObjC.unwrap(raw.absoluteString);
    if (
      !url ||
      decodeURIComponent(url.split(/[?#]/)[0]) !==
        "file://" + bundle + "/Contents/Resources/app.asar/out/renderer/index.html"
    )
      abort("wrong_window");
    if (step === "inspect") return "window";
    if (step === "open") return openSettings();
    if (step === "issue") return issue();
    abort("not_available");
  } catch (e) {
    if (step === "open" && e.message === "share_control") {
      try {
        web = rootWeb();
        if (
          web &&
          !dialog() &&
          find(web, (n, r) => r === "AXHeading" && settings.includes(name(n))).length === 1
        ) {
          press(button(web, close) || button(web, back));
        }
      } catch {}
    }
    return [
      "wrong_window",
      "not_trusted",
      "not_local",
      "pending_link",
      "existing_link",
      "timeout",
      "ui_changed",
      "share_control",
    ].includes(e.message)
      ? e.message
      : "not_available";
  }
}
