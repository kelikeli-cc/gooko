// Gooko's cua-driver policy (src/cua-daemon.ts) against the installed driver: a throwaway daemon on its own socket
// loads it, refuses the blocked chords however they are written (also inside run_script and run_steps) and the
// driver's settings, and lets other keys through. The live daemon and its LaunchAgent are not touched. Run it on the
// server Mac after upgrading cua-driver.
//   node spikes/cua-policy.ts
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findCuaDriverBinary } from "../src/computer-control.ts";
import { checkPolicy, driverPolicy, parseDaemonStatus, stopDaemon } from "../src/cua-daemon.ts";

const bin = findCuaDriverBinary();
if (!bin) throw new Error("cua-driver is not installed");
const dir = mkdtempSync(join(tmpdir(), "gooko-cua-policy-"));
const socket = join(dir, "d.sock");
const policy = driverPolicy();
writeFileSync(join(dir, "policy.rego"), policy);
const results: [string, boolean, string][] = [];
const check = (name: string, ok: boolean, detail = "") => results.push([name, ok, detail.replace(/\s+/g, " ").slice(0, 220)]);
const call = (tool: string, args: unknown): string => {
  try {
    return execFileSync(bin, ["call", "--socket", socket, tool, JSON.stringify(args)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 20_000,
    });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    return `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
};
const refused = (text: string) => /user policy/.test(text);

let daemon: ChildProcess | undefined;
try {
  daemon = spawn(bin, ["serve", "--socket", socket, "--pid-file", join(dir, "d.pid"), "--no-overlay", "--no-permissions-gate"], {
    env: { ...process.env, CUA_DRIVER_POLICY_FILE: join(dir, "policy.rego") },
    stdio: "ignore",
  });
  let status = parseDaemonStatus("");
  for (let i = 0; i < 30 && !status.running; i += 1) {
    await new Promise((r) => setTimeout(r, 300));
    status = parseDaemonStatus(execFileSync(bin, ["status", "--socket", socket], { encoding: "utf8" }));
  }
  check("the daemon loads the policy", status.running && status.policyActive && status.policyValid);
  check("status reports a hash of the loaded policy (what ensureCuaDaemon compares)", /^[0-9a-f]{64}$/.test(status.policySha ?? ""), String(status.policySha));

  for (const [name, tool, args] of [
    ["hotkey ctrl+cmd+q", "hotkey", { pid: 1, keys: ["ctrl", "cmd", "q"] }],
    ["hotkey Command+Control+Q (aliases, case)", "hotkey", { pid: 1, keys: ["Command", "Control", "Q"] }],
    ["press_key q with modifiers cmd, shift", "press_key", { pid: 1, key: "q", modifiers: ["cmd", "shift"] }],
    ["press_key cmd+ctrl+q as one key", "press_key", { pid: 1, key: "cmd+ctrl+q" }],
    ["set_config", "set_config", { "cursor.halo": "off" }],
  ] as const) {
    const out = call(tool, args);
    check(`refused: ${name}`, refused(out), out);
  }
  for (const [name, tool, args] of [
    ["hotkey cmd+c", "hotkey", { pid: 1, keys: ["cmd", "c"] }],
    ["press_key q with modifier cmd", "press_key", { pid: 1, key: "q", modifiers: ["cmd"] }],
    ["list_apps", "list_apps", {}],
  ] as const) {
    const out = call(tool, args);
    check(`not refused by the policy: ${name}`, !refused(out), out);
  }

  const finder = Number(execFileSync("pgrep", ["-x", "Finder"], { encoding: "utf8" }).trim().split("\n")[0]);
  const inScript = call("run_script", {
    script: `const ws = await cua.listWindows({pid: ${finder}}); const w = (ws.windows ?? ws)[0];
      await cua.call("hotkey", {pid: ${finder}, window_id: w.window_id, keys: ["ctrl", "cmd", "q"]}); return "pressed"`,
  });
  check("refused inside run_script", refused(inScript) && !inScript.includes('"pressed"'), inScript);
  const inSteps = call("run_steps", { steps: [{ tool: "hotkey", args: { pid: finder, keys: ["cmd", "shift", "q"] } }] });
  check("refused inside run_steps", refused(inSteps), inSteps);

  check("checkPolicy accepts the policy", (await checkPolicy(bin, policy)) === undefined);
  const broken = await checkPolicy(bin, "package cua.policy\nallow if {");
  check("checkPolicy reports a policy the driver will not load", broken !== undefined, broken ?? "");
} finally {
  await stopDaemon(bin, socket);
  if (daemon?.exitCode === null) daemon.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}

for (const [name, ok, detail] of results) console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : `: ${detail}`}`);
const failed = results.filter(([, ok]) => !ok).length;
console.log(failed ? `${failed} failed` : `all ${results.length} passed`);
let leftover = "";
try {
  leftover = execFileSync("pgrep", ["-fl", "gooko-cua"], { encoding: "utf8" }).trim();
} catch {} // pgrep exits 1 when nothing matches
if (leftover) console.log(`FAIL throwaway daemons left running: ${leftover}`);
process.exit(failed || leftover ? 1 : 0);
