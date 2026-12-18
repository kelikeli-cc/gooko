// Whether git can run on this Mac. Without Apple's command line tools `/usr/bin/git` is only a stub: running it opens
// the system's "install the command line tools" dialog and fails. So the stub is never run to find out: a git found on
// PATH elsewhere (Homebrew) counts; `/usr/bin/git` counts when the developer directory `xcode-select -p` names has a
// git in it (the command line tools, or Xcode). Without git Gooko still runs: memory and settings are not versioned
// and git projects cannot be added.
import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";

let found = false;
let forced: boolean | undefined;

function onPath(name: string, path = process.env.PATH ?? ""): string | undefined {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {}
  }
  return undefined;
}

function detect(): boolean {
  const git = onPath("git");
  if (!git) return false;
  if (process.platform !== "darwin" || git !== "/usr/bin/git") return true;
  try {
    // Only reads the selected developer directory; unlike the stub it never opens a dialog.
    const developer = execFileSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim();
    accessSync(join(developer, "usr", "bin", "git"), constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Whether git can run here. Found once, it stays; missing, it is looked for again (the tools may have been installed since). */
export function gitAvailable(): boolean {
  if (forced !== undefined) return forced;
  found ||= detect();
  return found;
}

/** For tests: what to answer instead of looking. */
export function setGitAvailableForTests(value: boolean | undefined): void {
  forced = value;
}
