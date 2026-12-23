// The connection to the Gooko server, in Electron's main process.
// TLS with the server's self-signed certificate, pinned by SHA-256 fingerprint from the pairing link: the host name is
// not checked, so the same pairing works over the LAN IP, the .local name or a private-network address. Nothing is
// sent before the fingerprint matches; pairing with a short code (`pairWithCode`) has none yet and learns it.
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { TLSSocket } from "node:tls";
import WebSocket from "ws";
import { pairAsDevice } from "../../../src/pairing-code.ts";
import {
  type ClientMessage,
  type ClientPresenceState,
  type DevicePlatform,
  type HostInfo,
  PROTOCOL_VERSION,
  type ServerMessage,
  type SubscribeSpec,
} from "../../../src/protocol.ts";
import { addressUrl, codeDigits, SHORT_CODE_DIGITS } from "../../../src/shared/pairing-text.ts";
import type { SafePairLink } from "../src/clientTypes.ts";
import { textLanguage } from "./main-text.ts";

export { PROTOCOL_VERSION };

/** What a pairing link carries, once checked: the addresses to try, the certificate to expect and the one-time code. */
export interface PairingLink {
  readonly [field: string]: unknown;
  readonly v: 1;
  readonly urls: string[];
  readonly fp: string;
  readonly code: string;
}

/** What the app keeps of a pairing (encrypted, in userData): the reachable address first. */
export interface Pairing {
  readonly urls: readonly string[];
  readonly fp: string;
  readonly token: string;
  readonly deviceId: string;
}

/** Why an address could not be opened; `attempts` lists every address tried. */
interface OpenError extends Error {
  code?: unknown;
  attempts?: OpenAttempt[];
}
interface OpenAttempt {
  readonly url: string;
  readonly reason: string;
}
interface Opened {
  readonly socket: WebSocket;
  readonly url: string;
  readonly rttMs: number;
}
/** `code` and `message` of whatever was thrown, when it has them. */
const failureOf = (error: unknown): { readonly code?: unknown; readonly message?: unknown } =>
  error !== null && (typeof error === "object" || typeof error === "function") ? error : {};

/** Pairing links look like gooko://pair#<base64url JSON {v, urls, fp, code}>. */
export function parsePairingLink(link: unknown): PairingLink {
  const encoded = String(link).trim().split("#")[1];
  if (!encoded) throw new Error("not a Gooko pairing link");
  const data: Record<string, unknown> | null = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  if (!data || typeof data !== "object") throw new Error("unsupported pairing link");
  const { urls: listed, fp, code } = data;
  if (data.v !== 1 || !Array.isArray(listed) || typeof fp !== "string" || !fp.trim() || typeof code !== "string" || !code.trim()) {
    throw new Error("unsupported pairing link");
  }
  const urls = listed.filter(isServerUrl);
  if (urls.length === 0) throw new Error("the pairing link has no wss:// address");
  return { ...data, v: 1, fp, code, urls };
}

