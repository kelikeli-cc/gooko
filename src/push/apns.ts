// Direct Apple Push Notification service (APNs) HTTP/2 provider using Node's built-in `node:http2` and `node:crypto`
// (zero extra dependencies). Supports ES256 JWT caching (50-min TTL, IEEE P1363 signature), lazy persistent HTTP/2
// sessions per (environment, proxy), and HTTP CONNECT tunneling over `GOOKO_HTTP_PROXY` / `settings.httpProxy`.
import { createHash, createPrivateKey, type KeyObject, sign } from "node:crypto";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import tls from "node:tls";
import { clientError } from "../client-errors.ts";
import type { ApnsEnvironment } from "./store.ts";

export interface PushDispatchMessage {
  readonly environment: ApnsEnvironment;
  readonly deviceToken: string;
  readonly topic: string;
  readonly collapseId: string;
  readonly payloadJson: string;
  readonly expirationEpochSec: number;
  readonly pushType?: "alert" | "background";
  readonly priority?: "10" | "5";
}

export type PushSendResult =
  | { readonly ok: true; readonly apnsId?: string }
  | { readonly ok: false; readonly permanent: "unregistered" | "bad_token" | "config" | "drop"; readonly status: number; readonly reason: string }
  | { readonly ok: false; readonly permanent: false; readonly status: number; readonly reason: string; readonly retryAfterMs?: number };

export interface PushTransport {
  send(message: PushDispatchMessage): Promise<PushSendResult>;
  invalidate?(): void;
  close(): void;
}

export interface DirectApnsCredentials {
  readonly keyId: string;
  readonly teamId: string;
  readonly privateKeyPem: string;
}

const APNS_HOSTS: Record<ApnsEnvironment, string> = {
  production: "api.push.apple.com",
  sandbox: "api.sandbox.push.apple.com",
};

/** 50 minutes: well above Apple's 20-min minimum refresh interval and safely below the 60-min hard expiry. */
const JWT_TTL_MS = 50 * 60_000;
const SESSION_IDLE_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 10_000;
const TCP_KEEPALIVE_MS = 30_000;

const PERMANENT_BAD_TOKEN_REASONS = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "MissingDeviceToken"]);
const PERMANENT_CONFIG_REASONS = new Set(["InvalidProviderToken", "InvalidProviderCertificate", "MissingProviderToken", "TopicDisallowed", "BadTopic"]);

/** Validates that `pem` parses as an EC prime256v1 private key suitable for APNs ES256 JWTs. */
export function parseApnsPrivateKey(pem: string): KeyObject {
  const trimmed = pem.trim();
  let key: KeyObject;
  try {
    key = createPrivateKey(trimmed);
  } catch {
    throw clientError("Invalid APNs .p8 private key PEM", "APNs .p8 私钥格式无效", "invalid_params");
  }
  const details = key.asymmetricKeyDetails;
  if (key.type !== "private" || key.asymmetricKeyType !== "ec" || details?.namedCurve !== "prime256v1") {
    throw clientError("APNs key must be an EC P-256 (prime256v1) private key (.p8)", "APNs 密钥必须是 EC P-256（.p8）私钥");
  }
  return key;
}

