// Pi's command line, for what Gooko leaves to it: signing in to models from a terminal (`gooko auth`) and checking MCP servers.
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";

/** The folder of the version this repository pins. Not from its entry's path: a packaged Gooko moves the entry into the bundle. */
export const PI_DIR = dirname(findPackageJSON("@earendil-works/pi-coding-agent", import.meta.url) as string);
/** The package's `bin.pi`, run with this Node: no `node` on PATH needed. */
export const PI_CLI_ENTRY = join(PI_DIR, "dist", "bundle", "cli.js");

let version: string | undefined;
export function piVersion(): string {
  if (version === undefined) {
    try {
      version = (JSON.parse(readFileSync(join(PI_DIR, "package.json"), "utf8")) as { version: string }).version;
    } catch {
      version = "unknown";
    }
  }
  return version;
}