/** Strict non-throwing parser for untrusted external/clipboard links (`gooko://pair#<base64url>`). */
export function parseSafePairingLink(raw: unknown): SafePairLink | undefined {
  const trimmed = String(raw ?? "").trim();
  if (trimmed.length > 8192 || !/^gooko:\/\/pair#[A-Za-z0-9_-]+$/.test(trimmed)) return undefined;
  try {
    const parsed = parsePairingLink(trimmed);
    return { link: trimmed, urls: parsed.urls, fp: parsed.fp };
  } catch {
    return undefined;
  }
}

const CLIENT_PLATFORM: DevicePlatform =
  process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform === "linux" ? "linux" : "unknown";

export function isServerUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "wss:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Opens a WebSocket to `url` and resolves once TLS is up and the certificate is the pinned one. */
const openPinned = (url: string, fingerprint: string, timeoutMs = 8000, signal?: AbortSignal): Promise<WebSocket> =>
  openChecked(url, (presented) => presented === fingerprint, timeoutMs, signal);

/** Opens a WebSocket to `url` and resolves once TLS is up and `accept` takes the certificate shown (its fingerprint). */
function openChecked(url: string, accept: (presented: string | undefined) => boolean, timeoutMs = 8000, signal?: AbortSignal): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    // Chain checks are replaced by the pin: the handshake proves the server holds the key of the certificate it shows.
    const socket = new WebSocket(url, { rejectUnauthorized: false, handshakeTimeout: timeoutMs, maxPayload: 16 * 2 ** 20 });
    // Keep a permanent fallback error listener so ws teardown after terminate() or across await boundaries never throws uncaught.
    socket.on("error", () => undefined);
    let verified = false;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      socket.off("upgrade", onUpgrade);
      socket.off("open", onOpen);
      socket.off("error", onError);
      socket.off("close", onClose);
      fn();
    };
    const onAbort = () => {
      socket.terminate();
      finish(() => reject(new Error("aborted")));
    };
    const onUpgrade = (response: IncomingMessage) => {
      // A wss:// upgrade rides a TLS socket; anything else has no certificate to show and fails the pin below.
      const tlsSocket = response.socket as Partial<TLSSocket>;
      const presented = typeof tlsSocket.getPeerCertificate === "function" ? tlsSocket.getPeerCertificate()?.fingerprint256 : undefined;
      if (!accept(presented)) {
        socket.terminate();
        finish(() => reject(Object.assign(new Error(`certificate fingerprint mismatch at ${url}`), { code: "FINGERPRINT" })));
        return;
      }
      verified = true;
    };
    const onOpen = () => {
      if (verified) finish(() => resolve(socket));
      else {
        socket.terminate();
        finish(() => reject(new Error(`closed before TLS check at ${url}`)));
      }
    };
    const onError = (error: Error) => finish(() => reject(error));
    const onClose = () => {
      if (!verified) finish(() => reject(new Error(`closed before TLS check at ${url}`)));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("upgrade", onUpgrade);
    socket.once("open", onOpen);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

const HAPPY_EYEBALLS_STAGGER_MS = 400;
/** How many addresses a pairing keeps: the list is saved, and a host that changes address must not grow it forever. */
const MAX_CANDIDATE_URLS = 16;
const QUIET_TIMEOUT_MS = 40_000;
const PROBE_TIMEOUT_MS = 3_000;

/** Keeps `unique[0]` pinned as primary (last working URL) and orders remaining candidates by lowest RTT. */
export function orderCandidateUrls(urls: Iterable<unknown>, rttByUrl?: ReadonlyMap<string, number>): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of urls) {
    if (!isServerUrl(raw) || seen.has(raw)) continue;
    seen.add(raw);
    unique.push(raw);
  }
  const [primary, ...rest] = unique;
  if (primary === undefined || unique.length <= 2 || !rttByUrl || rttByUrl.size === 0) return unique;
  const sortedRest = rest
    .map((url, idx) => ({ url, idx, rtt: rttByUrl.get(url) }))
    .sort((a, b) => {
      if (a.rtt !== undefined && b.rtt !== undefined) return a.rtt - b.rtt || a.idx - b.idx;
      if (a.rtt !== undefined) return -1;
      if (b.rtt !== undefined) return 1;
      return a.idx - b.idx;
    })
    .map((x) => x.url);
  return [primary, ...sortedRest];
}

/**
 * RFC 8305 Happy Eyeballs staggered racer: starts the primary address immediately and launches the remaining
 * candidates as soon as EITHER primary fails OR `staggerMs` (400ms) elapses. Closes all runner-up sockets.
 */
