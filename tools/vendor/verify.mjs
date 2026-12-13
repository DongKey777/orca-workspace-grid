import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const commit = "793dd75aa78902f328be633ec0dff17550b74cb3";
const vendor = join(root, "vendor", "orca-1.4.308");
const manifestHash = "b33fbada3cc551b8466b5ebe7c4a9028e180617b3052c30b67ae82ebe72ba46a";
const sharedPath = /^src\/shared\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.ts$/;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const expected = {
  "stream-runtime.mjs": "b750596b18efb44fb918d05f62572d7aa19d5988f93de65c3943c778a1897597",
  "stream-text.mjs": "db25b5768486129035765082fd36321df273707331df73dc45fa1d3f913f0cb2",
};
function readRegular(folder, file) {
  const path = join(folder, file);
  assert.ok(lstatSync(path).isFile() && realpathSync(path) === path, "Unsafe file: " + file);
  return readFileSync(path);
}
const checkedIn = (file) => readRegular(join(root, "worker"), file);

function listFiles(folder, prefix = "") {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) return listFiles(join(folder, entry.name), name + "/");
    assert.ok(entry.isFile(), "Unexpected vendored entry: " + name);
    return [name];
  });
}

function verifySources() {
  const raw = readRegular(vendor, "sources.json");
  assert.equal(digest(raw), manifestHash, "sources.json");
  const { commit: revision, sources } = JSON.parse(raw);
  assert.equal(revision, commit);
  const names = sources.map(({ file, sha256 }) => {
    if (file !== "LICENSE") assert.match(file, sharedPath);
    assert.equal(digest(readRegular(vendor, file)), sha256, file);
    return file;
  });
  assert.deepEqual(listFiles(vendor).sort(), [...names, "sources.json"].sort());
  console.log("SHA-256 OK sources.json, LICENSE and", names.length - 1, "Orca sources");
  return names;
}
const source = "src/shared/agent-session/view/live-read/agent-session-text-append.ts";
const exportsForClient = `
export {encodePairingOffer,parsePairingCode} from './src/shared/remote-runtime/pairing/pairing';
export {pairedRuntimeConnectionFromOffer} from './src/shared/remote-runtime/pairing/paired-runtime-connection';
export {exchangeRemotePairingTicket} from './src/shared/remote-runtime/pairing/remote-pairing-ticket-exchange';
export {sendRemoteRuntimeRequestOnOwnSocket} from './src/shared/remote-runtime/requests/remote-runtime-request-own-socket';
export {subscribeRemoteRuntimeTransport} from './src/shared/remote-runtime/requests/remote-runtime-subscription-transport';
export {STRUCTURED_AGENT_SESSION_RENDERER_CLIENT_CAPABILITIES} from './src/shared/agent-session/capabilities/structured-agent-session-renderer-client-capabilities';
`;
const socketOptions = {
  name: "grid-sockets",
  setup(build) {
    build.onLoad({ filter: /remote-runtime-connect-bound\.ts$/ }, ({ path }) => {
      const code = readFileSync(path, "utf8");
      const line = "...(options ?? ({} as TOptions)),";
      assert.equal(code.split(line).length, 2, "Verify Orca connection options");
      return {
        loader: "ts",
        contents: code.replace(line, line + " agent:false, followRedirects:false,"),
      };
    });
  },
};

function exportSources(orca, files, destination) {
  const path = resolve(destination);
  const folder = join(realpathSync(dirname(path)), basename(path));
  for (const checkout of [root, orca]) {
    const base = realpathSync(checkout);
    assert.ok(
      folder !== base && !folder.startsWith(base + sep),
      "Choose a new directory outside both repositories",
    );
  }
  const entries = [...files, "LICENSE"].sort().map((file) => {
    const bytes = execFileSync("git", ["-C", orca, "cat-file", "blob", commit + ":" + file]);
    return { file, bytes };
  });
  mkdirSync(folder);
  const write = (file, data) => writeFileSync(join(folder, file), data, { flag: "wx" });
  const sources = entries.map(({ file, bytes }) => {
    mkdirSync(dirname(join(folder, file)), { recursive: true });
    write(file, bytes);
    return { file, sha256: digest(bytes) };
  });
  write("sources.json", JSON.stringify({ commit, sources }, null, 2) + "\n");
  console.log("Exported", files.size, "sources, LICENSE and sources.json");
}

