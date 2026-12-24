// Gooko's own directories and its own Pi, apart from a person's own ~/.pi/agent; the proxy its children use.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { loadSettings } from "./settings.ts";

/**
 * What never goes through the proxy: loopback and `.local` for everything; the private ranges only for the tools that
 * read a range here (curl, git, gh), which Pi's and Node's own HTTP clients do not.
 */
const NO_PROXY = "localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,.local";

export interface GookoHome {
  readonly root: string;
  /** Gooko's Pi agent directory: settings, logins (auth.json), MCP config. */
  readonly piDir: string;
  /** One sub-directory of Pi session files per conversation. */
  readonly sessionsDir: string;
  /** `GOOKO_HTTP_PROXY`: when set it wins over the proxy in settings.json, and Settings cannot change it. */
  readonly httpProxy?: string;
}

export function gookoHome(env: NodeJS.ProcessEnv = process.env): GookoHome {
  const root = resolve(env.GOOKO_HOME ?? join(homedir(), ".gooko"));
  // The service gets server/gooko.env from launchd; a command typed in a terminal (`gooko update`) reads it here.
  const proxy = env.GOOKO_HTTP_PROXY?.trim() || envFileValue(join(root, "server", "gooko.env"), "GOOKO_HTTP_PROXY");
  return {
    root,
    piDir: join(root, "pi"),
    sessionsDir: join(root, "sessions"),
    ...(proxy ? { httpProxy: proxy } : {}),
  };
}

