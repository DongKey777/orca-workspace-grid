import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const digest = (data) => createHash("sha256").update(data).digest("hex");
const expected = {
  "editor/monaco-assets.mjs": "b92063817650198e500371d97710e1cc5196bc2b09cb96faf4626d7190c2ac47",
  "editor/monaco-local.mjs": "5ef06fe983eb0e9d83acf850ef6d4435fc92ac740bc05ede3f773bbf253c4a67",
  "editor/monaco-local.d.mts": "b99c4ff8d11110b9699edc4e5c3bb304360a70ca47e4f9851fc42ad0b663ba83",
  "MONACO-NOTICES.txt": "5d02f47161ad86c76bc42fe166dd652d5028b5afb6ba332894d8be555934fc8e",
};
const sourceHash = "8b692c5a198299cc907c38d8f3a507f65c920e5350cd7f4e3219a15eabdb6210";
const patchHash = "53b71f7d8a7c00b76ffdb73ce83d18e31692f193f5fafa6a390e48f5b3fdd636";

function read(dir, filename) {
  const path = join(dir, filename);
  assert.ok(lstatSync(path).isFile() && realpathSync(path) === path, "Unsafe file " + filename);
  return readFileSync(path);
}

const modes = [
  "markdown",
  "javascript",
  "typescript",
  "java",
  "kotlin",
  "go",
  "python",
  "html",
  "css",
  "shell",
  "yaml",
  "sql",
  "rust",
  "ruby",
  "cpp",
  "csharp",
  "swift",
  "dockerfile",
  "xml",
  "ini",
  "scss",
  "php",
];
const entry = `
export * from "./esm/vs/editor/edcore.main.js";
import { languages } from "./esm/vs/editor/editor.api.js";
import { createTokenizationSupport } from "./esm/vs/language/json/tokenization.js";
${modes.map((id) => `import "./esm/vs/basic-languages/${id}/${id}.contribution.js";`).join("\n")}
for(const id of ["json","jsonc"]){
  languages.register({id, extensions:["."+id]});
  languages.setLanguageConfiguration(id,{brackets:[["{","}"],["[","]"]]});
  languages.setTokensProvider(id,createTokenizationSupport(true));
}
`;

// The isolated frame and the browser test harness both load the same ESM file.
// A dedicated Blob worker keeps tokenization and edit services off the network.
function bootstrap(css, worker) {
  return `// Monaco Editor 0.55.1, MIT. See MONACO-NOTICES.txt and tools/vendor/monaco.mjs.
{
  const style = document.createElement("style");
  style.dataset.gridMonaco = "";
  style.textContent = ${JSON.stringify(css)};
  document.head.append(style);
  const source = ${JSON.stringify(worker)};
  globalThis.MonacoEnvironment = {
    getWorker() {
      const url = URL.createObjectURL(new Blob([source], {type:"text/javascript"}));
      try {
        return new Worker(url, {name:"grid-editor",type:"classic"});
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  };
}
`;
}

async function build(checkout) {
  const tools = createRequire(join(checkout, "package.json"));
  const esbuild = tools("esbuild");
  assert.equal(esbuild.version, "0.28.2");
  const folder = dirname(realpathSync(tools.resolve("monaco-editor/package.json")));
  assert.equal(JSON.parse(read(folder, "package.json")).version, "0.55.1");
  assert.equal(digest(read(checkout, "config/patches/monaco-editor@0.55.1.patch")), patchHash);
  const common = {
    absWorkingDir: folder,
    platform: "browser",
    format: "esm",
    target: "es2022",
    bundle: true,
    write: false,
    metafile: true,
    loader: { ".ttf": "dataurl" },
    charset: "utf8",
    legalComments: "inline",
    outdir: "memory",
  };
  // Orca's host-call checker reads at most 8 MiB per file. Emit short source
  // labels relative to esm/ without minifying code or omitting languages.
  const core = await esbuild.build({
    ...common,
    absWorkingDir: join(folder, "esm"),
    stdin: { contents: entry, resolveDir: folder },
  });
  const worker = await esbuild.build({
    ...common,
    format: "iife",
    entryPoints: ["esm/vs/editor/editor.worker.js"],
  });
  const imported = new Set(["LICENSE", "ThirdPartyNotices.txt", "esm/vs/editor/editor.api.d.ts"]);
  for (const bundle of [core, worker]) {
    for (const input of Object.keys(bundle.metafile.inputs)) {
      if (input === "<stdin>") continue;
      const file = bundle === core ? "esm/" + input : input;
      assert.ok(file.startsWith("esm/") && !file.includes(".."), "Unexpected input " + file);
      imported.add(file);
    }
    for (const meta of Object.values(bundle.metafile.outputs))
      assert.deepEqual(
        meta.imports.filter((i) => i.kind !== "url-token" || !i.path.startsWith("data:")),
        [],
      );
  }
  const list = [...imported].sort().map((file) => [file, digest(read(folder, file))]);
  const inputHash = digest(JSON.stringify(list));
  console.log("Inputs", list.length, inputHash);
  assert.equal(inputHash, sourceHash, "Monaco source files");
  assert.equal(core.outputFiles.length, 2);
  assert.equal(worker.outputFiles.length, 1);
  const code = core.outputFiles.find((f) => f.path.endsWith(".js")).text;
  const css = core.outputFiles.find((f) => f.path.endsWith(".css")).text;
  const assets = bootstrap(css, worker.outputFiles[0].text);
  const js =
    '// Monaco Editor 0.55.1. See MONACO-NOTICES.txt.\nimport "./monaco-assets.mjs";\n' + code;
  for (const module of [js, assets]) {
    assert.ok(Buffer.byteLength(module) < 8 * 1024 * 1024);
    assert.doesNotMatch(module, /\beval\(|\bnew Function\(/);
  }
  const notices = [
    "Monaco Editor 0.55.1",
    "https://github.com/microsoft/monaco-editor/tree/v0.55.1",
    "Includes the editor disposal patch from Orca v1.4.308.",
    "https://github.com/stablyai/orca/blob/793dd75aa78902f328be633ec0dff17550b74cb3/config/patches/monaco-editor%400.55.1.patch",
    "",
    read(folder, "LICENSE").toString().trim(),
    "",
    "VS Code Codicons, Microsoft Corporation. Font embedded without changes.",
    "https://github.com/microsoft/vscode-codicons",
    "https://creativecommons.org/licenses/by/4.0/",
    "",
    read(folder, "ThirdPartyNotices.txt").toString().trim(),
    "",
  ].join("\n");
  return {
    "editor/monaco-local.mjs": Buffer.from(js),
    "editor/monaco-assets.mjs": Buffer.from(assets),
    "editor/monaco-local.d.mts": read(folder, "esm/vs/editor/editor.api.d.ts"),
    "MONACO-NOTICES.txt": Buffer.from(notices),
  };
}

const [checkout, ...extra] = process.argv.slice(2);
assert.equal(extra.length, 0, "Usage: node tools/vendor/monaco.mjs [orca-checkout]");
const rebuilt = checkout ? await build(realpathSync(checkout)) : null;
for (const [file, sha256] of Object.entries(expected)) {
  const bytes = read(root, file);
  assert.equal(digest(bytes), sha256, file);
  if (rebuilt) assert.ok(bytes.equals(rebuilt[file]), "Rebuilt output differs for " + file);
  console.log(rebuilt ? "Rebuilt OK" : "SHA-256 OK", file);
}
