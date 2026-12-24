// Live MCP server probing via `pi mcp list`, and the app's side of a sign-in (its other side: login-worker.ts).

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { type ClientLanguage, clientError, type LocalText, pick } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { jsonLines } from "../jsonl.ts";
import { PI_CLI_ENTRY } from "../pi-cli.ts";
import type { McpProbeServer } from "../protocol.ts";
import { safeSlice } from "../shared/message-format.ts";
import { hasOwnAuthorization } from "./agent.ts";
import { normalizeExposure, type RawMcpFile, readRawMcpFile, VALID_SERVER_NAME } from "./config.ts";
import type { LoginOutput } from "./login-worker.ts";
import { signInStore } from "./oauth-store.ts";
import { problemOf, unreadValueText } from "./problems.ts";

/** Parses the JSON output of `pi mcp list --json` (`tools` is `string[]`; per-tool overrides live in `toolExposure`). */
/** `configured`: the servers as Pi reads them. One with a key of its own that is refused needs another key, not a sign-in. */
export function parseProbeMcpJson(
  stdout: string,
  configured: RawMcpFile["mcpServers"] = {},
): { readonly servers: readonly McpProbeServer[]; readonly errors: readonly string[] } {
  const parsed = JSON.parse(stdout) as {
    servers?: {
      name: string;
      state?: string;
      enabled?: boolean;
      exposure?: string;
      transport?: string;
      error?: string;
      toolExposure?: Record<string, string>;
      tools?: string[];
    }[];
    errors?: (string | { message?: string })[];
  };
  const NEEDS_AUTH_STATE = /^(?:needs[-_]?auth|unauthori[sz]ed|auth[-_]?required|login[-_]?required)$/i;
  const NEEDS_AUTH_ERROR =
    /\b(?:unauthori[sz]ed|auth(?:entication|orization)?\s*(?:required|failed|error|expired)|needs?[-\s]?auth|sign[-\s]?in\s+required|http\s+401|status(?:\s+code)?\s*:?\s*401|401\s+unauthori[sz]ed)\b/i;
  const servers: McpProbeServer[] = (parsed.servers ?? []).map((s) => {
    const rawState = s.state ?? "unknown";
    const canNeedAuth = s.enabled !== false && s.transport !== "stdio" && rawState !== "connected" && rawState !== "disabled";
    const refused = canNeedAuth && (NEEDS_AUTH_STATE.test(rawState) || NEEDS_AUTH_ERROR.test(s.error ?? ""));
    const keyRefused = refused && hasOwnAuthorization(configured[s.name]?.headers);
    const state = keyRefused ? "failed" : refused ? "needs-auth" : rawState;
    const problem = keyRefused ? ({ kind: "key-refused" } as const) : state !== "connected" && state !== "needs-auth" ? problemOf(s.error) : undefined;
    return {
      name: s.name,
      state,
      enabled: s.enabled !== false,
      exposure: normalizeExposure(s.exposure),
      transport: s.transport,
      ...(s.error ? { error: s.error } : {}),
      ...(problem ? { problem } : {}),
      tools: (s.tools ?? []).flatMap((t) => {
        if (typeof t !== "string") return [];
        const exp = s.toolExposure?.[t];
        return [{ name: t, ...(exp ? { exposure: normalizeExposure(exp) } : {}) }];
      }),
    };
  });
  const errors = (parsed.errors ?? []).map((e) => (typeof e === "string" ? e : (e.message ?? JSON.stringify(e))));
  return { servers, errors };
}

