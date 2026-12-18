// Whether this host seems to reach the internet through a proxy, so first-run setup asks about one (status.ts): proxy
// variables in the server's environment, or a proxy in macOS's network settings (`scutil --proxy`). It only decides
// whether to ask: nothing found here is used as Gooko's proxy unless the owner chooses it in that step.
import { execFile } from "node:child_process";

export type ProxyHint = "env" | "system";

const ENV_NAMES = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"];
// The proxies `scutil --proxy` lists as on: web (HTTP, HTTPS), SOCKS, or a proxy auto-configuration file.
const SYSTEM_ON = /^\s*(HTTPEnable|HTTPSEnable|SOCKSEnable|ProxyAutoConfigEnable)\s*:\s*1\s*$/m;
const TTL_MS = 60_000;

/** A proxy variable set for the server (either case), as `curl` and Node's fetch read them. */
export function envProxy(env: NodeJS.ProcessEnv): boolean {
  return ENV_NAMES.some((name) => Boolean(env[name]?.trim() || env[name.toLowerCase()]?.trim()));
}

/** Whether `scutil --proxy` output turns a proxy on. */
export function systemProxyOn(scutil: string): boolean {
  return SYSTEM_ON.test(scutil);
}

function scutilProxy(): Promise<string> {
  return new Promise((resolve) => {
    execFile("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8", timeout: 2_000 }, (error, stdout) => resolve(error ? "" : stdout));
  });
}

let cached: { readonly at: number; readonly hint: Promise<ProxyHint | undefined> } | undefined;
let forced: ProxyHint | "none" | undefined;

/** Why this host may need a proxy, looked up at most once a minute (the setup status is asked for often). */
export function proxyHint(): Promise<ProxyHint | undefined> {
  if (forced) return Promise.resolve(forced === "none" ? undefined : forced);
  if (envProxy(process.env)) return Promise.resolve("env");
  if (process.platform !== "darwin") return Promise.resolve(undefined);
  if (!cached || Date.now() - cached.at > TTL_MS) {
    cached = { at: Date.now(), hint: scutilProxy().then((out) => (systemProxyOn(out) ? "system" : undefined)) };
  }
  return cached.hint;
}

/** For tests: what to answer instead of looking (`none`: no reason; `undefined`: look again). */
export function setProxyHintForTests(value: ProxyHint | "none" | undefined): void {
  forced = value;
}