/** Signs an APNs provider JWT with ES256 in IEEE P1363 raw `r || s` format (required by Apple). */
export function signApnsJwt(key: KeyObject | string, keyId: string, teamId: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const keyObj = typeof key === "string" ? parseApnsPrivateKey(key) : key;
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({ iss: teamId, iat: nowSec })).toString("base64url");
  const signingInput = `${header}.${claims}`;
  const sig = sign("sha256", Buffer.from(signingInput, "utf8"), { key: keyObj, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${signingInput}.${sig}`;
}

/** Classifies an APNs HTTP status + JSON body into permanent vs retryable delivery semantics. */
export function classifyApnsResponse(status: number, bodyText: string, headers?: Record<string, string | string[] | undefined>): PushSendResult {
  if (status === 200) {
    const apnsId = typeof headers?.["apns-id"] === "string" ? headers["apns-id"] : undefined;
    return { ok: true, ...(apnsId ? { apnsId } : {}) };
  }
  let reason = `HTTP ${status}`;
  try {
    const parsed = JSON.parse(bodyText) as { reason?: unknown };
    if (typeof parsed.reason === "string" && parsed.reason) reason = parsed.reason;
  } catch {}
  if (status === 410 || reason === "Unregistered") {
    return { ok: false, permanent: "unregistered", status, reason };
  }
  if (status === 400 && PERMANENT_BAD_TOKEN_REASONS.has(reason)) {
    return { ok: false, permanent: "bad_token", status, reason };
  }
  if ((status === 400 || status === 403) && PERMANENT_CONFIG_REASONS.has(reason)) {
    return { ok: false, permanent: "config", status, reason };
  }
  if (status === 400 || status === 413) {
    // Deterministic per-message client error (e.g. PayloadTooLarge, BadExpirationDate, BadCollapseId): drop this message without penalizing the device.
    return { ok: false, permanent: "drop", status, reason };
  }
  const retryHeader = headers?.["retry-after"];
  let retryAfterMs: number | undefined;
  if (typeof retryHeader === "string" && /^\d+$/.test(retryHeader.trim())) {
    retryAfterMs = Math.min(60_000, Number(retryHeader.trim()) * 1000);
  }
  return { ok: false, permanent: false, status, reason, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
}

/** Opens an HTTP CONNECT tunnel through `proxyUrl` and upgrades it to TLS with ALPN `h2`. */
function connectViaHttpProxy(proxyUrl: string, targetHost: string, targetPort: number): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(proxyUrl);
    } catch {
      reject(new Error("Invalid HTTP proxy URL for APNs"));
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      reject(new Error(`Unsupported proxy scheme for APNs: ${parsed.protocol}`));
      return;
    }
    const isHttpsProxy = parsed.protocol === "https:";
    const mod = isHttpsProxy ? https : http;
    const headers: Record<string, string> = { Host: `${targetHost}:${targetPort}` };
    if (parsed.username || parsed.password) {
      const auth = Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`).toString("base64");
      headers["Proxy-Authorization"] = `Basic ${auth}`;
    }
    const req = mod.request({
      host: parsed.hostname.replace(/^\[|\]$/g, ""),
      port: parsed.port ? Number(parsed.port) : isHttpsProxy ? 443 : 80,
      method: "CONNECT",
      path: `${targetHost}:${targetPort}`,
      headers,
      timeout: CONNECT_TIMEOUT_MS,
    });
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      req.destroy();
      reject(err);
    };
    req.on("timeout", () => fail(new Error("proxy CONNECT timed out")));
    req.on("error", (err) => fail(err));
    req.on("connect", (res, socket, head) => {
      socket.setTimeout(0);
      socket.setKeepAlive(true, TCP_KEEPALIVE_MS);
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`proxy CONNECT failed with HTTP ${res.statusCode ?? 0}`));
        return;
      }
      if (head.length > 0) socket.unshift(head);
      const tlsSocket = tls.connect({
        socket,
        servername: targetHost,
        ALPNProtocols: ["h2"],
        minVersion: "TLSv1.2",
      });
      tlsSocket.setTimeout(CONNECT_TIMEOUT_MS, () => {
        tlsSocket.destroy();
        fail(new Error("APNs TLS handshake over proxy timed out"));
      });
      tlsSocket.once("error", (err) => fail(err));
      tlsSocket.once("close", () => fail(new Error("APNs TLS connection closed before handshake")));
      tlsSocket.once("secureConnect", () => {
        tlsSocket.setTimeout(0);
        if (tlsSocket.alpnProtocol !== "h2") {
          tlsSocket.destroy();
          fail(new Error(`APNs negotiated ${String(tlsSocket.alpnProtocol || "none")} instead of h2`));
          return;
        }
        if (settled) {
          tlsSocket.destroy();
          return;
        }
        settled = true;
        resolve(tlsSocket);
      });
    });
    req.end();
  });
}

interface PooledSession {
  readonly key: string;
  readonly session: http2.ClientHttp2Session;
  timer?: ReturnType<typeof setTimeout>;
}

export class DirectApnsTransport implements PushTransport {
  readonly #getCredentials: () => DirectApnsCredentials | undefined;
  readonly #getProxyUrl: () => string | undefined;
  readonly #now: () => number;
  #jwtCache?: { readonly fingerprint: string; readonly token: string; readonly issuedAt: number };
  readonly #sessions = new Map<string, PooledSession>();
  readonly #connecting = new Map<string, Promise<PooledSession>>();

  constructor(options: {
    readonly getCredentials: () => DirectApnsCredentials | undefined;
    readonly getProxyUrl: () => string | undefined;
    readonly now?: () => number;
  }) {
    this.#getCredentials = options.getCredentials;
    this.#getProxyUrl = options.getProxyUrl;
    this.#now = options.now ?? Date.now;
  }

  invalidate(): void {
    this.#jwtCache = undefined;
    this.close();
  }

  close(): void {
    for (const entry of this.#sessions.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      if (!entry.session.closed && !entry.session.destroyed) entry.session.close();
    }
    this.#sessions.clear();
  }

