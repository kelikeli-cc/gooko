// One coding session started the way Gooko's server starts one, in a throwaway Gooko home: the project and its git
// worktree, the session's row, the launch the server builds for it (src/gooko/launch.ts, src/conversation-fit.ts) and a
// Pi RPC child with the bridge, spawned with the arguments and environment of ConversationHost's #start
// (src/conversations.ts). What it records is the trace the metrics come from (evals/score.ts).
//
// The home is new for each run; only the model login is shared: the person's Pi directory links `auth.json` and
// `models.json` to `piDir` (by default Gooko's own, ~/.gooko/pi), as the server links every person's. The proxy is the
// real install's, so model traffic goes where the owner set it to go.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { conversationLaunch } from "../src/conversation-fit.ts";
import { buildLaunch } from "../src/gooko/launch.ts";
import { ensurePersonPiDir } from "../src/gooko/person.ts";
import { conversationSessionDir, type GookoHome, gookoHome, piEnv, proxyFor, userEnv } from "../src/home.ts";
import { mainOf, personGookoDir, personHome } from "../src/people.ts";
import { PiProcess } from "../src/pi/rpc.ts";
import { saveProject } from "../src/projects/config.ts";
import { Store } from "../src/store.ts";
import { type Arm, armModel, armPrompt } from "./arm.ts";
import { treeHash } from "./probe.ts";

const BRIDGE = fileURLToPath(new URL("../extensions/gooko-bridge.ts", import.meta.url));

/** One tool call, as recorded. */
export interface CallRecord {
  readonly tool: string;
  /** A short summary of the arguments: a path, a pattern; for bash the command itself is in `command`. */
  readonly summary: string;
  /** bash only: the command, cut to 2,000 characters. */
  readonly command?: string;
  readonly error: boolean;
  /** bash only: the shell's exit code, when Pi reports one. */
  readonly exitCode?: number;
  /** Milliseconds from the prompt to the call's start, and how long it ran. */
  readonly at: number;
  readonly ms: number;
  /**
   * The workspace's tree hash (evals/probe.ts treeHash) when the runner read the call's end. A call after which it
   * differs from the one before changed the workspace. Calls Pi runs together in one message can see each other's
   * changes: a change is then credited to a neighbour in that message.
   */
  readonly tree: string;
}

export type End = "settled" | "timeout" | "aborted" | "error";

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** In dollars, as Pi reports it (the provider's, or Pi's catalog estimate). */
  cost: number;
}

export interface SessionTrace {
  readonly end: End;
  /** What went wrong, for `error` and `timeout`. */
  readonly error?: string;
  readonly wallMs: number;
  /** Pi's turns (`turn_end` events): one per model request that finished. */
  readonly turns: number;
  /** The session's own assistant messages, summed. */
  readonly usage: Usage;
  /**
   * Model requests an extension made on its own and recorded with `pi.appendUsage` (a subagent, the settle check,
   * Pi's cache warming), by kind, read from the Pi session file after the run.
   */
  readonly sideUsage: Record<string, Usage>;
  /** The workspace's tree hash before the prompt. */
  readonly initialTree: string;
  readonly calls: CallRecord[];
  /** The bridge's requests to the server, by method, and how often each came. */
  readonly bridge: Record<string, number>;
  /** The session's last reply, cut to 1,500 characters: for people reading results, never scored. */
  readonly finalText: string;
}

export interface SessionOptions {
  /** A folder of its own for this run (the Gooko home, the repository, the worktree). */
  readonly root: string;
  /** The repository to work on: already a git repository with one commit on `main`. */
  readonly repo: string;
  readonly prompt: string;
  readonly arm: Arm;
  readonly timeoutMs: number;
  /** Whose model login and model list the session uses (default: Gooko's own Pi directory). */
  readonly piDir?: string;
  /** Pi arguments after the server's (tests: the scripted provider). */
  readonly extraArgs?: readonly string[];
  /** Model for this run instead of the arm's (tests). */
  readonly model?: string;
}

const summaryOf = (tool: string, args: Record<string, unknown> | undefined): string => {
  if (!args) return "";
  const pick = args.path ?? args.file_path ?? args.pattern ?? args.query ?? args.url ?? args.description ?? args.command;
  return typeof pick === "string" ? pick.slice(0, 160) : `${tool}(${Object.keys(args).join(",")})`;
};

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .filter((part): part is { type: "text"; text: string } => part?.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n")
    : typeof content === "string"
      ? content
      : "";

const emptyUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });

