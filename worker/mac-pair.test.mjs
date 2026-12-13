import { assert, test } from "orca/testing";
import { runInNewContext } from "node:vm";
import { run } from "./mac-pair.mjs";

function openFixture({
  label = "관리",
  role = "AXPopUpButton",
  popup = "dialog",
  disabled = false,
  localHeading = true,
  duplicate = false,
} = {}) {
  const clicked = [];
  const node = (AXRole, AXTitle, attrs = {}) => ({ AXRole, AXTitle, AXEnabled: true, ...attrs });
  const control = node(role, label, { AXPopupValue: popup, AXEnabled: !disabled });
  const settings = "원격 Orca 서버";
  const web = node("AXWebArea", "", {
    AXURL: {
      absoluteString:
        "file:///Applications/Orca.app/Contents/Resources/app.asar/out/renderer/index.html",
    },
    AXChildren: [
      node("AXButton", settings),
      node("AXButton", "설정 닫기"),
      node("AXHeading", settings),
      node("AXHeading", localHeading ? "이 컴퓨터" : "서버"),
      control,
      ...(duplicate ? [{ ...control }] : []),
      node("AXPopUpButton", "서버 추가", { AXPopupValue: "dialog" }),
    ],
  });
  const dialog = node("AXGroup", "이 컴퓨터 공유", {
    AXSubrole: "AXApplicationDialog",
    AXChildren: [
      ...["다른 기기", "이 컴퓨터", "사용자 지정 주소"].map((title, i) =>
        node("AXRadioButton", title, { AXValue: Number(i === 1) }),
      ),
      node("AXStaticText", "로컬 전용 링크"),
      node("AXStaticText", "127.0.0.1"),
      node("AXButton", "링크 만들기"),
    ],
  });
  const app = {
    AXFocusedWindow: node("AXWindow", "", { AXChildren: [web] }),
    AXMenuBar: {
      AXChildren: [
        {},
        node("AXMenuBarItem", "Orca", { AXChildren: [node("AXMenuItem", "설정\t⌘,")] }),
      ],
    },
  };
  let clock = 0;
  const $ = Object.assign((x) => x, {
    NSWorkspace: { sharedWorkspace: { frontmostApplication: { processIdentifier: 123 } } },
    NSRunningApplication: {
      runningApplicationWithProcessIdentifier: () => ({
        bundleIdentifier: "com.stablyai.orca",
        bundleURL: { path: "/Applications/Orca.app" },
      }),
    },
    NSHomeDirectory: () => "/fixture",
    AXIsProcessTrusted: () => true,
    CFEqual: (x, y) => x === y,
    AXUIElementCreateApplication: () => app,
    AXUIElementCopyAttributeValue: (n, k, out) => {
      out[0] = n[k];
      return k in n ? 0 : 1;
    },
    AXUIElementPerformAction: (n, action) => {
      if (action !== "AXPress") return 1;
      clicked.push(n.AXTitle);
      if (n === control) web.AXChildren = [dialog];
      return 0;
    },
  });
  const answer = runInNewContext(
    "(" + run.toString() + ")([123,'open'])",
    {
      $,
      ObjC: { import() {}, bindFunction() {}, unwrap: (x) => x },
      Ref: () => [],
      Date: { now: () => clock },
      delay() {
        clock += 1000;
      },
    },
    { timeout: 2000 },
  );
  return { answer, clicked: clicked.slice(2) };
}

test("Orca exposes Share and Manage as macOS popup buttons for a dialog", () => {
  for (const label of ["관리", "공유", "Manage", "Share"]) {
    assert.deepEqual(openFixture({ label }), { answer: "ready", clicked: [label] });
  }
  assert.deepEqual(openFixture({ role: "AXButton", popup: "false" }), {
    answer: "ready",
    clicked: ["관리"],
  });
});

test("wrong popup, disabled control, missing section and ambiguous buttons never start sharing", () => {
  for (const args of [
    { popup: "menu" },
    { disabled: true },
    { localHeading: false },
    { label: "서버 추가" },
  ]) {
    assert.deepEqual(openFixture(args), { answer: "share_control", clicked: ["설정 닫기"] });
  }
  assert.deepEqual(openFixture({ duplicate: true }), { answer: "ui_changed", clicked: [] });
});
