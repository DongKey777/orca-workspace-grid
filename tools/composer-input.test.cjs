"use strict";

const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const { join } = require("node:path");
const { build } = require("esbuild");
const { chromium } = require("playwright");

async function run() {
  const bundle = await build({
    stdin: {
      contents: `
        import { protectPaste, textWarning, visualEdge } from "./composer-input";
        const input = document.querySelector("textarea");
        const notices = [];
        protectPaste(input, input.parentElement, (message) => notices.push(message));
        window.fixture = { input, notices, textWarning, visualEdge };
        input.focus();
      `,
      resolveDir: join(__dirname, "../editor"),
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
  });
  const executablePath = [
    process.env.CHROME_PATH,
    chromium.executablePath(),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].find((f) => f && existsSync(f));
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ["--disable-background-networking", "--disable-extensions", "--no-first-run"],
  });
  try {
    const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(`
      <style>textarea{white-space:break-spaces;overflow-wrap:break-word;width:216px;font:14px/20px ui-monospace;padding:4px 8px}</style>
      <div class="compose"><textarea></textarea></div>
    `);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    for (const [text, pos, end, first, last] of [
      ["", 0, 0, true, true],
      ["abc", 0, 1, false, false],
      ["brief", 2, 2, true, true],
      ["ab\ncd", 2, 2, true, false],
      ["ab\ncd", 3, 3, false, true],
      ["ab\ncd\nef", 4, 4, false, false],
      ["abcdefghijklmnopqrstuvwxyz".repeat(8), 2, 2, true, false],
      ["한글".repeat(66), 80, 80, false, false],
      ["한글".repeat(66), 132, 132, false, true],
      ["한글\n".repeat(6), 18, 18, false, true],
    ]) {
      const actual = await page.evaluate(
        ([text, pos, end]) => {
          const { input, visualEdge } = window.fixture;
          input.value = text;
          input.setSelectionRange(pos, end);
          return [visualEdge(input, "start"), visualEdge(input, "end")];
        },
        [text, pos, end],
      );
      assert.deepEqual(actual, [first, last]);
    }
    console.log("PASS history recall at visual edges, soft wraps and selections");

    const input = page.locator("textarea");
    const warning = () => page.evaluate(() => fixture.textWarning(fixture.input.value));
    async function transfer(type, text, file = false) {
      const result = await input.evaluate(
        (node, { type, text, file }) => {
          const data = new DataTransfer();
          if (text) data.setData("text/plain", text);
          if (file)
            data.items.add(new File(["local contents"], "local.txt", { type: "text/plain" }));
          const options = { bubbles: true, cancelable: true };
          const event =
            type === "paste"
              ? new ClipboardEvent(type, { ...options, clipboardData: data })
              : new DragEvent(type, { ...options, dataTransfer: data });
          fixture.notices.length = 0;
          return { prevented: !node.dispatchEvent(event), notice: fixture.notices.at(-1) };
        },
        { type, text, file },
      );
      assert.ok(result.prevented, type);
      return result.notice;
    }
    const long = "가".repeat(39999) + "끝";
    for (const type of ["insert", "paste", "drop"]) {
      await input.fill("기존 초안");
      await input.evaluate((node) => node.setSelectionRange(1, 3));
      if (type === "insert") await page.keyboard.insertText(long);
      else await transfer(type, long);
      assert.equal(await input.inputValue(), "기존 " + long + "초안", type);
      assert.match(await warning(), /16,000/);
    }
    console.log("PASS long insertion, paste and drop keep the complete text and selected draft");

    await input.fill("보존할 초안");
    for (const type of ["paste", "drop"]) {
      assert.match(await transfer(type, "", true), /원본 Orca/);
      assert.equal(await input.inputValue(), "보존할 초안");
    }
    await input.evaluate((node) => node.setSelectionRange(0, 3));
    assert.match(await transfer("paste", "붙여넣은", true), /텍스트만/);
    assert.equal(await input.inputValue(), "붙여넣은 초안");
    console.log("PASS file transfers preserve the draft and mixed paste inserts only plain text");

    await input.fill("");
    await page.keyboard.insertText("A".repeat(16000));
    assert.equal(await warning(), "");
    await page.keyboard.insertText("B");
    assert.equal(await input.inputValue(), "A".repeat(16000) + "B");
    assert.match(await warning(), /16,000/);
    await page.keyboard.press("Backspace");
    assert.equal(await warning(), "");
    const allowed = await page.evaluate(() => {
      const { input } = window.fixture;
      return input.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertCompositionText",
          isComposing: true,
          data: "조합",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    assert.ok(allowed);
    assert.deepEqual(errors, []);
    console.log("PASS text limit, overflow recovery and IME ownership");
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error.message.slice(0, 400));
  process.exitCode = 1;
});