/** The `usage` entries of the Pi session files in `dir`, summed by kind. */
export function readSideUsage(dir: string): Record<string, Usage> {
  const byKind: Record<string, Usage> = {};
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".jsonl"))) {
    for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
      if (!line.includes('"usage"')) continue;
      let entry: {
        type?: string;
        kind?: string;
        usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
      };
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.type !== "usage" || !entry.usage) continue;
      const kind = entry.kind ?? "other";
      byKind[kind] ??= emptyUsage();
      const sum = byKind[kind];
      sum.input += entry.usage.input ?? 0;
      sum.output += entry.usage.output ?? 0;
      sum.cacheRead += entry.usage.cacheRead ?? 0;
      sum.cacheWrite += entry.usage.cacheWrite ?? 0;
      sum.cost += entry.usage.cost?.total ?? 0;
    }
  }
  return byKind;
}

/** The arm's canned answer to a bridge request, as the dialog reply the bridge reads; cancelled for a method it does not name. */
export function hostAnswer(arm: Arm, method: string): { value: string } | { cancelled: true } {
  const host = arm.host ?? {};
  return Object.hasOwn(host, method) ? { value: JSON.stringify(host[method]) } : { cancelled: true };
}

/** A Gooko home of its own, with one owner, the real install's proxy and model login. */
function evalHome(root: string, piDir: string | undefined): { home: GookoHome; store: Store; owner: string } {
  const real = gookoHome();
  const proxy = proxyFor(real).url;
  const base = gookoHome({ GOOKO_HOME: join(root, "home") });
  const home: GookoHome = { root: base.root, sessionsDir: base.sessionsDir, piDir: piDir ?? real.piDir, ...(proxy ? { httpProxy: proxy } : {}) };
  for (const dir of [home.root, home.sessionsDir, join(home.root, "server"), join(home.root, "shared", "data")]) mkdirSync(dir, { recursive: true });
  const store = new Store(join(home.root, "app.sqlite"));
  const owner = store.accounts.owner().id;
  mkdirSync(join(personGookoDir(home, owner), "skills"), { recursive: true });
  ensurePersonPiDir(home, owner);
  return { home, store, owner };
}

/**
 * The session's row and launch: a project on `repo` whose session works in a git worktree of it (what a project with
 * worktrees on does), and what the server's host does in #start, the launch with its scratch folder, written to the file
 * Pi appends to its system prompt, as the arm changes it.
 */
async function openSession(options: SessionOptions, home: GookoHome, store: Store, owner: string) {
  const project = await saveProject(home, { userId: owner, title: "app", folders: [options.repo] });
  const id = `${project}-task-${Math.random().toString(16).slice(2, 8)}`;
  const sessionDir = join(options.root, "worktrees", id);
  const workspace = join(sessionDir, "app");
  const branch = "gooko/task";
  mkdirSync(sessionDir, { recursive: true });
  const added = spawnSync("git", ["worktree", "add", "-q", "-b", branch, workspace, "main"], { cwd: options.repo, encoding: "utf8" });
  if (added.status !== 0) throw new Error(`git worktree add: ${added.stderr}`);
  const model = options.model ?? armModel(options.arm);
  store.upsertConversation({
    id,
    kind: "session",
    cwd: workspace,
    title: "Task",
    userId: owner,
    origin: "owner",
    ownerConversation: mainOf(owner),
    project,
    branch,
    base: "main",
    status: "ready",
    workspaces: [{ repo: options.repo, name: "app", folder: "app", path: workspace, git: true, worktree: true, branch, base: "main", primary: true }],
    model,
    ...(options.arm.thinking ? { thinking: options.arm.thinking } : {}),
  });
  store.setSessionDir(id, sessionDir);
  const launch = await conversationLaunch(home, store.conversation(id)!, (row) =>
    buildLaunch({ home, store, activeRunSchedule: () => undefined, sessionPort: () => undefined, cuaDriverInstalled: () => false }, row),
  );
  const piSessions = conversationSessionDir(home, id);
  const appendFile = join(piSessions, "append-system-prompt.md");
  writeFileSync(appendFile, armPrompt(options.arm, launch.appendSystemPrompt));
  return { id, workspace, model, launch, piSessions, appendFile };
}