/** Runs `pi mcp list --json` against Gooko's Pi directory to probe live connectivity, OAuth state, and tool lists. */
export async function probeMcpServers(
  home: GookoHome,
  env: NodeJS.ProcessEnv,
): Promise<{ readonly servers: readonly McpProbeServer[]; readonly errors: readonly string[] }> {
  const runEnv = { ...env, PI_CODING_AGENT_DIR: home.piDir };
  let stdout = "";
  try {
    const res = await promisify(execFile)(process.execPath, [PI_CLI_ENTRY, "mcp", "list", "--json"], {
      env: runEnv,
      timeout: 45_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch (error) {
    // `pi mcp list --json` exits with status 1 when any server failed, while still writing valid JSON to stdout.
    const err = error as { stdout?: string; stderr?: string; message?: string };
    if (typeof err.stdout === "string" && err.stdout.trim().startsWith("{")) {
      stdout = err.stdout;
    } else {
      throw err.stderr?.trim() || err.message
        ? new Error(err.stderr?.trim() || err.message)
        : clientError("Checking the MCP integration failed", "检测 MCP 服务失败");
    }
  }
  return parseProbeMcpJson(stdout, readRawMcpFile(home).mcpServers);
}

/**
 * Validates that a pasted OAuth redirect URL targets only the local loopback callback listener of a sign-in under way,
 * matching the port and path from `authUrl`'s `redirect_uri` to prevent SSRF.
 */
export function validateLoopbackRedirect(pastedUrl: string, authUrl?: string): { readonly port: number; readonly path: string } {
  let parsed: URL;
  try {
    parsed = new URL(pastedUrl.trim());
  } catch {
    throw clientError("Paste the full callback URL the browser was sent to", "请粘贴浏览器跳转后的完整回调 URL");
  }
  if (parsed.protocol !== "http:" || (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1")) {
    throw clientError(
      "The callback URL must point to this computer (http://localhost or http://127.0.0.1)",
      "回调 URL 必须指向本机地址（http://localhost 或 http://127.0.0.1）",
    );
  }
  const port = parsed.port ? Number(parsed.port) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw clientError("Invalid port in the callback URL", "回调 URL 端口号无效");
  }
  if (!authUrl) {
    throw clientError("The sign-in link isn’t ready yet. Try again in a moment or start sign-in again.", "登录链接尚未就绪，请稍后再试或重新发起登录");
  }
  let expected: URL;
  try {
    const expectedRaw = new URL(authUrl).searchParams.get("redirect_uri");
    if (!expectedRaw) throw new Error("missing redirect_uri");
    expected = new URL(expectedRaw);
  } catch {
    throw clientError("Can’t verify this sign-in’s callback address. Sign in again.", "无法校验本次登录的回调地址，请重新发起登录");
  }
  if (expected.protocol !== "http:" || (expected.hostname !== "localhost" && expected.hostname !== "127.0.0.1")) {
    throw clientError("This sign-in doesn’t use a local callback address", "本次登录未使用本机回调地址");
  }
  const expectedPort = expected.port ? Number(expected.port) : 80;
  if (port !== expectedPort || parsed.pathname !== expected.pathname) {
    throw clientError(
      `The callback URL doesn’t match this sign-in (expected port ${expectedPort}, path ${expected.pathname})`,
      `回调 URL 与本次登录不匹配（应为端口 ${expectedPort}、路径 ${expected.pathname}）`,
    );
  }
  return { port, path: `${parsed.pathname}${parsed.search}` };
}

function forwardLoopbackCallback(port: number, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const ok = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = httpRequest({ host: "127.0.0.1", port, path, method: "GET", timeout: 10_000, agent: false }, (res) => {
      const code = res.statusCode ?? 500;
      const finish = () => {
        if (code >= 400) fail(clientError(`The local callback answered with an error (HTTP ${code})`, `本机回调服务返回错误状态（HTTP ${code}）`));
        else ok();
      };
      res.resume();
      res.on("end", finish);
      res.on("close", finish);
      res.on("error", (err) => fail(err));
    });
    req.on("timeout", () => {
      req.destroy(clientError("The local callback did not answer in time", "本机回调服务响应超时"));
    });
    // Nothing listens there any more: the sign-in ended (finished, timed out or cancelled).
    req.on("error", (err) =>
      fail(
        (err as { code?: string }).code === "ECONNREFUSED"
          ? clientError("This sign-in is no longer waiting. Start sign-in again.", "本次登录已不在等待，请重新发起登录")
          : err,
      ),
    );
    req.end();
  });
}

const LOGIN_WORKER = fileURLToPath(new URL("./login-worker.ts", import.meta.url));
/** A little over the worker's own limit: it says itself that nobody finished in time. */
const LOGIN_LIMIT_MS = 260_000;
/**
 * What a cancelled worker has to save a refresh under way: the old refresh token may be spent already. Longer than Pi
 * gives a request to the authorization server (15 s). The worker stops listening at once; neither the person nor a shutdown waits for it.
 */
const STOP_GRACE_MS = 20_000;

interface ActiveLogin {
  readonly id: string;
  /** The language of the device that started it, for the status text. */
  readonly language?: ClientLanguage;
  readonly server: string;
  /** The Pi directory the login is for: whose it is. */
  readonly piDir: string;
  readonly child: ChildProcess;
  readonly hardTimer: NodeJS.Timeout;
  /** Resolves once it is over, however it ended. */
  readonly over: Promise<void>;
  readonly end: () => void;
  readonly initiatorDeviceId?: string;
  readonly isLocal?: boolean;
  authUrl?: string;
  state: "starting" | "waiting" | "done" | "error";
  message: LocalText | string;
}

/** A sign-in as the app sees it. */
interface LoginView {
  readonly state: ActiveLogin["state"];
  readonly authUrl?: string;
  readonly message: string;
  readonly initiatorDeviceId?: string;
  readonly isLocal?: boolean;
}

const resolveLoginMessage = (message: LocalText | string, language?: ClientLanguage): string =>
  typeof message === "string" ? message : pick(message, language);

const terminal = (session: ActiveLogin) => session.state === "done" || session.state === "error";

/** What a sign-in that did not work says: the server's or Pi's own words after what went wrong. */
function failureText(output: Extract<LoginOutput, { t: "unsupported" | "timeout" | "failed" }>): LocalText {
  if (output.t === "unsupported") return { en: "This integration doesn’t use browser sign-in", zh: "这个集成不使用浏览器登录" };
  if (output.t === "timeout") return { en: "Sign-in wasn’t finished in time. Start it again.", zh: "登录超时，请重新发起登录" };
  let { step, message } = output;
  if (typeof message === "string") {
    const cut = safeSlice(message, 0, 300);
    message = unreadValueText(message) ?? { en: cut, zh: cut };
  }
  const { en, zh } = message;
  if (step === "connect") return { en: `Couldn’t connect: ${en}`, zh: `连接失败：${zh}` };
  if (step === "reconnect") return { en: `Signed in, but couldn’t connect: ${en}`, zh: `已登录，但连接失败：${zh}` };
  return { en: `Sign-in failed: ${en}`, zh: `登录失败：${zh}` };
}

/** The people's sign-ins to their MCP servers, each in a worker process, so both local and remote Desktop users can complete one. */
export class McpLoginManager {
  readonly #sessions = new Map<string, ActiveLogin>();
  #stopped = false;

  /** A sign-in finished: `piDir` is the person's Pi directory (src/mcp/live.ts clears their cards). */
  onSignedIn?: (piDir: string, server: string) => void;

  /** The worker stops when its input ends; one that does not is killed. */
  #stopWorker(session: ActiveLogin): void {
    clearTimeout(session.hardTimer);
    session.child.stdin?.end();
    setTimeout(() => session.child.kill("SIGKILL"), STOP_GRACE_MS).unref();
  }

  #settle(session: ActiveLogin, state: "done" | "error", message: LocalText | string): void {
    if (terminal(session)) return;
    clearTimeout(session.hardTimer);
    session.state = state;
    session.message = message;
    session.end();
    setTimeout(() => this.#sessions.delete(session.id), 120_000).unref();
  }

  #read(session: ActiveLogin, line: string): void {
    // Cancelled, or replaced by a newer one: whatever the worker still says isn't a sign-in.
    if (terminal(session)) return;
    let output: LoginOutput;
    try {
      output = JSON.parse(line) as LoginOutput;
    } catch {
      return;
    }
    if (output.t === "authorize") {
      session.authUrl = output.url;
      session.state = "waiting";
      session.message = { en: "Waiting for browser sign-in", zh: "等待浏览器完成登录" };
    } else if (output.t !== "done") this.#settle(session, "error", failureText(output));
    else if (!output.signedIn) this.#settle(session, "error", { en: "This integration doesn’t require signing in", zh: "这个集成无需登录即可使用" });
    else {
      this.#settle(session, "done", { en: "Signed in", zh: "已登录" });
      try {
        this.onSignedIn?.(session.piDir, session.server);
      } catch (error) {
        console.error(`after signing in to ${session.server}:`, error);
      }
    }
  }

  async start(
    home: GookoHome,
    server: string,
    env: NodeJS.ProcessEnv,
    initiator?: { readonly deviceId?: string; readonly isLocal?: boolean; readonly language?: ClientLanguage },
  ): Promise<LoginView & { readonly loginId: string }> {
    if (this.#stopped) throw clientError("Gooko is stopping, so sign-in isn’t available right now", "Gooko 正在停止，暂时无法登录");
    if (!VALID_SERVER_NAME.test(server)) throw clientError(`Invalid integration name: ${server}`, `无效的集成名称：${server}`);
    // One at a time for a server in a Pi directory: the newest.
    for (const existing of this.#sessions.values()) {
      if (existing.server === server && existing.piDir === home.piDir) this.cancel(home.piDir, existing.id);
    }

    const id = randomBytes(8).toString("hex");
    const child = spawn(process.execPath, [LOGIN_WORKER, server], {
      env: { ...env, PI_CODING_AGENT_DIR: home.piDir, NODE_USE_ENV_PROXY: "1" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    child.stdin.on("error", () => {});
    const { promise: over, resolve: end } = Promise.withResolvers<void>();
    const session: ActiveLogin = {
      id,
      server,
      piDir: home.piDir,
      child,
      hardTimer: setTimeout(() => {
        this.#settle(session, "error", failureText({ t: "timeout" }));
        this.#stopWorker(session);
      }, LOGIN_LIMIT_MS),
      over,
      end,
      initiatorDeviceId: initiator?.deviceId,
      isLocal: initiator?.isLocal,
      ...(initiator?.language ? { language: initiator.language } : {}),
      state: "starting",
      message: { en: "Starting sign-in…", zh: "正在发起登录…" },
    };
    session.hardTimer.unref();
    this.#sessions.set(id, session);

    const { promise: spoke, resolve: heard } = Promise.withResolvers<void>();
    child.stdout.on(
      "data",
      jsonLines((line) => {
        this.#read(session, line);
        heard();
      }),
    );
    child.on("close", (code, signal) => {
      if (terminal(session)) return;
      console.error(`the sign-in to ${server} stopped by itself: ${signal ?? `exit code ${code}`}`);
      this.#settle(session, "error", {
        en: `Sign-in stopped unexpectedly${code === null ? "" : ` (${code})`}. Sign in again.`,
        zh: `登录意外中断${code === null ? "" : `（${code}）`}，请重新登录`,
      });
    });
    child.on("error", (error) => this.#settle(session, "error", error.message));

    await Promise.race([spoke, over, sleep(8_000, undefined, { ref: false })]);
    return { loginId: id, ...this.#view(session, initiator?.language) };
  }

  async complete(
    piDir: string,
    loginId: string,
    redirectUrl: string,
    language?: ClientLanguage,
  ): Promise<{ readonly state: ActiveLogin["state"]; readonly message: string }> {
    const session = this.#sessions.get(loginId);
    if (!session || session.piDir !== piDir) throw clientError("This sign-in expired. Click “Sign in” to try again.", "本次登录已过期，请重新点击「登录」");
    const lang = language ?? session.language;
    if (!terminal(session)) {
      const target = validateLoopbackRedirect(redirectUrl, session.authUrl);
      const waiting = session.message;
      session.message = { en: "Finishing sign-in…", zh: "正在完成登录验证…" };
      try {
        // The request the browser would have made: Pi's loopback listener checks the state and takes the code.
        await forwardLoopbackCallback(target.port, target.path);
      } catch (error) {
        if (!terminal(session)) session.message = waiting;
        throw error;
      }
      await Promise.race([session.over, sleep(4_000, undefined, { ref: false })]);
    }
    return { state: session.state, message: resolveLoginMessage(session.message, lang) };
  }

  #view(session: ActiveLogin, language?: ClientLanguage): LoginView {
    return {
      state: session.state,
      authUrl: session.authUrl,
      message: resolveLoginMessage(session.message, language ?? session.language),
      ...(session.initiatorDeviceId ? { initiatorDeviceId: session.initiatorDeviceId } : {}),
      ...(session.isLocal !== undefined ? { isLocal: session.isLocal } : {}),
    };
  }

  status(piDir: string, loginId: string, language?: ClientLanguage): LoginView {
    const session = this.#sessions.get(loginId);
    if (!session || session.piDir !== piDir) return { state: "error", message: pick({ en: "The sign-in has ended", zh: "本次登录已结束" }, language) };
    return this.#view(session, language);
  }

  /** The person closed the sign-in before it finished: stop waiting for the browser. */
  cancel(piDir: string, loginId: string): boolean {
    const session = this.#sessions.get(loginId);
    if (!session || session.piDir !== piDir || terminal(session)) return false;
    this.#settle(session, "error", { en: "Sign-in cancelled", zh: "已取消登录" });
    this.#stopWorker(session);
    return true;
  }

  /** Forgets the person's sign-in to a server of theirs, while it is still in the file Pi reads. */
  async logout(home: GookoHome, server: string): Promise<void> {
    const url = readRawMcpFile(home).mcpServers?.[server]?.url;
    if (!url || !URL.canParse(url)) throw clientError(`Integration not found: ${server}`, `找不到这个应用集成：${server}`);
    await signInStore(home, server, url).remove();
  }

  stop(): void {
    this.#stopped = true;
    for (const session of this.#sessions.values()) this.cancel(session.piDir, session.id);
    this.#sessions.clear();
  }
}