/** One `KEY=value` (or `export KEY="value"`) from a shell env file, as `set -a; . file` would set it. */
export function envFileValue(path: string, key: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
  let value: string | undefined;
  for (const line of text.split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match?.[1] !== key) continue;
    const raw = match[2]!.trim();
    const quoted = /^(["'])(.*?)\1/.exec(raw);
    // Quoted, the value ends at the closing quote; unquoted, at a space (a trailing `# comment` either way is dropped).
    // gooko-server-launcher.c reads the file the same way.
    value = quoted ? quoted[2] : raw.split(/\s/)[0];
  }
  // Anything the shell would expand, split or unquote is left to it: only a plain value is taken.
  return value && !/[\s$`"'\\]/.test(value) ? value : undefined;
}

/**
 * Creates the directories. The proxy is not a Pi setting: Pi children get it from the environment, so a sandboxed child
 * can be pointed at the sandbox's own proxy (which forwards to this one) instead. A `httpProxy` in Gooko's Pi
 * settings.json is taken out: Pi would use it whenever the environment names none, also when the owner chose direct.
 */
export function prepareHome(home: GookoHome): void {
  // Every conversation's TMPDIR and folders are under it: a `:` would split any PATH-like list they go into.
  if (home.root.includes(":")) throw new Error(`GOOKO_HOME must not contain ":" (it splits PATH-like lists): ${home.root}`);
  for (const dir of [home.root, home.piDir, home.sessionsDir, join(home.root, "server"), join(home.root, "shared", "data")]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const settingsPath = join(home.piDir, "settings.json");
  if (!existsSync(settingsPath)) return;
  const { httpProxy, ...rest } = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
  if (httpProxy !== undefined) writeFileSync(settingsPath, `${JSON.stringify(rest, null, 2)}\n`);
}

/** A proxy address without its user and password, to show or send to a client. */
export function withoutPassword(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return "";
  }
}

/**
 * The HTTP proxy for conversations (and, by its scope, the server's own requests: `hostProxy`) and where it comes from: the
 * environment (`GOOKO_HTTP_PROXY`), the owner's setting, a setting of none (`direct`), or nothing asked yet (`unset`,
 * also direct).
 */
export function proxyFor(home: GookoHome): { readonly url?: string; readonly source: "env" | "settings" | "direct" | "unset" } {
  if (home.httpProxy) return { url: home.httpProxy, source: "env" };
  const setting = loadSettings(home).httpProxy;
  if (setting) return { url: setting, source: "settings" };
  return { source: setting === null ? "direct" : "unset" };
}

/**
 * The proxy for what the server sends out itself (its git and gh, the scripts it runs, APNs, the host's desktop app
 * updates): none, unless the owner lets those through the same one as well (`httpProxyScope`).
 */
export function hostProxy(home: GookoHome): string | undefined {
  return loadSettings(home).httpProxyScope === "all" ? proxyFor(home).url : undefined;
}

/** The variables that name a proxy, in both cases. */
export const PROXY_NAMES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"].flatMap((name) => [name, name.toLowerCase()]);

/** The server's own environment without the proxy it names. */
export const withoutProxy = (): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(process.env).filter(([name]) => !PROXY_NAMES.includes(name)));

const proxyEnv = (proxy: string | undefined): Record<string, string> =>
  proxy ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, NO_PROXY, no_proxy: NO_PROXY } : {};

/** Gooko's agent directory and home (where an MCP server's `secret-get` is, src/mcp/agent.ts), no update checks. */
const gookoEnv = (home: GookoHome): Record<string, string> => ({
  GOOKO_HOME: home.root,
  PI_CODING_AGENT_DIR: home.piDir,
  PI_SKIP_VERSION_CHECK: "1",
});

/**
 * The environment for a Pi process (a conversation's child, the model sign-in worker): whenever a proxy is set, it is
 * here, whatever its scope, so a model request never leaves any other way. The commands a conversation runs inherit it
 * from Pi, as any child does.
 */
export function piEnv(home: GookoHome): Record<string, string> {
  return { ...gookoEnv(home), ...proxyEnv(proxyFor(home).url) };
}

/**
 * The same for what the server runs beside a conversation (a routine's precheck, MCP sign-ins), on top of its own environment. A proxy only that one names is
 * nobody's choice in Gooko, and the conversation does not use it either. `own` (a project's) does not win over Gooko's.
 */
export function conversationEnv(home: GookoHome, own: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...(proxyFor(home).url ? process.env : withoutProxy()), ...own, ...piEnv(home) };
}

/**
 * The environment for what the server runs itself that is not Pi (git, gh, a project's scripts): the proxy by its
 * scope. Without one they are on the host's own network, with the proxy the host's environment names, unless the owner
 * chose to go directly.
 */
export function serverEnv(home: GookoHome): NodeJS.ProcessEnv {
  return { ...(proxyFor(home).source === "direct" ? withoutProxy() : process.env), ...gookoEnv(home), ...proxyEnv(hostProxy(home)) };
}

/**
 * Who the commands run as, as a login shell has it: launchd gives the server these, and tools ask (xcodebuild: "Couldn't
 * find current username" without USER).
 */
export function userEnv(): Record<string, string> {
  const me = userInfo();
  return {
    HOME: process.env.HOME || me.homedir,
    USER: process.env.USER || me.username,
    LOGNAME: process.env.LOGNAME || me.username,
    SHELL: process.env.SHELL || me.shell || "/bin/zsh",
  };
}

/**
 * The home of the installed Gooko, not one made for a test, a demo or a second server: in the account's own folder,
 * which a run given a `HOME` of its own (a package's smoke test) does not have.
 */
export const isDefaultHome = (home: GookoHome): boolean => home.root === join(userInfo().homedir, ".gooko");

/** Which Gooko started a process: two on one computer (a demo, a test run) must not take each other's for their own. */
export const instanceId = (home: GookoHome): string => createHash("sha256").update(home.root).digest("hex").slice(0, 16);

/** What every process a conversation starts carries in its environment: the reaper finds it by these (src/reaper.ts). */
export const conversationMark = (home: GookoHome, conversationId: string): Record<string, string> => ({
  GOOKO_CONVERSATION: conversationId,
  GOOKO_INSTANCE: instanceId(home),
});

/** The session directory of one conversation. */
export function conversationSessionDir(home: GookoHome, conversationId: string): string {
  const dir = join(home.sessionsDir, conversationId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
