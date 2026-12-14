import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { failure } from "./grid.mjs";

function installedCli(home) {
  if (process.platform !== "darwin") throw failure("unavailable");
  for (const apps of ["/Applications", join(home, "Applications")]) {
    const file = join(apps, "Orca.app/Contents/Resources/bin/orca");
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      /* Try the user installation. */
    }
  }
  throw failure("unavailable");
}

function cliError(error, code) {
  if (error?.code === "ABORT_ERR") return "cancelled";
  if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "too_large";
  if (error?.killed || code === "runtime_timeout") return "timeout";
  if (["runtime_unavailable", "agent_unavailable", "incompatible_runtime"].includes(code))
    return "unavailable";
  if (
    [
      "agent_terminal_unsupported",
      "agent_unknown",
      "runtime_access_denied",
      "unauthorized",
    ].includes(code)
  )
    return "not_permitted";
  if (code === "rate_limited") return "rate_limited";
  return "action_failed";
}

// Do not forward routing overrides, credentials or the editor's PATH. Both read and
// send must reach the same profile as the worker, never a machine-wide fallback.
export function runCLI(args, signal) {
  return runLocalOrca(["agent", ...args], signal);
}

export function runLocalOrca(args, signal) {
  const home = homedir();
  const profile = process.env.ORCA_USER_DATA_PATH;
  if (!profile || !isAbsolute(profile) || !isAbsolute(home)) throw failure("unavailable");
  const file = installedCli(home);
  const options = {
    cwd: home,
    shell: false,
    maxBuffer: 12 * 1024 * 1024,
    timeout: 12000,
    signal,
    env: {
      HOME: home,
      USER: process.env.USER,
      LANG: "en_US.UTF-8",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      ORCA_USER_DATA_PATH: profile,
      ORCA_BACKGROUND_LAUNCH: "1",
    },
  };
  return new Promise((resolve, reject) => {
    // execFile errors include the command line and stderr. Pass only normalized codes.
    execFile(file, [...args, "--json"], options, (error, stdout) => {
      let response;
      try {
        response = JSON.parse(stdout);
      } catch {
        /* No valid CLI envelope. */
      }
      const pendingTurn =
        args[0] === "agent" &&
        args[1] === "wait" &&
        error?.code === 2 &&
        response?.result?.status === "timed_out";
      if ((error && !pendingTurn) || response?.ok !== true || !response.result) {
        reject(failure(cliError(error, response?.error?.code)));
      } else {
        resolve(
          args[0] === "agent" && args[1] === "list"
            ? { ...response.result, runtimeId: response._meta?.runtimeId }
            : response.result,
        );
      }
    });
  });
}
