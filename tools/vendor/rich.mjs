import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const entry = "tools/vendor/rich-entry.mjs";
const runtime = "editor/rich-local.mjs";
const notices = "RICH-NOTICES.txt";
const hashes = {
  [runtime]: "9eadb1cf75aaef80e08895946e337663f3c29dbf86e4952a1be7561398811c61",
  [notices]: "5d112b916abd8b10571888050c60619872866238c297bebc10a3599d5d1bbb3f",
};
const sha = (data) => createHash("sha256").update(data).digest("hex");
function local(file) {
  const path = join(root, file);
  assert.ok(lstatSync(path).isFile() && realpathSync(path) === path, "Unsafe path: " + file);
  return readFileSync(path);
}

function licenses(orca, files) {
  const packages = new Set();
  const groups = new Map();
  for (const file of files) {
    if (file === entry) continue;
    assert.ok(file.startsWith("node_modules/"));
    const prefix = "node_modules/";
    const cut = file.lastIndexOf(prefix) + prefix.length;
    const name = file.slice(cut).match(/^((?:@[^/]+\/)?[^/]+)\//)?.[1];
    assert.ok(name, file);
    const base = join(orca, file.slice(0, cut) + name);
    if (packages.has(base)) continue;
    packages.add(base);
    const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
    assert.equal(pkg.name, name);
    assert.equal(pkg.license, "MIT");
    const filename =
      name === "marked" || (name.startsWith("@tiptap/") && name !== "@tiptap/pm")
        ? "LICENSE.md"
        : "LICENSE";
    const text = readFileSync(join(base, filename), "utf8").trim();
    if (!groups.has(text)) groups.set(text, []);
    groups.get(text).push(name + "@" + pkg.version);
  }
  const blocks = Array.from(
    groups,
    ([text, names]) => names.sort().join("\n") + "\n\n" + text,
  ).sort();
  blocks.push(
    readFileSync(join(orca, "node_modules/@tiptap/pm/THIRD_PARTY_LICENSES.md"), "utf8").trim(),
  );
  return blocks.join("\n\n" + "-".repeat(70) + "\n\n") + "\n";
}

async function build(orca) {
  const require = createRequire(join(orca, "package.json"));
  const esbuild = require("esbuild");
  assert.equal(esbuild.version, "0.28.2");
  const { outputFiles, metafile } = await esbuild.build({
    absWorkingDir: orca,
    stdin: { contents: local(entry).toString(), resolveDir: orca, sourcefile: entry },
    platform: "browser",
    target: "es2022",
    format: "esm",
    charset: "utf8",
    bundle: true,
    write: false,
    metafile: true,
  });
  assert.equal(outputFiles.length, 1);
  assert.equal(Object.values(metafile.outputs)[0].imports.length, 0);
  return {
    [runtime]: outputFiles[0].text.replace(
      /^\/\/ node_modules\/.*\/node_modules\//gm,
      "// node_modules/",
    ),
    [notices]: licenses(orca, Object.keys(metafile.inputs)),
  };
}

const [checkout, ...rest] = process.argv.slice(2);
assert.equal(rest.length, 0, "Usage: node tools/vendor/rich.mjs [orca-checkout]");
const output = checkout && (await build(realpathSync(checkout)));
for (const [file, hash] of Object.entries(hashes)) {
  const bytes = local(file);
  assert.equal(sha(bytes), hash, file);
  if (output) assert.equal(sha(bytes), sha(output[file]), "Rebuild mismatch: " + file);
  console.log(output ? "Rebuilt OK" : "SHA-256 OK", file);
}
