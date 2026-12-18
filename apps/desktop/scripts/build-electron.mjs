// Bundles Electron's main process and its preload (electron/) into dist-electron/, the files the app runs:
// main.cjs with the packages it needs left as requires, preload.cjs as the one file a sandboxed preload must be,
// and the preset avatars the main process reads from beside itself.
//   node scripts/build-electron.mjs
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "rolldown";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "electron");
const out = join(root, "dist-electron");
/** What the main process loads at run time from node_modules (scripts/package.mjs stages the first three). */
export const ELECTRON_MAIN_DEPS = ["ws", "htmlparser2", "ipaddr.js"];

/** A sandboxed preload can load `electron` and nothing else: anything left as a require would fail in the window. */
function assertSelfContainedPreload(file) {
  const foreign = [...readFileSync(file, "utf8").matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]).filter((id) => id !== "electron");
  if (foreign.length) throw new Error(`dist-electron/preload.cjs requires ${[...new Set(foreign)].join(", ")}; a sandboxed preload may only require electron`);
}

export async function buildElectron() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await Promise.all([
    build({
      input: join(source, "main.ts"),
      platform: "node",
      logLevel: "warn",
      external: ["electron", "original-fs", ...ELECTRON_MAIN_DEPS, /^node:/],
      output: { file: join(out, "main.cjs"), format: "cjs" },
    }),
    build({
      input: join(source, "preload.ts"),
      platform: "node",
      logLevel: "warn",
      external: ["electron"],
      output: { file: join(out, "preload.cjs"), format: "cjs" },
    }),
  ]);
  assertSelfContainedPreload(join(out, "preload.cjs"));
  cpSync(join(source, "avatars"), join(out, "avatars"), { recursive: true });
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildElectron();
  console.log("electron: built dist-electron/");
}