/** Opens the session, sends the prompt and waits until Pi settles or the time is up. A crash or a timeout is in `end`. */
export async function runSession(options: SessionOptions): Promise<{ trace: SessionTrace; workspace: string }> {
  const { home, store, owner } = evalHome(options.root, options.piDir);
  let opened: Awaited<ReturnType<typeof openSession>>;
  try {
    opened = await openSession(options, home, store, owner);
  } catch (error) {
    store.close();
    throw error;
  }
  const { id, workspace, model, launch, piSessions, appendFile } = opened;
  const [provider, ...rest] = model.split("/");
  // HOME of its own, as the prompt lab does: the developer's ~/.agents/skills and dotfiles stay out of the run.
  const hostHome = join(options.root, "home-dir");
  mkdirSync(hostHome, { recursive: true });

  const bridge: Record<string, number> = {};
  const calls: CallRecord[] = [];
  const started = new Map<string, { at: number; args: Record<string, unknown> | undefined }>();
  const usage = emptyUsage();
  let turns = 0;
  let finalText = "";
  let lastStop: { reason?: string; error?: string } = {};
  let aborted = false;
  const t0 = Date.now();
  const deadline = t0 + options.timeoutMs;
  const initialTree = treeHash(workspace);

  const pi = new PiProcess({
    args: [
      "--session-dir",
      piSessions,
      ...launch.args,
      "-e",
      BRIDGE,
      "--append-system-prompt",
      appendFile,
      "--provider",
      provider!,
      "--model",
      rest.join("/"),
      ...(options.arm.thinking ? ["--thinking", options.arm.thinking] : []),
      ...(options.extraArgs ?? []),
    ],
    cwd: workspace,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      ...userEnv(),
      HOME: hostHome,
      LANG: "en_US.UTF-8",
      ...launch.env,
      ...piEnv(personHome(home, owner)),
      GOOKO_CONVERSATION: id,
      GOOKO_KIND: "session",
      ...options.arm.env,
    },
    onDialog: (request) => {
      if (request.method !== "input" || !request.title.startsWith("gooko:")) return { cancelled: true };
      const method = request.title.slice("gooko:".length);
      bridge[method] = (bridge[method] ?? 0) + 1;
      return hostAnswer(options.arm, method);
    },
  });
  pi.onEvent((event) => {
    const e = event as JsonAgentSessionEvent;
    if (e.type === "tool_execution_start") started.set(e.toolCallId, { at: Date.now() - t0, args: e.args as Record<string, unknown> | undefined });
    else if (e.type === "tool_execution_end") {
      const now = Date.now() - t0;
      const at = started.get(e.toolCallId)?.at ?? now;
      const args = started.get(e.toolCallId)?.args;
      const result = e.result as { structuredContent?: { exit_code?: unknown } } | undefined;
      const exitCode = result?.structuredContent?.exit_code;
      calls.push({
        tool: e.toolName,
        summary: summaryOf(e.toolName, args),
        ...(e.toolName === "bash" && typeof args?.command === "string" ? { command: args.command.slice(0, 2000) } : {}),
        error: e.isError,
        ...(typeof exitCode === "number" ? { exitCode } : {}),
        at,
        ms: now - at,
        tree: treeHash(workspace),
      });
    } else if (e.type === "turn_end") turns += 1;
    else if (e.type === "message_end" && e.message.role === "assistant") {
      const message = e.message as { usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } } };
      usage.input += message.usage?.input ?? 0;
      usage.output += message.usage?.output ?? 0;
      usage.cacheRead += message.usage?.cacheRead ?? 0;
      usage.cacheWrite += message.usage?.cacheWrite ?? 0;
      usage.cost += message.usage?.cost?.total ?? 0;
      const assistant = e.message as { content?: unknown; stopReason?: string; errorMessage?: string };
      lastStop = { reason: assistant.stopReason, error: assistant.errorMessage };
      const text = textOf(assistant.content);
      if (text.trim()) finalText = text.slice(0, 1500);
    } else if (e.type === "agent_settled") aborted = e.aborted;
  });

  let end: End = "settled";
  let wallMs = 0;
  let error: string | undefined;
  try {
    await pi.start();
    const settled = pi.settled(Math.max(1, deadline - Date.now()));
    // When Pi refuses the prompt nobody awaits this wait: it ends with an error once Pi is stopped, and is caught here.
    settled.catch(() => undefined);
    await pi.send({ type: "prompt", message: options.prompt });
    await settled;
    // A follow-up an extension queued at the end (a check, a wrap-up) starts a new run: wait for that one too.
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      // Listening before asking: a run that settles while the answer is on its way is not missed.
      const idle = new AbortController();
      const next = pi.settled(Math.max(1, deadline - Date.now()), idle.signal);
      const state = await pi.getState();
      const busy = state.isStreaming || state.isCompacting || (state.pendingMessageCount ?? 0) > 0;
      if (!busy) idle.abort();
      await next;
      if (!busy) break;
    }
    if (aborted) end = "aborted";
    else if (lastStop.reason === "error") {
      end = "error";
      error = lastStop.error ?? "the model request failed";
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    end = /No agent_settled within/.test(message) ? "timeout" : "error";
    error = message.slice(0, 1000);
    if (end === "timeout") {
      await pi.send({ type: "abort" }).catch(() => undefined);
      await pi.settled(5_000).catch(() => undefined);
    }
  } finally {
    wallMs = Date.now() - t0;
    await pi.stop();
    store.close();
  }
  return {
    trace: { end, ...(error ? { error } : {}), wallMs, turns, usage, sideUsage: readSideUsage(piSessions), initialTree, calls, bridge, finalText },
    workspace,
  };
}
