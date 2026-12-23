// Live MCP server probing and OAuth loopback login bridging via `pi mcp`.

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify, stripVTControlCharacters } from "node:util";
import { type ClientLanguage, clientError, type LocalText, pick } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";
import { PI_CLI_ENTRY } from "../pi/rpc.ts";
import type { McpProbeServer } from "../protocol.ts";
import { hasOwnAuthorization } from "./agent.ts";
import { hasTokenFor, normalizeExposure, type RawMcpFile, readOAuthPresence, readRawMcpFile, VALID_SERVER_NAME } from "./config.ts";
import { problemOf } from "./problems.ts";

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
 * Validates that a pasted OAuth redirect URL targets only the local loopback callback listener spawned by `pi mcp login`,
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

interface ActiveLogin {
  readonly id: string;
  /** The language of the device that started it, for the status text. */
  readonly language?: ClientLanguage;
  readonly server: string;
  /** The Pi directory the login is for: whose it is. */
  readonly piDir: string;
  readonly child: ChildProcess;
  readonly closed: Promise<void>;
  readonly hardTimer: NodeJS.Timeout;
  readonly initiatorDeviceId?: string;
  readonly isLocal?: boolean;
  authUrl?: string;
  state: "starting" | "waiting" | "done" | "error";
  message: LocalText | string;
  /** Closed by the person: whatever the child exits with, it isn't a sign-in. */
  cancelled?: boolean;
}

const resolveLoginMessage = (message: LocalText | string, language?: ClientLanguage): string =>
  typeof message === "string" ? message : pick(message, language);

/** Creates a tiny no-op `open`/`xdg-open` shim dir so `pi mcp login` never pops a browser on the server host; only the initiating Desktop client opens the URL. */
export function ensureNoBrowserShimDir(home: GookoHome): string {
  const dir = join(home.root, "server", "no-browser-bin");
  mkdirSync(dir, { recursive: true });
  const script = "#!/bin/sh\nexit 0\n";
  for (const name of ["open", "xdg-open"]) {
    const target = join(dir, name);
    if (!existsSync(target)) {
      writeFileSync(target, script, { mode: 0o755 });
    }
    chmodSync(target, 0o755);
  }
  return dir;
}

/** Bridges `pi mcp login <server>` so both local and remote Desktop users can complete OAuth sign-in safely. */
export class McpLoginManager {
  readonly #sessions = new Map<string, ActiveLogin>();
  #stopped = false;
  /** Pi's CLI; a test swaps in a stand-in script. */
  readonly #cli: string;

  constructor(cli = PI_CLI_ENTRY) {
    this.#cli = cli;
  }

  /** A sign-in finished: `piDir` is the person's Pi directory (src/mcp/live.ts clears their cards). */
  onSignedIn?: (piDir: string, server: string) => void;

