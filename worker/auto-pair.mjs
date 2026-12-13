import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { callNative, localDesktop } from "./local.mjs";
import { run } from "./mac-pair.mjs";
import { matchesNewOffer } from "./stream-client.mjs";

const fail = (code) => Object.assign(new Error(code), { code });
const reasons = new Set([
  "wrong_window",
  "not_trusted",
  "not_local",
  "pending_link",
  "existing_link",
  "timeout",
  "ui_changed",
  "share_control",
  "not_available",
  "cancelled",
  "check_link",
]);

function macStep(pid, step, signal) {
  if (
    process.platform !== "darwin" ||
    !Number.isSafeInteger(pid) ||
    pid < 2 ||
    !["open", "issue"].includes(step)
  )
    throw fail("not_available");
  return new Promise((resolve, reject) => {
    const child = execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-", String(pid), step],
      {
        cwd: "/",
        shell: false,
        signal,
        timeout: 18000,
        maxBuffer: 65536,
        env: { HOME: homedir(), LANG: "en_US.UTF-8", PATH: "/usr/bin:/bin" },
      },
      (err, output) => {
        if (err)
          return reject(
            fail(signal.aborted ? "cancelled" : err.killed ? "timeout" : "not_available"),
          );
        const result = output.trim();
        if (reasons.has(result)) return reject(fail(result));
        if (
          step === "open" ? result === "ready" : /^orca:\/\/pair\?code=[a-zA-Z0-9_-]+$/.test(result)
        )
          return resolve(result);
        reject(fail("ui_changed"));
      },
    );
    child.stdin.on("error", () => reject(fail("not_available")));
    child.stdin.end(run.toString().replace(/^function\s+[\w$]+/, "function run") + "\n");
  });
}

const listDevices = (id, signal) => callNative(id, "pairing.listDevices", undefined, signal);
function inventory(data) {
  if (!Array.isArray(data?.devices)) throw fail("not_available");
  const ids = new Set(),
    pending = [];
  for (const d of data.devices) {
    if (
      !d ||
      typeof d.deviceId !== "string" ||
      !d.deviceId ||
      ids.has(d.deviceId) ||
      !["mobile", "runtime"].includes(d.scope) ||
      (d.lastSeenAt !== null && (!Number.isFinite(d.lastSeenAt) || d.lastSeenAt < 0))
    )
      throw fail("not_available");
    ids.add(d.deviceId);
    if (d.scope === "runtime" && !d.lastSeenAt) pending.push(d.deviceId);
  }
  return { ids, pending };
}

// Opening settings can detach the editor. Finish in the worker and never put
// the generated URL into a panel message, log, exception or command argument.
export async function pairDesktop(
  runtimeId,
  signal,
  connect,
  { host = localDesktop, devices = listDevices, ui = macStep } = {},
) {
  let issued = false;
  try {
    if (!runtimeId) throw fail("not_available");
    const initial = host(runtimeId);
    const guard = () => {
      if (signal.aborted) throw fail("cancelled");
      const current = host(runtimeId);
      if (
        current.pid !== initial.pid ||
        current.port !== initial.port ||
        current.shared !== initial.shared
      )
        throw fail("not_local");
    };
    async function snapshot() {
      guard();
      const state = inventory(await devices(runtimeId, signal));
      guard();
      return state;
    }
    const start = await snapshot();
    if (start.pending.length) throw fail("pending_link");
    await ui(initial.pid, "open", signal);
    const before = await snapshot();
    if (before.pending.length) throw fail("pending_link");
    if (before.ids.size !== start.ids.size || [...start.ids].some((id) => !before.ids.has(id)))
      throw fail("ui_changed");
    const link = await ui(initial.pid, "issue", signal);
    issued = true;
    const after = await snapshot();
    const [id] = after.pending;
    if (
      after.pending.length !== 1 ||
      before.ids.has(id) ||
      after.ids.size !== before.ids.size + 1 ||
      [...before.ids].some((key) => !after.ids.has(key)) ||
      !matchesNewOffer(link, initial.port, id)
    )
      throw fail("check_link");
    await connect(link);
  } catch (error) {
    if (signal.aborted) throw fail("cancelled");
    throw fail(issued ? "check_link" : reasons.has(error?.code) ? error.code : "not_available");
  }
}
