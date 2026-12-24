// Pi's command line, for what Gooko leaves to it: signing in to models from a terminal (`gooko auth`) and to MCP servers.
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";

/** The folder of the version this repository pins. Not from its entry's path: a packaged Gooko moves the entry into the bundle. */
export const PI_DIR = dirname(findPackageJSON("@earendil-works/pi-coding-agent", import.meta.url) as string);
/** The package's `bin.pi`, run with this Node: no `node` on PATH needed. */
export const PI_CLI_ENTRY = join(PI_DIR, "dist", "bundle", "cli.js");
