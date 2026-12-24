// The PATH of the server launchd starts: launchd gives a job only its plist's fixed PATH, and the tools agents call
// (git, gh, node from mise or nvm, ffmpeg…) are in the directories the person's login shell adds. src/main.ts reads
// that PATH once at start, before anything is spawned, so a tool installed later is found after the next restart. A
// server started from a terminal has the person's PATH already. The desktop app takes it from here too, so this imports
// nothing of the server.
import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { isAbsolute } from "node:path";

/**
 * Who the commands run as, as a login shell has it: launchd gives the server these, and tools ask (xcodebuild: "Couldn't
 * find current username" without USER).
 */
export function userEnv(): Record<string, string> {
  const me = userInfo();
  return {
    HOME: process.env.HOME || me.homedir,
    USER: process.env.USER || me.username,
    LOGNAME: process.env.LOGNAME || me.username,
    SHELL: process.env.SHELL || me.shell || "/bin/zsh",
  };
}

/** The fixed PATH of both plists (scripts/launchd.sh, apps/desktop/electron/server-install.ts), and the last resort. */
export const FALLBACK_PATH = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const TIMEOUT_MS = 8_000;

/** Runs `shell args` with `env` and gives its standard output, whatever it printed before it failed or was killed. */
export type ShellRunner = (shell: string, args: readonly string[], env: Record<string, string>, timeoutMs: number) => Promise<string>;

const runShell: ShellRunner = (shell, args, env, timeoutMs) =>
  new Promise((resolve) => {
    const child = execFile(shell, args, { encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL", env }, (_error, stdout) => resolve(stdout || ""));
    // A prompt in a startup file reads end of input instead of waiting.
    child.stdin?.end();
  });

/** The PATH between the markers; what a startup file prints around it is not part of it. */
export function parseShellPath(output: string): string | undefined {
  return /__GOOKO_PATH__(.*?)__END__/s.exec(output)?.[1]?.trim() || undefined;
}

/**
 * The service's own directories first (the app's copy puts its bin/ with rg and fd there), then the login shell's,
 * then what else the process had and the two Homebrew prefixes; each once, absolute ones only.
 */
export function mergePath(current: string, shellPath: string | undefined): string {
  const had = current.split(":");
  const dirs = [...had.filter((dir) => !FALLBACK_PATH.includes(dir)), ...(shellPath ?? "").split(":"), ...had, "/opt/homebrew/bin", "/usr/local/bin"];
  return [...new Set(dirs.filter((dir) => dir && isAbsolute(dir)))].join(":");
}

/**
 * The PATH the server should run with: `current` merged with the account's login shell's (interactive first, where
 * most people set it; then a plain login shell). Gives up after `timeoutMs` in all and keeps `current` and the
 * Homebrew prefixes. `$SHELL` is not set under launchd: the account's shell is used (`userEnv`).
 */
export async function loginShellPath(
  current: string,
  { run = runShell, timeoutMs = TIMEOUT_MS }: { run?: ShellRunner; timeoutMs?: number } = {},
): Promise<string> {
  const env: Record<string, string> = { ...userEnv(), TERM: "dumb" };
  const shell = env.SHELL || "/bin/zsh";
  const deadline = Date.now() + timeoutMs;
  const ask = async () => {
    for (const flags of ["-ilc", "-lc"]) {
      const left = deadline - Date.now();
      if (left <= 0) return undefined;
      const found = parseShellPath(await run(shell, [flags, 'printf "__GOOKO_PATH__%s__END__" "$PATH"'], env, left));
      if (found) return found;
    }
    return undefined;
  };
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, timeoutMs, undefined);
  });
  const found = await Promise.race([ask(), late]).finally(() => clearTimeout(timer));
  return mergePath(current, found);
}