async function verifyBuild(orca, names, destination) {
  const git = (...args) => execFileSync("git", ["-C", orca, ...args], { encoding: "utf8" }).trim();
  assert.equal(git("rev-parse", "HEAD"), commit, "Expected Orca v1.4.308");
  git(
    "diff",
    "--quiet",
    "HEAD",
    "--",
    "src/shared",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "config/patches",
    "package.json",
    "tsconfig.json",
    "LICENSE",
  );
  for (const file of names) {
    assert.ok(readRegular(orca, file).equals(readRegular(vendor, file)), "Orca source differs: " + file);
  }
  const esbuild = createRequire(import.meta.url)(join(orca, "node_modules/esbuild"));
  assert.equal(esbuild.version, "0.28.2");
  const common = {
    absWorkingDir: orca,
    platform: "node",
    format: "esm",
    target: "node22",
    bundle: true,
    treeShaking: true,
    legalComments: "none",
    write: false,
    metafile: true,
  };
  const client = await esbuild.build({
    ...common,
    stdin: {
      contents: exportsForClient,
      resolveDir: orca,
      loader: "ts",
      sourcefile: "orca-client.ts",
    },
    plugins: [socketOptions],
    banner: {
      js: '// Orca v1.4.308 shared runtime client. See LICENSE and STREAM-NOTICES.txt.\nimport { createRequire as __gridRequire } from "node:module"; const require = __gridRequire(import.meta.url), __dirname = import.meta.dirname, __filename = import.meta.filename;',
    },
    minifySyntax: true,
    minifyWhitespace: true,
    define: { "process.env.WS_NO_BUFFER_UTIL": '"1"', "process.env.WS_NO_UTF_8_VALIDATE": '"1"' },
  });
  const reader = await esbuild.build({
    ...common,
    stdin: {
      contents: `export {createAgentSessionTextAppendReader} from './${source}'`,
      resolveDir: orca,
      loader: "ts",
    },
  });
  const built = {
    "stream-runtime.mjs": client.outputFiles[0].contents,
    "stream-text.mjs": Buffer.from(
      reader.outputFiles[0].text.replace("// " + source, "// Orca v1.4.308 " + source),
    ),
  };
  for (const [file, bytes] of Object.entries(built)) {
    assert.ok(checkedIn(file).equals(bytes), file + " differs from rebuilt output");
    console.log("Rebuilt OK", file);
  }
  const packages = new Set(),
    files = new Set();
  for (const build of [client, reader]) {
    for (const [file, meta] of Object.entries(Object.values(build.metafile.outputs)[0].inputs)) {
      if (meta.bytesInOutput === 0 || file === "orca-client.ts" || file === "<stdin>") continue;
      if (file.includes("node_modules/"))
        packages.add(file.split("node_modules/").at(-1).split("/")[0]);
      else {
        assert.match(file, sharedPath);
        files.add(file);
      }
    }
  }
  assert.deepEqual([...packages].sort(), ["tweetnacl", "ws", "zod"]);
  assert.deepEqual([...files, "LICENSE"].sort(), names, "Orca build inputs differ");
  const notices = readRegular(root, "STREAM-NOTICES.txt").toString("utf8");
  for (const dir of [orca, ...[...packages].map((id) => join(orca, "node_modules", id))]) {
    assert.ok(
      notices.includes(readFileSync(join(dir, "LICENSE"), "utf8").trim()),
      "Missing notice for " + dir,
    );
  }
  console.log("Orca and bundled dependency notices OK");
  console.log("Orca source inputs", files.size);
  if (destination) exportSources(orca, files, destination);
}

const [checkout, option, destination, ...rest] = process.argv.slice(2);
if (rest.length || (option !== undefined && (option !== "--sources" || !destination)))
  throw Error("Usage: node tools/vendor/verify.mjs [orca-checkout [--sources new-directory]]");
for (const [file, hash] of Object.entries(expected)) {
  assert.equal(digest(checkedIn(file)), hash, file);
  console.log("SHA-256 OK", file);
}
const names = verifySources();
if (checkout) await verifyBuild(realpathSync(checkout), names, destination);
