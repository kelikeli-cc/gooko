// Pi's command line, for what Gooko leaves to it: signing in to models from a terminal (`gooko auth`) and to MCP servers.
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The folder of the version this repository pins. */
export const PI_DIR = fileURLToPath(new URL("..", import.meta.resolve("@earendil-works/pi-coding-agent")));
/** The package's `bin.pi`, run with this Node: no `node` on PATH needed. */
export const PI_CLI_ENTRY = join(PI_DIR, "dist", "bundle", "cli.js");
