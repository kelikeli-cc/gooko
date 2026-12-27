// The owner's model sign-ins: each runs Pi's login in a worker process (worker.ts) and the app answers its
// questions by polling (`models.auth.*`): open a page, enter a device code, paste a key or the browser's final address.
// A browser on another computer cannot reach the host's callback port; every browser login also asks for the pasted
// address, so that is how a remote sign-in finishes. Keys reach the worker only, never a log or the database.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ClientLanguage, clientError, type LocalText, pick } from "../client-errors.ts";
import { type GookoHome, piEnv, proxyFor } from "../home.ts";
import { jsonLines } from "../jsonl.ts";
import { offerModels } from "./offer.ts";
import { repairPiLink } from "./pi-link.ts";
import type { LoginPrompt, ModelLoginView, ModelProvider, WorkerOutput } from "./types.ts";

const WORKER = fileURLToPath(new URL("./worker.ts", import.meta.url));
/** A login nobody finishes is dropped after this long (a device code lasts about as long). */
const LOGIN_LIMIT_MS = 15 * 60_000;
const MAX_ANSWER = 16_384;
const PROVIDERS_FRESH_MS = 30_000;
/** `{}` */
const EMPTY_FILE = 2;
const METHODS = new Set(["oauth", "api_key"]);
const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const knownProvider = (provider: string) => {
  if (!PROVIDER_ID.test(provider)) throw clientError(`Unknown model provider: ${provider}`, `没有这个模型服务商：${provider}`);
};

/**
 * The environment of Pi's login and of the worker: the one a conversation's Pi gets (src/conversations.ts), so what
 * is listed as signed in is what conversations can use, and Gooko's proxy setting (or none) holds for its requests.
 */
export const workerEnv = (home: GookoHome): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: process.env.HOME ?? "",
  LANG: "en_US.UTF-8",
  ...(process.env.TERM ? { TERM: process.env.TERM } : {}),
  ...piEnv(home),
  NODE_USE_ENV_PROXY: "1",
});

/** Runs one worker command to its single answer. */
export function runWorker(home: GookoHome, args: readonly string[], timeoutMs = 30_000): Promise<WorkerOutput> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [WORKER, ...args], { env: workerEnv(home), timeout: timeoutMs, maxBuffer: 4 * 2 ** 20 }, (error, stdout) => {
      const last = stdout.trim().split("\n").at(-1);
      try {
        if (last) return resolve(JSON.parse(last) as WorkerOutput);
      } catch {}
      reject(error ?? clientError("The sign-in service didn’t respond", "登录服务没有响应", "unavailable"));
    });
  });
}

const failed = (output: WorkerOutput): never => {
  if (output.t === "error") throw new Error(output.message);
  throw clientError(`Unexpected response from sign-in service: ${output.t}`, `登录服务返回了意外结果：${output.t}`);
};

interface Login {
  readonly id: string;
  readonly provider: string;
  readonly method: "oauth" | "api_key";
  readonly child: ChildProcess;
  readonly timer: NodeJS.Timeout;
  state: ModelLoginView["state"];
  prompt?: LoginPrompt & { readonly id: number };
  authUrl?: string;
  instructions?: string;
  deviceCode?: ModelLoginView["deviceCode"];
  messages: string[];
  notice?: string;
  /** Pi's own words, or Gooko's in both languages. */
  error?: string | LocalText;
  warning?: string;
  cancelled: boolean;
  /** Signed in; the worker is still fetching the provider's model list. */
  refreshing: boolean;
  turnedOn: number;
  /** Woken on every change, for a request that waits for the next step. */
  waiters: (() => void)[];
}

/** What changed: a login or logout of one provider, or the Pi link (turned on or off, or put back because its file went). */
export type SignInChange = { provider: string; link?: undefined } | { provider?: undefined; link: "changed" | "repaired" };

const terminal = (state: ModelLoginView["state"]) => state === "done" || state === "error" || state === "cancelled";

