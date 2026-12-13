// Source comparison for the two lazy Markdown renderers. No install step or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const sha = (data) => createHash("sha256").update(data).digest("hex");
const expected = {
  "editor/md-math.mjs": "f0ad44fa7a87d3c5e50926b44806897590e119d1c53c21db147578e792143db8",
  "editor/md-diagram.mjs": "8cee0624d9210c52da4a378c74b473d40796008d16be86d504db5d80b2c18d2d",
  "MD-NOTICES.txt": "509b82282453d110c97df4b1142bd881dbb2c22b42b1bf06e269a0db750eef2f",
};
function read(root, name) {
  const path = join(root, name);
  assert.ok(lstatSync(path).isFile() && realpathSync(path) === path, "Unsafe file " + name);
  return readFileSync(path);
}
const engines = [
  [
    "katex",
    "0.18.10",
    "https://github.com/KaTeX/KaTeX",
    "dist/katex.mjs",
    "editor/md-math.mjs",
    "694a531495903e374957e9a9c904a402e2f413762635df486c4cf6163320d1aa",
  ],
  [
    "pele",
    "1.13.0",
    "https://github.com/obsidianmd/pele",
    "dist/pele.js",
    "editor/md-diagram.mjs",
    "37bea5005aa6d2dde929032ced5d2958cf642667cbc1fe675f9dfacf4ba15a51",
  ],
];
async function build(checkout) {
  const source = createRequire(join(checkout, "package.json"));
  const esbuild = source("esbuild");
  assert.equal(esbuild.version, "0.28.2");
  const notices = [];
  const output = {};
  for (const [name, version, url, entry, file, hash] of engines) {
    const folder = dirname(realpathSync(source.resolve(name + "/package.json")));
    const pkg = JSON.parse(read(folder, "package.json"));
    assert.equal(pkg.name, name);
    assert.equal(pkg.version, version);
    assert.equal(pkg.license, "MIT");
    const bytes = read(folder, entry);
    assert.equal(sha(bytes), hash, entry);
    const { outputFiles, metafile } = await esbuild.build({
      absWorkingDir: folder,
      entryPoints: [entry],
      platform: "browser",
      format: "esm",
      bundle: true,
      write: false,
      metafile: true,
      charset: "utf8",
      target: "es2022",
      legalComments: "inline",
      banner: {
        js:
          "// " +
          name +
          " " +
          version +
          " (MIT). See MD-NOTICES.txt and tools/vendor/md-verify.mjs.",
      },
    });
    assert.deepEqual(Object.keys(metafile.inputs), [entry]);
    assert.ok(!Object.values(metafile.outputs)[0].imports.length);
    assert.equal(outputFiles.length, 1);
    assert.doesNotMatch(outputFiles[0].text, /\beval\(|\bnew Function\(/);
    output[file] = outputFiles[0].contents;
    notices.push(
      [
        name + " " + version,
        url,
        "Source: " + entry + " (SHA-256 " + hash + ")",
        "",
        read(folder, "LICENSE").toString().trim(),
      ].join("\n"),
    );
  }
  output["MD-NOTICES.txt"] = notices.join("\n\n" + "-".repeat(70) + "\n\n") + "\n";
  return output;
}
const [checkout, ...rest] = process.argv.slice(2);
assert.ok(!rest.length, "Usage: node tools/vendor/md-verify.mjs [orca-checkout]");
const built = checkout ? await build(realpathSync(checkout)) : null;
for (const [file, hash] of Object.entries(expected)) {
  const bytes = read(root, file);
  assert.equal(sha(bytes), hash, file);
  if (built) assert.equal(sha(built[file]), hash, "Rebuild mismatch: " + file);
  console.log(built ? "Rebuilt OK" : "SHA-256 OK", file);
}
