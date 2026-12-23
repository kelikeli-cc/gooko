// Where a person's browser keeps its profile, and the state of the processes on it: what cua-driver decides
// (its `profile_root`) and what Chrome leaves behind when it is killed.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write.ts";

/**
 * Marks every profile of a data dir Chrome is not running on as closed cleanly (`Default`, `Profile 1`, …: Chrome
 * opens the last used one, which need not be `Default`). A profile left "Crashed" (the browser was killed) opens a
 * "Restore pages?" bubble on launch, which on macOS is a window of its own the driver may pick instead of the browser's.
 */
export function markProfileExitedCleanly(profileDir: string): void {
  let names: string[];
  try {
    names = readdirSync(profileDir).filter((name) => name === "Default" || /^Profile \d+$/.test(name));
  } catch {
    return; // No profile yet.
  }
  for (const name of names) {
    const path = join(profileDir, name, "Preferences");
    try {
      const prefs = JSON.parse(readFileSync(path, "utf8")) as { profile?: Record<string, unknown> };
      if (!prefs.profile || typeof prefs.profile !== "object") continue;
      if (prefs.profile.exit_type === "Normal" && prefs.profile.exited_cleanly !== false) continue;
      prefs.profile.exit_type = "Normal";
      prefs.profile.exited_cleanly = true;
      writeFileAtomic(path, JSON.stringify(prefs));
    } catch {
      // No Preferences yet, or ones Chrome itself will rewrite: nothing to fix.
    }
  }
}

/** The browsers cua-driver starts for the dedicated one on macOS, in its order (elsewhere it picks one it trusts). */
const BROWSER_APPS = ["Google Chrome", "Microsoft Edge", "Brave Browser"] as const;

/** Whether one of them is there. */
export function hasDedicatedBrowser(applications = "/Applications"): boolean {
  return BROWSER_APPS.some((name) => existsSync(join(applications, `${name}.app`)));
}

/** Where cua-driver keeps a named isolated profile (its `profile_root`, per platform). */
export function cuaProfileDir(name: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "CuaDriver", "BrowserProfiles", name);
  const root =
    env.CUA_DRIVER_BROWSER_PROFILE_ROOT || join(env.XDG_STATE_HOME || join(env.HOME || homedir(), ".local", "state"), "cua-driver", "browser-profiles");
  return join(root, name);
}

/** Whether signal 0 reaches the process: a zombie too, without spawning anything. */
export function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a process runs. A killed browser the driver has not reaped yet is a zombie: signal 0 still reaches it. On
 * macOS cua-driver 0.78.0 left the Chrome it launched unreaped after a kill (2026-12-20), so `ps` is asked there.
 */
export function alive(pid: number): boolean {
  if (!exists(pid)) return false;
  if (process.platform !== "linux") {
    try {
      return !execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8", timeout: 2_000 })
        .trim()
        .startsWith("Z");
    } catch (error) {
      // ps exits 1 when there is no such process (it ended since the signal); anything else is not known.
      return (error as { status?: unknown }).status !== 1;
    }
  }
  try {
    // /proc/<pid>/stat: "pid (comm) S …", the state after the last ")".
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
  } catch {
    return true;
  }
}