  #terminate(child: ChildProcess): void {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const pid = child.pid;
    try {
      if (pid) process.kill(-pid, "SIGTERM");
      else child.kill("SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {}
    }
    setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        if (pid) process.kill(-pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
    }, 1_500).unref();
  }

  async start(
    home: GookoHome,
    server: string,
    env: NodeJS.ProcessEnv,
    initiator?: { readonly deviceId?: string; readonly isLocal?: boolean; readonly language?: ClientLanguage },
  ): Promise<{
    readonly loginId: string;
    readonly state: ActiveLogin["state"];
    readonly authUrl?: string;
    readonly message: string;
    readonly initiatorDeviceId?: string;
    readonly isLocal?: boolean;
  }> {
    if (this.#stopped) throw clientError("Gooko is stopping, so sign-in isn’t available right now", "Gooko 正在停止，暂时无法登录");
    if (!VALID_SERVER_NAME.test(server)) throw clientError(`Invalid integration name: ${server}`, `无效的集成名称：${server}`);
    // Cancel any previous login for the same server in the same Pi directory.
    for (const [id, existing] of this.#sessions) {
      if (existing.server === server && existing.piDir === home.piDir) {
        clearTimeout(existing.hardTimer);
        this.#terminate(existing.child);
        this.#sessions.delete(id);
      }
    }

    const shimDir = ensureNoBrowserShimDir(home);
    const basePath = env.PATH ?? process.env.PATH ?? "";
    const id = randomBytes(8).toString("hex");
    const child = spawn(process.execPath, [this.#cli, "mcp", "login", server, "--timeout", "240"], {
      // Pi opens the link with the platform's `open`/`xdg-open` found on PATH (it has no option not to): the shims first.
      env: { ...env, PATH: basePath ? `${shimDir}:${basePath}` : shimDir, PI_CODING_AGENT_DIR: home.piDir },
      detached: true,
      // Pi reads a pasted redirect URL only from a terminal: a paste reaches its loopback listener instead (complete()).
      stdio: ["ignore", "pipe", "pipe"],
    });
    let resolveClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const hardTimer = setTimeout(() => {
      this.#terminate(child);
    }, 260_000);
    hardTimer.unref();
    const session: ActiveLogin = {
      id,
      server,
      piDir: home.piDir,
      child,
      closed,
      hardTimer,
      initiatorDeviceId: initiator?.deviceId,
      isLocal: initiator?.isLocal,
      ...(initiator?.language ? { language: initiator.language } : {}),
      state: "starting",
      message: { en: "Starting sign-in…", zh: "正在发起登录…" },
    };
    this.#sessions.set(id, session);

    let output = "";
    const outDec = new StringDecoder("utf8");
    const errDec = new StringDecoder("utf8");
    let resolveReady: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    // Pi prints the authorization URL on a line of its own (`pi mcp login`); every one carries `redirect_uri` (pi-mcp's
    // `startAuthorization`), which is also what validateLoopbackRedirect checks a pasted callback against.
    const captureUrl = (requireDelimiter: boolean) => {
      if (session.authUrl || session.cancelled) return;
      const pattern = requireDelimiter ? /(https:\/\/[^\s"'<>]+)[\s"'<>]/g : /(https:\/\/[^\s"'<>]+)/g;
      for (const m of stripVTControlCharacters(output).matchAll(pattern)) {
        const candidate = m[1]?.replace(/[).,;\]]+$/, "");
        if (!candidate || !URL.canParse(candidate) || !new URL(candidate).searchParams.has("redirect_uri")) continue;
        session.authUrl = candidate;
        session.state = "waiting";
        session.message = { en: "Waiting for browser sign-in", zh: "等待浏览器完成登录" };
        resolveReady?.();
        return;
      }
    };
    const makeInspector = (dec: StringDecoder) => (chunk: Buffer) => {
      const piece = dec.write(chunk);
      output = (output + piece).slice(-8000);
      captureUrl(true);
    };
    child.stdout?.on("data", makeInspector(outDec));
    child.stderr?.on("data", makeInspector(errDec));
    child.on("close", (code) => {
      clearTimeout(hardTimer);
      output = (output + outDec.end() + errDec.end()).slice(-8000);
      captureUrl(false);
      if (session.cancelled) {
        // cancel() already said so.
      } else if (code === 0) {
        // Pi signs in only when connecting is refused: a server that lets it connect without one exits 0 with no
        // sign-in link shown and nothing stored for it.
        const url = readRawMcpFile(session).mcpServers?.[session.server]?.url;
        const anonymous = !session.authUrl && !hasTokenFor(readOAuthPresence(session), session.server, typeof url === "string" ? url : undefined);
        session.state = anonymous ? "error" : "done";
        session.message = anonymous ? { en: "This integration doesn’t require signing in", zh: "这个集成无需登录即可使用" } : { en: "Signed in", zh: "已登录" };
        try {
          this.onSignedIn?.(session.piDir, session.server);
        } catch (error) {
          console.error(`after signing in to ${session.server}:`, error);
        }
      } else {
        session.state = "error";
        session.message = output.trim().split("\n").slice(-3).join(" ").slice(0, 300) || {
          en: `Sign-in failed (exit code ${code})`,
          zh: `登录失败（退出码 ${code}）`,
        };
      }
      resolveReady?.();
      resolveClosed();
      setTimeout(() => this.#sessions.delete(id), 120_000).unref();
    });
    child.on("error", (err) => {
      clearTimeout(hardTimer);
      session.state = "error";
      session.message = err.message;
      resolveReady?.();
      resolveClosed();
      setTimeout(() => this.#sessions.delete(id), 30_000).unref();
    });

    await Promise.race([ready, new Promise((r) => setTimeout(r, 8_000).unref())]);
    // If pi printed a URL without a trailing newline and paused for callback, capture it once the initial wait ends.
    captureUrl(false);
    return {
      loginId: id,
      state: session.state,
      authUrl: session.authUrl,
      message: resolveLoginMessage(session.message, initiator?.language),
      ...(session.initiatorDeviceId ? { initiatorDeviceId: session.initiatorDeviceId } : {}),
      ...(session.isLocal !== undefined ? { isLocal: session.isLocal } : {}),
    };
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
    if (session.state === "done" || session.state === "error") {
      return { state: session.state, message: resolveLoginMessage(session.message, lang) };
    }
    const target = validateLoopbackRedirect(redirectUrl, session.authUrl);
    const waiting = session.message;
    session.message = { en: "Finishing sign-in…", zh: "正在完成登录验证…" };
    try {
      // The request the browser would have made: Pi's loopback listener checks the state and takes the code.
      await forwardLoopbackCallback(target.port, target.path);
    } catch (error) {
      session.message = waiting;
      throw error;
    }
    await Promise.race([session.closed, new Promise((r) => setTimeout(r, 4_000).unref())]);
    return { state: session.state, message: resolveLoginMessage(session.message, lang) };
  }

  status(
    piDir: string,
    loginId: string,
    language?: ClientLanguage,
  ): {
    readonly state: ActiveLogin["state"];
    readonly authUrl?: string;
    readonly message: string;
    readonly initiatorDeviceId?: string;
    readonly isLocal?: boolean;
  } {
    const session = this.#sessions.get(loginId);
    if (!session || session.piDir !== piDir) return { state: "error", message: pick({ en: "The sign-in has ended", zh: "本次登录已结束" }, language) };
    return {
      state: session.state,
      authUrl: session.authUrl,
      message: resolveLoginMessage(session.message, language ?? session.language),
      ...(session.initiatorDeviceId ? { initiatorDeviceId: session.initiatorDeviceId } : {}),
      ...(session.isLocal !== undefined ? { isLocal: session.isLocal } : {}),
    };
  }

  /** The person closed the sign-in before it finished: stop waiting for the browser. */
  cancel(piDir: string, loginId: string): boolean {
    const session = this.#sessions.get(loginId);
    if (!session || session.piDir !== piDir || session.state === "done" || session.state === "error") return false;
    clearTimeout(session.hardTimer);
    session.cancelled = true;
    session.state = "error";
    session.message = { en: "Sign-in cancelled", zh: "已取消登录" };
    this.#terminate(session.child);
    return true;
  }

  async logout(home: GookoHome, server: string, env: NodeJS.ProcessEnv): Promise<void> {
    if (!VALID_SERVER_NAME.test(server)) throw clientError(`Invalid integration name: ${server}`, `无效的集成名称：${server}`);
    await promisify(execFile)(process.execPath, [this.#cli, "mcp", "logout", server], {
      env: { ...env, PI_CODING_AGENT_DIR: home.piDir },
      timeout: 15_000,
    });
  }

  stop(): void {
    this.#stopped = true;
    for (const session of this.#sessions.values()) {
      clearTimeout(session.hardTimer);
      this.#terminate(session.child);
    }
    this.#sessions.clear();
  }
}
