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
        import {createAttachments} from "./attachments";
        import {visualEdge} from "./composer-input";
        const input=document.querySelector("textarea");
        const wrap=input.parentElement;
        const control=createAttachments(input,wrap,()=>{});
        wrap.append(control.node,control.button);
        window.fixture={control,input,visualEdge};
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

    const state = () =>
      page.evaluate(async () => {
        const { input, control } = window.fixture;
        const items = await Promise.all(
          control.items().map(async (item) => ({
            pasted: item.pastedText === true,
            text: await item.file.text(),
            name: item.file.name,
          })),
        );
        return {
          text: input.value,
          items,
          warning: control.node.querySelector(".attachment-warning").textContent,
        };
      });
    await page.evaluate(() => {
      const { input, control } = window.fixture;
      input.value = "기존 초안";
      input.setSelectionRange(1, 3);
      control.reset([{ kind: "new", file: new File(["abc"], "a.txt") }]);
    });
    const long = "가".repeat(39999) + "끝";
    await page.keyboard.insertText(long);
    let result = await state();
    assert.equal(result.text, "기존 초안");
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].text, "abc");
    assert.equal(result.items[1].pasted, true);
    assert.equal(result.items[1].text, long);
    assert.equal(result.warning, "");

    await page.evaluate(() => {
      const { input } = window.fixture;
      const data = new DataTransfer();
      data.setData("text/plain", "ab한".repeat(6000));
      input.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
      );
      input.dispatchEvent(
        new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
      );
    });
    result = await state();
    assert.equal(result.text, "기존 초안");
    assert.equal(result.items.length, 4);
    assert.equal(new Set(result.items.map((i) => i.name)).size, 4);
    assert.equal(result.items[2].text, "ab한".repeat(6000));
    assert.equal(result.items[3].text, "ab한".repeat(6000));
    console.log(
      "PASS 40,000-character insertion, paste and drop preserve all text, files and draft",
    );

    await page.evaluate(() => {
      const { input, control } = window.fixture;
      control.setDisabled(true);
      input.value = "first";
      input.setSelectionRange(0, 5);
    });
    await page.keyboard.insertText(long);
    result = await state();
    assert.equal(result.text, "first" + long);
    assert.equal(result.items.length, 4);
    assert.match(result.warning, /16,000/);
    await page.evaluate(() => {
      const { input, control } = window.fixture;
      input.value = "";
      control.setDisabled(false);
      control.reset([]);
    });
    await page.keyboard.insertText("A".repeat(16000));
    await page.keyboard.insertText("B");
    result = await state();
    assert.equal(result.text, "A".repeat(16000) + "B");
    assert.match(result.warning, /16,000/);
    await page.keyboard.press("Backspace");
    assert.equal((await state()).warning, "");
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
    assert.equal((await state()).items.length, 0);
    assert.deepEqual(errors, []);
    console.log("PASS disabled attachment fallback, overflow warning and IME ownership");
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error.message.slice(0, 400));
  process.exitCode = 1;
});