export function openAny(
  urls: Iterable<unknown>,
  fingerprint: string,
  isAborted?: () => boolean,
  signal?: AbortSignal,
  rttByUrl?: Map<string, number>,
  staggerMs: number = HAPPY_EYEBALLS_STAGGER_MS,
): Promise<Opened> {
  const candidates = orderCandidateUrls(urls, rttByUrl);
  const [primary, ...others] = candidates;
  if (primary === undefined) return Promise.reject(new Error("no address"));
  // Why each address failed, on the error (pairing lists them).
  const attempts: OpenAttempt[] = [];
  const tried = (url: string, error: OpenError) => attempts.push({ url, reason: String(error?.code || error?.message || error) });
  if (others.length === 0) {
    const url = primary;
    const started = Date.now();
    return openPinned(url, fingerprint, 8000, signal).then(
      (socket) => ({ socket, url, rttMs: Math.max(1, Date.now() - started) }),
      (error: OpenError) => {
        tried(url, error);
        throw Object.assign(error, { attempts });
      },
    );
  }

  return new Promise<Opened>((resolve, reject) => {
    if (isAborted?.() || signal?.aborted) return void reject(new Error("aborted"));
    const raceAbort = new AbortController();
    const onOuterAbort = () => {
      raceAbort.abort();
      finish(() => reject(new Error("aborted")));
    };
    signal?.addEventListener("abort", onOuterAbort, { once: true });

    let settled = false;
    let launchedRest = false;
    let remaining = candidates.length;
    let lastError: OpenError | undefined;
    let mismatch: OpenError | undefined;
    let staggerTimer: NodeJS.Timeout | undefined;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(staggerTimer);
      signal?.removeEventListener("abort", onOuterAbort);
      fn();
    };

    const launch = (url: string, isPrimary: boolean) => {
      const started = Date.now();
      openPinned(url, fingerprint, 8000, raceAbort.signal).then(
        (socket) => {
          if (settled) {
            socket.terminate();
            return;
          }
          if (isAborted?.() || signal?.aborted) {
            socket.terminate();
            raceAbort.abort();
            finish(() => reject(new Error("aborted")));
            return;
          }
          raceAbort.abort();
          finish(() => resolve({ socket, url, rttMs: Math.max(1, Date.now() - started) }));
        },
        (error: OpenError) => {
          if (settled) return;
          if (rttByUrl && error?.code !== "FINGERPRINT" && error?.message !== "aborted") rttByUrl.delete(url);
          tried(url, error);
          if (error?.code === "FINGERPRINT") mismatch = error;
          else lastError = error;
          if (isPrimary && !launchedRest) launchRest();
          remaining -= 1;
          if (remaining <= 0) {
            finish(() => reject(Object.assign(mismatch ?? lastError ?? new Error("no address"), { attempts })));
          }
        },
      );
    };

    const launchRest = () => {
      if (launchedRest || settled) return;
      launchedRest = true;
      clearTimeout(staggerTimer);
      for (const url of others) launch(url, false);
    };

    staggerTimer = setTimeout(launchRest, staggerMs);
    staggerTimer.unref?.();
    launch(primary, true);
  });
}

