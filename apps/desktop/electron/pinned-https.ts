// HTTPS requests to the paired server, pinned to its certificate: the leaf's SHA-256 fingerprint is checked on the
// socket before a request is sent or a response is read.
import type { ClientRequest, IncomingMessage } from "node:http";
import https from "node:https";
import { textLanguage } from "./main-text.ts";

/** Where the paired server answers HTTPS, the certificate it must present, and this device's token. */
export interface HttpTarget {
  readonly baseUrl: string;
  readonly fp: string;
  readonly token: string;
}

/** The part of a TLS socket the pin check reads. */
interface PinnableSocket {
  readonly authorized?: boolean;
  readonly connecting?: boolean;
  getPeerCertificate?(): { fingerprint256?: string } | undefined;
  once(event: "secureConnect", listener: () => void): unknown;
}

// Dedicated per-fingerprint keep-alive agents with `maxCachedSessions: 0` so TLS 1.3 session tickets
// can never omit the leaf peer certificate from `socket.getPeerCertificate()`, while reusing verified sockets.
// Uploads have connections of their own: a few large ones would hold every one that pictures and files load over.
const pinnedAgents = new Map<string, https.Agent>();
export function agentForFingerprint(fp: string, use: "read" | "upload" = "read"): https.Agent {
  const key = `${use}:${fp}`;
  let agent = pinnedAgents.get(key);
  if (!agent) {
    agent = new https.Agent({ keepAlive: true, maxSockets: use === "upload" ? 4 : 8, maxCachedSessions: 0 });
    pinnedAgents.set(key, agent);
  }
  return agent;
}

/** Destroys all pooled keep-alive HTTPS sockets (called on unpair, revocation, and app quit). */
export function destroyPinnedAgents(): void {
  for (const agent of pinnedAgents.values()) {
    try {
      agent.destroy();
    } catch {}
  }
  pinnedAgents.clear();
}

/** Strips URL brackets from IPv6 literals (`"[::1]"` -> `"::1"`) for Node `https.request`. */
export function unbracketHost(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, "");
}

function peerFingerprint(socket: PinnableSocket | undefined): string | undefined {
  return typeof socket?.getPeerCertificate === "function" ? socket.getPeerCertificate()?.fingerprint256 : undefined;
}

export function attachPinCheck(socket: PinnableSocket, expectedFp: string, onVerified: () => void, onMismatch: () => void): void {
  let done = false;
  const verify = () => {
    if (done) return;
    done = true;
    const presented = peerFingerprint(socket);
    if (!presented || presented !== expectedFp) {
      onMismatch();
      return;
    }
    onVerified();
  };
  if (socket?.authorized || !socket?.connecting || peerFingerprint(socket)) verify();
  else socket.once("secureConnect", verify);
}

/**
 * Opens an HTTPS request pinned to `target.fp` (SHA-256 leaf fingerprint).
 * Ends GET/HEAD only AFTER leaf pin verification succeeds and clears socket idle timeout once headers arrive.
 */
export function openPinnedHttps(
  target: HttpTarget,
  {
    method = "GET",
    reqPath,
    headers = {},
    timeoutMs = 30_000,
    signal = undefined,
  }: { method?: string; reqPath: string; headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal | null },
): Promise<{ response: IncomingMessage; req: ClientRequest }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return void reject(new Error("aborted"));
    let parsed: URL;
    try {
      parsed = new URL(reqPath, target.baseUrl);
    } catch (error) {
      return void reject(error);
    }
    let settled = false;
    let verified = false;
    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: unbracketHost(parsed.hostname),
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        agent: agentForFingerprint(target.fp),
        rejectUnauthorized: false,
        headers: {
          authorization: `Bearer ${target.token}`,
          "accept-language": textLanguage(),
          ...headers,
        },
      },
      (res) => {
        if (!verified) {
          res.destroy();
          req.destroy();
          finish(() => reject(new Error("certificate fingerprint not verified")));
          return;
        }
        req.setTimeout(0);
        finish(() => resolve({ response: res, req }));
      },
    );
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      req.destroy();
      finish(() => reject(new Error("aborted")));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("request timeout"));
    });
    req.on("socket", (socket) => {
      attachPinCheck(
        socket,
        target.fp,
        () => {
          verified = true;
          if (method === "GET" || method === "HEAD") req.end();
          else req.flushHeaders();
        },
        () => req.destroy(Object.assign(new Error("certificate fingerprint mismatch"), { code: "FINGERPRINT" })),
      );
    });
    req.on("error", (error) => finish(() => reject(error)));
  });
}