export class ModelAuthManager {
  readonly #home: GookoHome;
  /** Sign-ins changed: the model list and the conversations' processes are stale. */
  readonly #changed: (change: SignInChange) => void;
  #login?: Login;
  #providersCache?: { readonly sig: string; readonly at: number; readonly list: readonly ModelProvider[] };
  #providersInFlight?: { readonly sig: string; readonly promise: Promise<readonly ModelProvider[]> };

  constructor(home: GookoHome, changed: (change: SignInChange) => void) {
    this.#home = home;
    this.#changed = (change) => {
      this.#providersCache = undefined;
      changed(change);
    };
  }

  #providersSignature(): string {
    const statTag = (file: string) => {
      try {
        const st = statSync(file);
        // Reading the sign-ins writes an empty file where there was none: still none.
        return st.size <= EMPTY_FILE ? "-" : `${st.mtimeMs}:${st.size}`;
      } catch {
        return "-";
      }
    };
    return `${statTag(join(this.#home.piDir, "auth.json"))}\0${statTag(join(this.#home.piDir, "models.json"))}\0${proxyFor(this.#home).url ?? ""}`;
  }

  /**
   * What can be signed in to. A list read before is answered at once while the files it came from are the same, and read
   * again behind the answer once it is old: the worker takes half a second or more, and someone looks at an empty page.
   */
  async providers(): Promise<readonly ModelProvider[]> {
    const sig = this.#providersSignature();
    const known = this.#providersCache?.sig === sig ? this.#providersCache : undefined;
    if (!known) return this.#readProviders(sig);
    if (Date.now() - known.at >= PROVIDERS_FRESH_MS) void this.#readProviders(sig).catch(() => undefined);
    return known.list;
  }

  #readProviders(sig: string): Promise<readonly ModelProvider[]> {
    if (this.#providersInFlight?.sig === sig) return this.#providersInFlight.promise;
    const promise = runWorker(this.#home, ["list"])
      .then((output) => {
        const list = output.t === "providers" ? output.providers : failed(output);
        if (this.#providersSignature() === sig) this.#providersCache = { sig, at: Date.now(), list };
        return list;
      })
      .finally(() => {
        if (this.#providersInFlight?.promise === promise) this.#providersInFlight = undefined;
      });
    this.#providersInFlight = { sig, promise };
    return promise;
  }

  /** The login in progress or just finished, if any. */
  current(language?: ClientLanguage): ModelLoginView | undefined {
    return this.#login && this.#view(this.#login, language);
  }

  /** Starts a login (ending any other) and returns once it has something to show. */
  async start(provider: string, method: string, language?: ClientLanguage): Promise<ModelLoginView> {
    knownProvider(provider);
    if (!METHODS.has(method)) throw clientError(`Unknown sign-in method: ${method}`, `没有这种登录方式：${method}`);
    await this.repairLink();
    this.#end();
    const child = spawn(process.execPath, [WORKER, "login", provider, method], { env: workerEnv(this.#home), stdio: ["pipe", "pipe", "ignore"] });
    child.stdin?.on("error", () => {});
    const login: Login = {
      id: randomBytes(8).toString("hex"),
      provider,
      method: method as Login["method"],
      child,
      timer: setTimeout(() => this.#fail(login, { en: "The sign-in took too long; start again", zh: "登录超时，请重新开始" }), LOGIN_LIMIT_MS),
      state: "starting",
      messages: [],
      cancelled: false,
      refreshing: false,
      turnedOn: 0,
      waiters: [],
    };
    login.timer.unref();
    this.#login = login;
    child.stdout?.on(
      "data",
      jsonLines((line) => this.#read(login, line)),
    );
    child.on("close", (code) => {
      clearTimeout(login.timer);
      login.refreshing = false;
      this.#wake(login);
      if (!terminal(login.state))
        this.#fail(
          login,
          login.cancelled ? undefined : { en: `Sign-in stopped unexpectedly (${code ?? "interrupted"})`, zh: `登录意外中断（${code ?? "已中断"}）` },
        );
    });
    child.on("error", (error) => this.#fail(login, error.message));
    await this.#next(login, 8_000);
    return this.#view(login, language);
  }

  status(loginId: string, language?: ClientLanguage): ModelLoginView {
    return this.#view(this.#find(loginId), language);
  }

  /** Answers the waiting question and returns once the login moves on (or a few seconds pass). */
  async answer(loginId: string, promptId: number, value: string, language?: ClientLanguage): Promise<ModelLoginView> {
    const login = this.#find(loginId);
    if (terminal(login.state)) return this.#view(login, language);
    if (login.prompt?.id !== promptId) throw clientError("This question has already been answered", "这个问题已经回答过了", "conflict");
    // A plain question may be left blank ("blank for github.com"); a key, a code or a choice may not.
    if ((!value.trim() && login.prompt.type !== "text") || value.length > MAX_ANSWER) throw clientError("Enter an answer", "请输入内容");
    login.prompt = undefined;
    const settled = this.#next(login, 5_000);
    login.child.stdin?.write(`${JSON.stringify({ t: "answer", id: promptId, value })}\n`);
    await settled;
    return this.#view(login, language);
  }

  /** Ends a login. One whose credential the worker was already saving comes back `done`: what it says last counts. */
  async cancel(loginId: string, language?: ClientLanguage): Promise<ModelLoginView> {
    const login = this.#find(loginId);
    if (terminal(login.state)) return this.#view(login, language);
    login.cancelled = true;
    login.child.stdin?.write(`${JSON.stringify({ t: "cancel" })}\n`);
    setTimeout(() => login.child.kill("SIGKILL"), 3_000).unref();
    login.state = "cancelled";
    login.prompt = undefined;
    this.#wake(login);
    const { child } = login;
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        child.once("close", () => resolve());
        login.waiters.push(resolve);
      });
    }
    return this.#view(login, language);
  }

  /** Resolves once the models of an account just signed in to are fetched, or could not be. */
  async modelsFetched(): Promise<void> {
    for (let login = this.#login; login?.refreshing; login = this.#login) {
      const { waiters } = login;
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
  }

  async logout(provider: string): Promise<void> {
    knownProvider(provider);
    const output = await runWorker(this.#home, ["logout", provider]);
    if (output.t !== "done") failed(output);
    this.#changed({ provider });
  }

  /** Subscription logins that no longer work (a refresh token revoked or expired), and those not reached this time. */
  async check(): Promise<{ failing: string[]; skipped: string[] }> {
    const output = await runWorker(this.#home, ["check"], 120_000);
    if (output.t !== "checked") return failed(output);
    return { failing: output.results.filter((r) => !r.ok).map((r) => r.provider), skipped: output.results.filter((r) => r.skipped).map((r) => r.provider) };
  }

  /** The Pi link was turned on or off. */
  linkChanged(): void {
    this.#changed({ link: "changed" });
  }

  /** Puts Gooko's own sign-ins back when the host's Pi file it was linked to is gone; true when it did. A failure is
   * logged: whatever asked carries on with the sign-ins as they are. */
  async repairLink(): Promise<boolean> {
    try {
      if (!(await repairPiLink(this.#home))) return false;
    } catch (error) {
      console.error(`${new Date().toISOString()} Pi sign-in link repair:`, error instanceof Error ? error.message : error);
      return false;
    }
    this.#changed({ link: "repaired" });
    return true;
  }

  stop(): void {
    this.#end();
  }

  #end(): void {
    const login = this.#login;
    if (!login) return;
    clearTimeout(login.timer);
    if (!terminal(login.state)) {
      login.cancelled = true;
      login.state = "cancelled";
      login.child.kill("SIGTERM");
    }
    this.#wake(login);
  }

  #find(loginId: string): Login {
    const login = this.#login;
    if (!login || login.id !== loginId) throw clientError("This sign-in has ended; start again", "这次登录已结束，请重新开始", "conflict");
    return login;
  }

  #read(login: Login, line: string): void {
    let message: WorkerOutput;
    try {
      message = JSON.parse(line) as WorkerOutput;
    } catch {
      return;
    }
    // A credential saved after a cancel or a newer login still counts; after `stored` only the end of the model list
    // fetch is still to come.
    if (terminal(login.state) && message.t !== "stored" && !(login.refreshing && message.t === "done")) return;
    if (message.t === "prompt") {
      login.prompt = { ...message.prompt, id: message.id };
      login.state = "waiting";
    } else if (message.t === "prompt_closed") {
      if (login.prompt?.id === message.id) login.prompt = undefined;
    } else if (message.t === "event") {
      const event = message.event;
      login.state = "waiting";
      if (event.type === "auth_url") {
        login.authUrl = event.url;
        login.instructions = event.instructions;
      } else if (event.type === "device_code") {
        login.deviceCode = {
          userCode: event.userCode,
          verificationUri: event.verificationUri,
          ...(event.expiresInSeconds ? { expiresAt: Date.now() + event.expiresInSeconds * 1000 } : {}),
        };
      } else {
        login.messages = [...login.messages, event.message].slice(-5);
        if (event.type === "info") {
          login.notice = event.message;
        }
      }
    } else if (message.t === "stored") {
      clearTimeout(login.timer);
      login.state = "done";
      login.error = undefined;
      login.prompt = undefined;
      login.refreshing = true;
      this.#changed({ provider: login.provider });
    } else if (message.t === "done") {
      login.refreshing = false;
      login.warning = message.warning;
      login.turnedOn = this.#offer(login.provider, message.models ?? []);
      // The fetched model list is new to the conversations' processes too.
      if (!message.warning) this.#changed({ provider: login.provider });
    } else if (message.t === "error") {
      this.#fail(login, login.cancelled ? undefined : message.message);
      return;
    }
    this.#wake(login);
  }

  /** Before the app hears that the login is through, so the lists it then asks for have them. */
  #offer(provider: string, models: readonly string[]): number {
    try {
      return offerModels(this.#home, provider, models);
    } catch (error) {
      console.error(`${new Date().toISOString()} models of ${provider}:`, error instanceof Error ? error.message : error);
      return 0;
    }
  }

  #fail(login: Login, error: string | LocalText | undefined): void {
    if (terminal(login.state)) return;
    clearTimeout(login.timer);
    login.state = error === undefined ? "cancelled" : "error";
    login.error = error;
    login.prompt = undefined;
    if (login.child.exitCode === null) login.child.kill("SIGTERM");
    this.#wake(login);
  }

  #wake(login: Login): void {
    for (const wake of login.waiters.splice(0)) wake();
  }

  /** Waits for the login's next change, at most `ms`. */
  #next(login: Login, ms: number): Promise<void> {
    if (terminal(login.state)) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      login.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  #view(login: Login, language: ClientLanguage | undefined): ModelLoginView {
    return {
      loginId: login.id,
      provider: login.provider,
      method: login.method,
      state: login.state,
      ...(login.prompt ? { prompt: login.prompt } : {}),
      ...(login.authUrl ? { authUrl: login.authUrl } : {}),
      ...(login.instructions ? { instructions: login.instructions } : {}),
      ...(login.deviceCode ? { deviceCode: login.deviceCode } : {}),
      ...(login.notice ? { notice: login.notice } : {}),
      messages: login.messages,
      ...(login.error ? { error: typeof login.error === "string" ? login.error : pick(login.error, language) } : {}),
      ...(login.warning ? { warning: login.warning } : {}),
      ...(login.refreshing ? { refreshing: true } : {}),
      ...(login.turnedOn ? { turnedOn: login.turnedOn } : {}),
    };
  }
}