  #jwt(creds: DirectApnsCredentials, forceRefresh = false): string {
    const fingerprint = createHash("sha256").update(`${creds.keyId}:${creds.teamId}:${creds.privateKeyPem}`).digest("hex").slice(0, 16);
    const now = this.#now();
    if (!forceRefresh && this.#jwtCache && this.#jwtCache.fingerprint === fingerprint && now - this.#jwtCache.issuedAt < JWT_TTL_MS) {
      return this.#jwtCache.token;
    }
    const token = signApnsJwt(creds.privateKeyPem, creds.keyId, creds.teamId, Math.floor(now / 1000));
    this.#jwtCache = { fingerprint, token, issuedAt: now };
    return token;
  }

  async #sessionFor(environment: ApnsEnvironment): Promise<PooledSession> {
    const proxyUrl = this.#getProxyUrl();
    const key = `${environment}:${proxyUrl ?? ""}`;
    const existing = this.#sessions.get(key);
    if (existing && !existing.session.closed && !existing.session.destroyed) {
      this.#touch(existing);
      return existing;
    }
    if (existing) this.#drop(existing);

    const inflight = this.#connecting.get(key);
    if (inflight !== undefined) return await inflight;

    const promise = (async (): Promise<PooledSession> => {
      const host = APNS_HOSTS[environment];
      const origin = `https://${host}:443`;
      let session: http2.ClientHttp2Session;
      if (proxyUrl) {
        const tlsSocket = await connectViaHttpProxy(proxyUrl, host, 443);
        session = http2.connect(origin, { createConnection: () => tlsSocket });
      } else {
        session = http2.connect(origin, { ALPNProtocols: ["h2"], minVersion: "TLSv1.2" });
        session.once("connect", (_s, socket) => {
          if ("setKeepAlive" in socket && typeof socket.setKeepAlive === "function") {
            socket.setKeepAlive(true, TCP_KEEPALIVE_MS);
          }
        });
      }
      const entry: PooledSession = { key, session };
      this.#sessions.set(key, entry);
      session.on("error", () => this.#drop(entry, true));
      session.on("goaway", () => this.#drop(entry));
      session.on("close", () => this.#drop(entry));
      this.#touch(entry);
      return entry;
    })();

    this.#connecting.set(key, promise);
    try {
      return await promise;
    } finally {
      if (this.#connecting.get(key) === promise) this.#connecting.delete(key);
    }
  }

  #touch(entry: PooledSession): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.#drop(entry), SESSION_IDLE_MS);
    entry.timer.unref?.();
  }

  #drop(entry: PooledSession, destroy = false): void {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
    if (this.#sessions.get(entry.key) === entry) {
      this.#sessions.delete(entry.key);
    }
    if (destroy) {
      if (!entry.session.destroyed) entry.session.destroy();
    } else if (!entry.session.closed && !entry.session.destroyed) {
      entry.session.close();
    }
  }

  async send(message: PushDispatchMessage): Promise<PushSendResult> {
    const creds = this.#getCredentials();
    if (!creds) {
      return { ok: false, permanent: "config", status: 0, reason: "APNs credentials are not configured" };
    }
    const first = await this.#sendOnce(creds, message, false);
    if (!first.ok && first.status === 403 && first.reason === "ExpiredProviderToken") {
      return await this.#sendOnce(creds, message, true);
    }
    return first;
  }

  async #sendOnce(creds: DirectApnsCredentials, message: PushDispatchMessage, forceRefreshJwt: boolean): Promise<PushSendResult> {
    let jwt: string;
    try {
      jwt = this.#jwt(creds, forceRefreshJwt);
    } catch (error) {
      return { ok: false, permanent: "config", status: 0, reason: error instanceof Error ? error.message : String(error) };
    }

    let entry: PooledSession;
    try {
      entry = await this.#sessionFor(message.environment);
    } catch (error) {
      return { ok: false, permanent: false, status: 0, reason: error instanceof Error ? error.message : String(error) };
    }

    const pushType = message.pushType ?? "alert";
    const priority = message.priority ?? (pushType === "background" ? "5" : "10");
    let req: http2.ClientHttp2Stream;
    try {
      req = entry.session.request({
        ":method": "POST",
        ":path": `/3/device/${message.deviceToken}`,
        authorization: `bearer ${jwt}`,
        "apns-push-type": pushType,
        "apns-priority": priority,
        "apns-expiration": String(message.expirationEpochSec),
        "apns-topic": message.topic,
        "apns-collapse-id": message.collapseId,
        "content-type": "application/json",
      });
    } catch (error) {
      this.#drop(entry, true);
      return { ok: false, permanent: false, status: 0, reason: error instanceof Error ? error.message : String(error) };
    }

    return await new Promise<PushSendResult>((resolve) => {
      let settled = false;
      const done = (result: PushSendResult) => {
        if (settled) return;
        settled = true;
        req.setTimeout(0);
        resolve(result);
      };
      req.setTimeout(REQUEST_TIMEOUT_MS, () => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        this.#drop(entry, true);
        done({ ok: false, permanent: false, status: 0, reason: "APNs request timed out" });
      });

      let status = 0;
      let resHeaders: Record<string, string | string[] | undefined> = {};
      const chunks: Buffer[] = [];
      req.on("response", (headers) => {
        status = Number(headers[":status"] ?? 0);
        resHeaders = headers as Record<string, string | string[] | undefined>;
      });
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        done(classifyApnsResponse(status, Buffer.concat(chunks).toString("utf8"), resHeaders));
      });
      req.on("error", (err) => {
        this.#drop(entry, true);
        done({ ok: false, permanent: false, status: 0, reason: err.message });
      });
      req.on("aborted", () => {
        this.#drop(entry, true);
        done({ ok: false, permanent: false, status: 0, reason: "APNs stream aborted" });
      });
      req.on("close", () => {
        if (!settled) {
          this.#drop(entry, true);
          done({ ok: false, permanent: false, status: 0, reason: `APNs stream closed (${req.rstCode})` });
        }
      });
      req.end(message.payloadJson, "utf8");
    });
  }
}