function request<R extends ServerMessage>(
  socket: WebSocket,
  message: ClientMessage,
  accept: (reply: ServerMessage) => reply is R,
  timeoutMs = 15_000,
): Promise<R> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off("message", onMessage);
      socket.off("close", onClose);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new Error("request timeout")));
    }, timeoutMs);
    const onMessage = (data: WebSocket.RawData) => {
      let reply: ServerMessage;
      try {
        reply = JSON.parse(String(data));
      } catch {
        return;
      }
      if (accept(reply)) finish(() => resolve(reply));
    };
    const onClose = (code: number, reason: Buffer) => finish(() => reject(new Error(`closed ${code} ${reason}`)));
    socket.on("message", onMessage);
    socket.once("close", onClose);
    try {
      socket.send(JSON.stringify(message));
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

type PairReply = Extract<ServerMessage, { t: "paired" | "pair_failed" }>;
const isPairReply = (m: ServerMessage): m is PairReply => m.t === "paired" || m.t === "pair_failed";

/** Only the message crosses to the window: the addresses tried ride on it (src/pairing.ts `pairingAttempts`). */
function unopened(error: OpenError, attempts: readonly OpenAttempt[]): never {
  // A refused address can come as an AggregateError with no message: its code says it.
  const why = error.message || error.code || "unreachable";
  throw new Error(`${why} attempts=${JSON.stringify(attempts)}`, { cause: error });
}

/** Redeems a link's one-time code, or a short code. Returns what the app keeps: { urls, fp, token, deviceId } with the reachable URL first. */
export async function pair(target: unknown, deviceName: string): Promise<Pairing> {
  if (target !== null && typeof target === "object") return pairWithCode(target as Record<string, unknown>, deviceName);
  const data = parsePairingLink(target);
  const { socket, url } = await openAny(data.urls, data.fp).catch((error: OpenError) => unopened(error, error.attempts ?? []));
  socket.on("error", () => undefined);
  try {
    const reply = await request(socket, { t: "pair", code: data.code, name: deviceName }, isPairReply);
    if (reply.t !== "paired") throw new Error(`pairing failed: ${reply.reason}`);
    const urls = [url, ...data.urls.filter((u) => u !== url)];
    return { urls, fp: data.fp, token: reply.token, deviceId: reply.deviceId };
  } finally {
    socket.close();
  }
}

/**
 * Pairs with a short code (src/pairing-code.ts). No certificate is known yet, so the one shown goes into the exchange:
 * it is kept, and this device named, only after the server's proof that it knows the code and shows that certificate.
 */
async function pairWithCode(target: Readonly<Record<string, unknown>>, deviceName: string): Promise<Pairing> {
  const digits = codeDigits(String(target.digits));
  const url = addressUrl(String(target.address));
  if (digits?.length !== SHORT_CODE_DIGITS) throw new Error("pairing failed: unknown");
  if (!url) throw new Error("no such address");
  let fp = "";
  const socket = await openChecked(url, (presented) => {
    fp = presented ?? "";
    return fp !== "";
  }).catch((error: OpenError) => unopened(error, [{ url, reason: String(error.code || error.message) }]));
  socket.on("error", () => undefined);
  try {
    const exchange = pairAsDevice(digits, fp);
    const share = await request(socket, exchange.first, (m) => m.t === "pair_share" || isPairReply(m));
    // Said by nobody known yet, and shown to the person: a word, not a text of its own.
    if (share.t === "pair_failed") throw new Error(`pairing failed: ${/^\w{1,20}$/.test(share.reason) ? share.reason : "unknown"}`);
    // Nothing else counts before the proof, a `paired` least of all: it would pin whoever answered.
    const proof = share.t === "pair_share" ? exchange.prove(share) : undefined;
    if (!proof) throw new Error("pairing failed: unknown");
    const reply = await request(socket, { t: "pair_proof", proof, name: deviceName }, isPairReply);
    if (reply.t !== "paired") throw new Error(`pairing failed: ${reply.reason}`);
    return { urls: [url], fp, token: reply.token, deviceId: reply.deviceId };
  } catch (error) {
    if (/closed 4400/.test(String(error))) throw new Error("server_outdated");
    throw error;
  } finally {
    socket.close();
  }
}

/** Exchanges the server's 0600 local secret over loopback for a normal device token. */
export async function pairLocal(port: number | string, fp: string, secret: string, deviceName: string): Promise<Pairing> {
  const url = `wss://127.0.0.1:${port}`;
  const socket = await openPinned(url, fp);
  socket.on("error", () => undefined);
  try {
    const reply = await request(socket, { t: "pair_local", secret, name: deviceName }, isPairReply);
    if (reply.t !== "paired") throw new Error(`pairing failed: ${reply.reason}`);
    return { urls: [url], fp, token: reply.token, deviceId: reply.deviceId };
  } catch (error) {
    if (/closed 4400/.test(String(error))) throw new Error("server_outdated");
    throw error;
  } finally {
    socket.close();
  }
}

/**
 * A kept connection: authenticates with the device token, reconnects with backoff across the addresses.
 * Events: "message" (server message), "status" ("connecting" | "connected" | "offline" | "revoked" | "unauthorized" |
 * "fingerprint"). Revoked, unauthorized and fingerprint mismatches stop reconnecting (the device must pair again).
 */
export type TransportStatus = "connecting" | "connected" | "offline" | "revoked" | "unauthorized" | "fingerprint";

/** The presence a `hello` reports (presence.ts `snapshot`). */
export interface ConnectionInitialState {
  readonly state: ClientPresenceState;
  readonly conversationId?: string | null;
  readonly canNotify?: boolean;
}

export interface ConnectionOptions {
  /** The conversation the next `hello` subscribes to, saving a round trip on reconnect. */
  readonly getInitialSubscribe?: () => SubscribeSpec | undefined;
  readonly getInitialState?: () => ConnectionInitialState | undefined;
  /**
   * The secret of the host's `local.json`, when this app runs on the host the pairing is with. It goes in each
   * `hello`, read afresh: the server makes a new one every time it starts. Without one the `hello` says so.
   */
  readonly getLocalSecret?: () => string | undefined;
}

/** Where the files routes of the connected server are, with what they need: the pinned certificate and the device token. */
export interface HttpTarget {
  readonly baseUrl: string;
  readonly fp: string;
  readonly token: string;
}

export class Connection extends EventEmitter<{ message: [message: ServerMessage]; status: [status: TransportStatus] }> {
  #pairing: Pick<Pairing, "fp" | "token"> & { readonly urls?: readonly string[] };
  #urls: string[];
  #rttByUrl = new Map<string, number>();
  #getInitialSubscribe: ConnectionOptions["getInitialSubscribe"];
  #socket: WebSocket | undefined;
  #authenticated = false;
  #retry = 0;
  #stopped = false;
  #timer: NodeJS.Timeout | undefined;
  #quiet: NodeJS.Timeout | undefined;
  #authTimer: NodeJS.Timeout | undefined;
  #connectAbort: AbortController | undefined;
  #lastHeardAt = 0;
  #getInitialState: ConnectionOptions["getInitialState"];
  #getLocalSecret: ConnectionOptions["getLocalSecret"];
  url: string | undefined;

  constructor(pairing: Pick<Pairing, "fp" | "token"> & { readonly urls?: readonly string[] }, options: ConnectionOptions = {}) {
    super();
    this.#pairing = pairing;
    this.#urls = Array.isArray(pairing.urls) ? [...pairing.urls] : [];
    this.#getInitialSubscribe = typeof options.getInitialSubscribe === "function" ? options.getInitialSubscribe : undefined;
    this.#getInitialState = typeof options.getInitialState === "function" ? options.getInitialState : undefined;
    this.#getLocalSecret = typeof options.getLocalSecret === "function" ? options.getLocalSecret : undefined;
    queueMicrotask(() => {
      if (!this.#stopped) void this.#connect();
    });
  }

  /** Returns the active pinned-TLS HTTPS endpoint & credentials for binary media/upload routes, or undefined. */
  getHttpTarget(): HttpTarget | undefined {
    if (this.#stopped) return undefined;
    const active = this.url || this.#urls[0];
    if (!active || !this.#pairing?.fp || !this.#pairing?.token) return undefined;
    try {
      const parsed = new URL(active);
      parsed.protocol = "https:";
      return { baseUrl: parsed.origin, fp: this.#pairing.fp, token: this.#pairing.token };
    } catch {
      return undefined;
    }
  }

  /** Every address this connection tries, the working one first. */
  get candidateUrls(): readonly string[] {
    return [...this.#urls];
  }

  /**
   * Merges fresh LAN/public candidate URLs announced in `welcome.host` so future failovers can race them. The LAN
   * addresses are reached at the port the host says it listens on; a host from before that field gives none, and
   * the port of the working address stands in. Over `MAX_CANDIDATE_URLS`, the working address and the announced ones
   * stay, then names (a `.local` name or a domain does not go stale as a leased IP does), then the other addresses.
   */
  mergeHostUrls(host: Partial<HostInfo> | undefined): void {
    if (!host || typeof host !== "object") return;
    let port = "4801";
    if (typeof host.port === "number" && Number.isInteger(host.port) && host.port > 0 && host.port <= 65535) {
      port = String(host.port);
    } else {
      try {
        const ref = new URL(this.url || this.#urls[0] || "wss://127.0.0.1:4801");
        if (ref.port) port = ref.port;
      } catch {}
    }
    const extras: string[] = [];
    for (const raw of Array.isArray(host.publicUrls) ? host.publicUrls : []) {
      if (isServerUrl(raw)) extras.push(raw);
    }
    for (const ip of Array.isArray(host.lanAddresses) ? host.lanAddresses : []) {
      if (typeof ip !== "string" || !ip.trim()) continue;
      const hostPart = ip.includes(":") ? `[${ip}]` : ip;
      const candidate = `wss://${hostPart}:${port}`;
      if (isServerUrl(candidate)) extras.push(candidate);
    }
    if (extras.length === 0) return;
    const merged = orderCandidateUrls([...this.#urls, ...extras]);
    if (merged.length === 0) return;
    if (merged.length <= MAX_CANDIDATE_URLS) {
      this.#urls = merged;
      return;
    }
    const announced = new Set(extras);
    const stays = (url: string, index: number) => index === 0 || announced.has(url);
    const kept = merged.filter(stays).slice(0, MAX_CANDIDATE_URLS);
    const others = merged.filter((url, index) => !stays(url, index));
    const named = (url: string) => !/^wss:\/\/(\[|\d+\.\d+\.\d+\.\d+(:|$))/.test(url);
    this.#urls = [...kept, ...[...others.filter(named), ...others.filter((url) => !named(url))].slice(0, MAX_CANDIDATE_URLS - kept.length)];
  }

  /** Probes a quiet socket when regaining focus/activity; silent half-open sockets drop within 3s. */
  probeIfQuiet(minSilentMs = 15_000): void {
    if (this.#stopped) return;
    if (this.#timer) {
      this.reconnectNow();
      return;
    }
    const socket = this.#socket;
    if (socket?.readyState === WebSocket.OPEN && Date.now() - this.#lastHeardAt >= minSilentMs) {
      clearTimeout(this.#quiet);
      this.#quiet = setTimeout(() => socket.terminate(), PROBE_TIMEOUT_MS);
      try {
        socket.ping();
      } catch {
        socket.terminate();
      }
    }
  }

  /** False when not connected and authenticated: the message was not sent. */
  send(message: ClientMessage): boolean {
    if (this.#stopped || !this.#authenticated || this.#socket?.readyState !== WebSocket.OPEN) return false;
    try {
      this.#socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  /** Probes a possibly half-open socket or cancels backoff/hung handshakes immediately (e.g., on macOS wake from sleep). */
  reconnectNow(): void {
    if (this.#stopped) return;
    if (this.#connectAbort) {
      const prev = this.#connectAbort;
      this.#connectAbort = undefined;
      prev.abort();
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#retry = 0;
      void this.#connect();
      return;
    }
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
      this.#retry = 0;
      void this.#connect();
      return;
    }
    const socket = this.#socket;
    if (socket?.readyState === WebSocket.OPEN) {
      clearTimeout(this.#quiet);
      this.#quiet = setTimeout(() => socket.terminate(), 5_000);
      try {
        socket.ping();
      } catch {
        socket.terminate();
      }
    }
  }

  close(): void {
    this.#stopped = true;
    this.#authenticated = false;
    this.#connectAbort?.abort();
    this.#connectAbort = undefined;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    clearTimeout(this.#quiet);
    this.#quiet = undefined;
    clearTimeout(this.#authTimer);
    this.#authTimer = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
  }

  async #connect(): Promise<void> {
    if (this.#stopped) return;
    this.#authenticated = false;
    this.emit("status", "connecting");
    const abort = new AbortController();
    this.#connectAbort = abort;
    let socket: WebSocket;
    try {
      const opened = await openAny(this.#urls, this.#pairing.fp, () => this.#stopped || abort.signal.aborted, abort.signal, this.#rttByUrl);
      if (this.#stopped || abort.signal.aborted) {
        opened.socket.terminate();
        return;
      }
      socket = opened.socket;
      this.url = opened.url;
      if (typeof opened.rttMs === "number") this.#rttByUrl.set(opened.url, opened.rttMs);
      // Promote the working URL so reconnects after sleep try it first.
      this.#urls = [opened.url, ...this.#urls.filter((u) => u !== opened.url)];
    } catch (error) {
      if (this.#stopped || abort.signal.aborted) return;
      if (failureOf(error).code === "FINGERPRINT") return this.#stop("fingerprint");
      return this.#later();
    } finally {
      if (this.#connectAbort === abort) this.#connectAbort = undefined;
    }
    if (socket.readyState !== WebSocket.OPEN) return this.#later();
    this.#socket = socket;
    // The server pings every 25 s: 40 s of silence means a half-open socket (sleep, a network switch).
    const heard = () => {
      if (this.#stopped || this.#socket !== socket) return;
      this.#lastHeardAt = Date.now();
      clearTimeout(this.#quiet);
      this.#quiet = setTimeout(() => socket.terminate(), QUIET_TIMEOUT_MS);
    };
    heard();
    clearTimeout(this.#authTimer);
    this.#authTimer = setTimeout(() => {
      if (!this.#authenticated && this.#socket === socket) socket.terminate();
    }, 15_000);
    socket.on("ping", heard);
    socket.on("pong", heard);
    socket.on("message", (data) => {
      if (this.#stopped || this.#socket !== socket) return;
      heard();
      let message: ServerMessage;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message.t === "welcome") {
        this.#retry = 0;
        this.#authenticated = true;
        clearTimeout(this.#authTimer);
        this.#authTimer = undefined;
        // Deliver welcome payload before status="connected" so listeners see fresh conversations/host/self.
        this.emit("message", message);
        this.emit("status", "connected");
        return;
      }
      this.emit("message", message);
    });
    socket.on("close", (code) => {
      if (this.#socket === socket) {
        clearTimeout(this.#quiet);
        this.#quiet = undefined;
        clearTimeout(this.#authTimer);
        this.#authTimer = undefined;
        this.#socket = undefined;
        this.#authenticated = false;
      }
      if (this.#stopped) return;
      if (code === 4403) return this.#stop("revoked");
      if (code === 4401) return this.#stop("unauthorized");
      this.#later();
    });
    try {
      const initialSub = this.#getInitialSubscribe?.();
      const initialState = this.#getInitialState?.();
      const localSecret = this.#getLocalSecret?.();
      const hello: ClientMessage = {
        t: "hello",
        token: this.#pairing.token,
        platform: CLIENT_PLATFORM,
        // The server's errors and notices come in the window's language.
        language: textLanguage(),
        protocol: PROTOCOL_VERSION,
        // Always sent, empty without a credential: a hello without it is an app from before the field.
        localSecret: localSecret ?? "",
        // Quiet hours and the person's day follow this zone, read afresh: the Mac may have travelled since the last hello.
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(initialSub?.conversation ? { subscribe: initialSub } : {}),
        ...(initialState
          ? {
              state: initialState.state,
              ...(initialState.conversationId ? { conversationId: initialState.conversationId } : {}),
              canNotify: initialState.canNotify,
            }
          : {}),
      };
      socket.send(JSON.stringify(hello));
    } catch {
      socket.terminate();
    }
  }

  #later(): void {
    if (this.#stopped) return;
    this.emit("status", "offline");
    clearTimeout(this.#timer);
    const baseDelay = Math.min(30_000, 500 * 2 ** this.#retry++);
    const jittered = Math.round(baseDelay * (0.85 + Math.random() * 0.3));
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.#connect();
    }, jittered);
  }

  #stop(status: TransportStatus): void {
    this.#stopped = true;
    this.#authenticated = false;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    clearTimeout(this.#quiet);
    this.#quiet = undefined;
    this.emit("status", status);
  }
}
