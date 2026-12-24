// Where the process of an agent starts (src/agent/process.ts): worker.ts, on Pi's bundle. Pi ships its code as modules
// and as one bundle; a packaged Gooko has the bundle alone. It loads in half the time and takes 20 MB less, for each
// conversation that is open, so a checkout runs on it too.
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PI_DIR } from "../pi-cli.ts";

const PI = "@earendil-works/pi-coding-agent";
const bundle = pathToFileURL(join(PI_DIR, "dist", "bundle", "index.js")).href;
registerHooks({ resolve: (specifier, context, next) => next(specifier === PI ? bundle : specifier, context) });

await import("./worker.ts");
