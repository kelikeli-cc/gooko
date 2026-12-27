// On-demand per-session runner for a project's optional `start.sh` script (dev servers, watchers, preview tasks).
// Each session runs at most one managed process group, keeps a bounded log ring buffer, extracts localhost preview
// URLs from output, and is terminated cleanly on session archive or server shutdown.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { clientError } from "../client-errors.ts";
import { conversationMark, type GookoHome } from "../home.ts";
import { withProjectEnv } from "../projects/session-env.ts";
import type { Project } from "../projects.ts";
import type { SessionRunnerState } from "../protocol.ts";

const MAX_LOG_LINES = 250;
const MAX_LINE_CHARS = 8192;
const MAX_LOG_BYTES = 128 * 1024;
const MAX_URLS = 8;
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI_RE = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g");
const LOCAL_URL_RE = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?:[/?#][^\s"'`<>)\]]*)?/gi;

interface RunEntry {
  child?: ChildProcess;
  pgid?: number;
  status: "idle" | "running" | "exited" | "stopped";
  startedAt?: number;
  finishedAt?: number;
  exitCode?: number | null;
  lines: string[];
  totalBytes: number;
  partial: Record<"stdout" | "stderr", string>;
  urls: string[];
  stopping: boolean;
}

export function extractLocalUrls(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(LOCAL_URL_RE)) {
    const normalized = match[0].replace(/:\/\/(?:0\.0\.0\.0|\[::\]):/i, "://localhost:").replace(/[.,;:!?`]+$/, "");
    if (!found.includes(normalized)) found.push(normalized);
  }
  return found;
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

function capLine(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line;
}

export class SessionRunner {
  readonly #runs = new Map<string, RunEntry>();
  #closed = false;

  status(conversationId: string, configured: boolean): SessionRunnerState {
    const entry = this.#runs.get(conversationId);
    if (!entry) {
      return { configured, status: "idle", urls: [], log: "" };
    }
    const partials = Object.values(entry.partial).filter(Boolean);
    const urls = new Set(entry.urls);
    for (const partial of partials) {
      for (const url of extractLocalUrls(stripAnsi(partial))) {
        if (urls.size < MAX_URLS) urls.add(url);
      }
    }
    return {
      configured,
      status: entry.status,
      startedAt: entry.startedAt,
      finishedAt: entry.finishedAt,
      exitCode: entry.exitCode,
      urls: [...urls],
      log: [...entry.lines, ...partials].join("\n"),
    };
  }

  isRunning(conversationId: string): boolean {
    return this.#runs.get(conversationId)?.status === "running";
  }

  /** Process group ID of the running `start.sh` tree (used to exclude managed children from external process checks). */
  pgid(conversationId: string): number | undefined {
    const entry = this.#runs.get(conversationId);
    return entry?.status === "running" ? entry.pgid : undefined;
  }

  start(home: GookoHome, conversationId: string, project: Project, cwd: string, env: NodeJS.ProcessEnv): SessionRunnerState {
    if (this.#closed) {
      throw clientError("Gooko is restarting. Start the script again in a moment.", "Gooko 正在重启，请稍后再启动脚本", "restarting");
    }
    if (!project.start || !existsSync(project.start)) {
      throw clientError("This project doesn’t have a start script (start.sh) yet", "该项目尚未配置启动脚本（start.sh）", "not_configured");
    }
    const existing = this.#runs.get(conversationId);
    if (existing?.status === "running") {
      return this.status(conversationId, true);
    }
    const entry: RunEntry = {
      status: "running",
      startedAt: Date.now(),
      lines: [],
      totalBytes: 0,
      partial: { stdout: "", stderr: "" },
      urls: [],
      stopping: false,
    };
    this.#runs.set(conversationId, entry);

    const child = spawn("/bin/bash", [project.start], {
      cwd,
      env: {
        ...withProjectEnv(project, env),
        GOOKO_MAIN_CHECKOUT: project.repo,
        GOOKO_WORKTREE: cwd,
        ...conversationMark(home, conversationId),
      },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    entry.child = child;
    entry.pgid = child.pid;

    const pushLine = (rawLine: string) => {
      const cleanLine = capLine(stripAnsi(rawLine));
      for (const url of extractLocalUrls(cleanLine)) {
        if (!entry.urls.includes(url) && entry.urls.length < MAX_URLS) {
          entry.urls.push(url);
        }
      }
      entry.lines.push(cleanLine);
      entry.totalBytes += Buffer.byteLength(cleanLine, "utf8") + 1;
      while (entry.lines.length > MAX_LOG_LINES || (entry.totalBytes > MAX_LOG_BYTES && entry.lines.length > 1)) {
        const dropped = entry.lines.shift();
        if (dropped !== undefined) entry.totalBytes -= Buffer.byteLength(dropped, "utf8") + 1;
      }
    };

    const appendText = (stream: keyof RunEntry["partial"], text: string) => {
      if (!text) return;
      const normalized = text.replace(/\r\n?/g, "\n");
      const combined = entry.partial[stream] + normalized;
      const parts = combined.split("\n");
      const tail = parts.pop() ?? "";
      for (const line of parts) pushLine(line);
      entry.partial[stream] = tail.slice(0, MAX_LINE_CHARS);
    };

    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    child.stdout?.on("data", (buf: Buffer) => appendText("stdout", stdoutDecoder.write(buf)));
    child.stderr?.on("data", (buf: Buffer) => appendText("stderr", stderrDecoder.write(buf)));
    child.on("close", (code) => {
      appendText("stdout", stdoutDecoder.end());
      appendText("stderr", stderrDecoder.end());
      if (entry.partial.stdout) pushLine(entry.partial.stdout);
      if (entry.partial.stderr) pushLine(entry.partial.stderr);
      entry.partial.stdout = "";
      entry.partial.stderr = "";
      entry.child = undefined;
      entry.pgid = undefined;
      entry.finishedAt = Date.now();
      entry.exitCode = code;
      entry.status = entry.stopping ? "stopped" : "exited";
      entry.stopping = false;
    });
    child.on("error", (error) => {
      appendText("stderr", `\n[runner error] ${error instanceof Error ? error.message : String(error)}\n`);
      entry.child = undefined;
      entry.pgid = undefined;
      entry.finishedAt = Date.now();
      entry.exitCode = -1;
      entry.status = entry.stopping ? "stopped" : "exited";
      entry.stopping = false;
    });

    return this.status(conversationId, true);
  }

  async stop(conversationId: string, configured = true): Promise<SessionRunnerState> {
    const entry = this.#runs.get(conversationId);
    const child = entry?.child;
    const pgid = entry?.pgid ?? child?.pid;
    if (entry?.status !== "running") {
      return this.status(conversationId, configured);
    }
    entry.stopping = true;
    if (!pgid) {
      entry.status = "stopped";
      entry.finishedAt = Date.now();
      entry.stopping = false;
      return this.status(conversationId, configured);
    }
    // Always signal the entire detached process group even if the leader shell already exited while grandchildren remain open.
    const exited = child ? new Promise<void>((resolve) => child.once("close", () => resolve())) : Promise.resolve();
    try {
      process.kill(-pgid, "SIGTERM");
    } catch {}
    const killTimer = setTimeout(() => {
      try {
        process.kill(-pgid, "SIGKILL");
      } catch {}
    }, 5000);
    killTimer.unref();
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          waitTimer = setTimeout(resolve, 6500);
          waitTimer.unref();
        }),
      ]);
    } finally {
      clearTimeout(killTimer);
      if (waitTimer) clearTimeout(waitTimer);
    }
    if (entry.status === "running") {
      entry.status = "stopped";
      entry.finishedAt = Date.now();
      entry.child = undefined;
      entry.pgid = undefined;
      entry.stopping = false;
    }
    return this.status(conversationId, configured);
  }

  forget(conversationId: string): void {
    this.#runs.delete(conversationId);
  }

  async stopAll(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#runs.keys()].map((id) => this.stop(id, false).catch(() => undefined)));
  }
}
