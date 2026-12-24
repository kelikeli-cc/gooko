// Where the process of an agent starts (src/agent/process.ts): worker.ts, on Pi's bundle. Pi ships its code as modules
// and as one bundle; a packaged Gooko has the bundle alone. It loads in half the time and takes 20 MB less, for each
// conversation that is open, so a checkout runs on it too.
import { enableCompileCache, flushCompileCache, registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PI_DIR } from "../pi-cli.ts";
import { compileCache } from "./compile-cache.ts";

const PI = "@earendil-works/pi-coding-agent";
const bundle = pathToFileURL(join(PI_DIR, "dist", "bundle", "index.js")).href;
registerHooks({ resolve: (specifier, context, next) => next(specifier === PI ? bundle : specifier, context) });

// Compiled once for all conversations: the next ones start in two thirds of the time. In Gooko's own folder, not the
// shared temporary one: whoever can write there would have their code run here.
if (process.env.GOOKO_HOME) {
  enableCompileCache(compileCache(process.env.GOOKO_HOME));
  // Node writes it as the process ends, and this one can stay for hours.
  setTimeout(flushCompileCache, 5_000).unref();
}

await import("./worker.ts");
