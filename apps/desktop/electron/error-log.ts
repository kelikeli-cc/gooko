// The app's own error log (`desktop.log` in Electron's `logs` folder, ~/Library/Logs/Gooko on a Mac): what went wrong
// in the window or in the main process, for the packaged app, which has no developer tools to look in.
//
// It says where an error happened, never what was on screen. An error's message can quote anything (JSON.parse quotes
// what it could not read, a server's answer names a file), so only messages known to be the engine's own words are
// written; of a stack only function names and places in the app's own files are.
import fs from "node:fs";
import path from "node:path";
import type { App } from "electron";
import { type IpcRegistrar, onIpc, type Trusted } from "./ipc-main.ts";
import { PAGE_SCHEME } from "./own-page.ts";

/** What the window tells of an error; the main process believes none of it and writes only what `describeError` keeps. */
export interface ErrorReport {
  /** Caught by an error boundary while rendering, thrown outside of rendering, or a promise nobody handled. */
  readonly source: "render" | "error" | "rejection";
  readonly name?: string;
  readonly message?: string;
  readonly stack?: string;
  readonly componentStack?: string;
}

const MAX_BYTES = 1024 * 1024;
/** Different errors written in one run of the app: a loop of ever new ones must not fill the disk. */
const MAX_PER_RUN = 200;
const MAX_FRAMES = 20;
/** Longer is no error of ours; the patterns below run on what is left. */
const MAX_TEXT = 16 * 1024;

/** A property or function of the code: letters, or a minifier's few characters. Not a key, an id or a phrase. */
const NAME = String.raw`(?:[A-Za-z_$][\w$]{0,3}|[A-Za-z_$]{1,30})`;
/** The engine's and React's own messages. */
const KNOWN_MESSAGES = [
  new RegExp(String.raw`^Cannot (?:read|set) properties of (?:undefined|null)(?: \((?:reading|setting) '${NAME}'\))?$`),
  new RegExp(String.raw`^${NAME}(?:\(\.\.\.\))?(?:\.${NAME}(?:\(\.\.\.\))?){0,4} is not (?:a function|defined|iterable|a constructor)$`),
  new RegExp(`^Cannot access '${NAME}' before initialization$`),
  /^Maximum call stack size exceeded$/,
  /^Invalid (?:time value|array length|string length)$/,
  /^Failed to fetch(?: dynamically imported module)?(?=$|:)/,
  /^Minified React error #\d{1,4}(?=;)/,
];
/** `at name (…/file.js:1:2)` or `at …/file.js:1:2`, as Chromium and React write a frame; the main bundle is a bare path. */
const FRAME = new RegExp(
  String.raw`^\s*at (?:async )?(?:([\w$.<>[\] ]{1,80}) \()?(?:(?:${PAGE_SCHEME.scheme}|https?):[^\s()]*?|/[^()]*?/(?=main\.cjs:))([\w.-]{1,80}\.[cm]?[jt]sx?):(\d{1,7}):(\d{1,7})\)?$`,
);

const text = (value: unknown): string => (typeof value === "string" ? value.slice(0, MAX_TEXT) : "");

function framesOf(stack: string): string[] {
  const frames: string[] = [];
  for (const line of stack.split("\n")) {
    const [, name, file, row, column] = FRAME.exec(line) ?? [];
    if (file) frames.push(`    at ${name ? `${name} ` : ""}${file}:${row}:${column}`);
    if (frames.length === MAX_FRAMES) break;
  }
  return frames;
}

/** The lines of the log for one error: its kind, a message only when it is a known one, and where it happened. */
export function describeError(raw: { name?: unknown; message?: unknown; stack?: unknown; componentStack?: unknown }): string {
  const name = raw.name === undefined ? "something other than an Error" : (/^[A-Za-z]{1,40}$/.exec(text(raw.name))?.[0] ?? "Error");
  const message = text(raw.message);
  const known = KNOWN_MESSAGES.map((pattern) => pattern.exec(message)?.[0]).find((found) => found !== undefined);
  const lines = [`${name}: ${known ?? (message ? "(message left out)" : "(no message)")}`];
  // The stack repeats the message, which may itself quote lines that look like frames: read only what follows it.
  const stack = text(raw.stack);
  const at = stack.indexOf(message);
  if (at >= 0) lines.push(...framesOf(stack.slice(at + message.length)));
  const components = framesOf(text(raw.componentStack));
  if (components.length) lines.push("  in components", ...components);
  return lines.join("\n");
}

const SOURCES: Record<ErrorReport["source"], string> = {
  render: "rendering failed",
  error: "uncaught error in the window",
  rejection: "unhandled rejection in the window",
};

export function createErrorLog(app: Pick<App, "getPath" | "getVersion" | "on">, now: () => Date = () => new Date()) {
  const written = new Set<string>();

  /** Writes an entry the first time it happens in this run. At once: the app may be on its way down. */
  function write(entry: string): void {
    if (written.has(entry) || written.size >= MAX_PER_RUN) return;
    written.add(entry);
    try {
      const target = path.join(app.getPath("logs"), "desktop.log");
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if ((fs.statSync(target, { throwIfNoEntry: false })?.size ?? 0) > MAX_BYTES) fs.renameSync(target, `${target}.old`);
      fs.appendFileSync(target, `${now().toISOString()} ${app.getVersion()} ${entry}\n`, { mode: 0o600 });
    } catch {
      // A full disk or a folder that cannot be written: the app goes on without its log.
    }
  }

  /** From the start of the app. Only watched: Electron still shows its dialog, and renderer-recovery.ts reloads the window. */
  function watch(): void {
    const log = (what: string, thrown: unknown) => write(`${what} in the main process\n  ${describeError(thrown instanceof Error ? thrown : {})}`);
    process.on("uncaughtExceptionMonitor", (error) => log("uncaught error", error));
    process.on("unhandledRejection", (reason) => {
      console.error("[desktop] unhandled rejection:", reason);
      log("unhandled rejection", reason);
    });
    app.on("render-process-gone", (_event, _contents, { reason, exitCode }) => {
      if (reason !== "clean-exit") write(`the window's process ended: ${reason} (${exitCode})`);
    });
  }

  function registerIpc({ ipcMain, trusted }: { ipcMain: Pick<IpcRegistrar, "on">; trusted: Trusted }) {
    return onIpc(ipcMain, {
      "gooko:reportError": (event, report) => {
        if (!trusted(event) || typeof report !== "object" || report === null) return;
        const { source, ...raw } = report as { source?: unknown };
        if (typeof source !== "string" || !Object.hasOwn(SOURCES, source)) return;
        write(`${SOURCES[source as ErrorReport["source"]]}\n  ${describeError(raw)}`);
      },
    });
  }

  // Not `write`: what goes into the log is decided in this file alone.
  return { watch, registerIpc };
}
