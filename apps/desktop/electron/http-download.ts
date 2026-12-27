// The body of an update download as chunks, for the full archive (updater.ts) and the delta's byte ranges
// (delta-update.ts). Only `https://`, through the update `net` (Electron's `net.fetch`: the proxy and certificates
// `createUpdateNet` gives it).
import type { App, Session } from "electron";

/** What update traffic needs of a `net`: Electron's, the update session's (`createUpdateNet`) or a test's. */
export interface UpdateNet {
  fetch(url: string, init?: RequestInit): Promise<Response>;
}

export interface OpenDownloadOptions {
  url: string;
  net: UpdateNet;
  signal: AbortSignal;
  headers?: Record<string, string>;
  status: number;
  statusError: (status: number | string) => Error;
}

export interface OpenedDownload {
  length: number | undefined;
  chunks: AsyncIterable<Buffer>;
}

/** Opens `url` and checks the answer's status before any of the body is read. */
export async function openDownload({ url, net, signal, headers, status, statusError }: OpenDownloadOptions): Promise<OpenedDownload> {
  if (!url.startsWith("https://")) throw new Error("update downloads are https:// only");
  const response = await net.fetch(url, { signal, headers });
  if (response.status !== status || !response.body) throw statusError(response.status);
  const body = response.body;
  return {
    length: Number(response.headers.get("content-length")) || undefined,
    chunks: (async function* (): AsyncGenerator<Buffer> {
      const reader = body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) return;
          yield Buffer.from(value);
        }
      } finally {
        // Stopped early (too large, aborted): let the connection go.
        await reader.cancel().catch(() => undefined);
      }
    })(),
  };
}

export interface UpdateNetDeps {
  app: Pick<App, "whenReady">;
  session: { fromPartition(partition: string): Pick<Session, "fetch" | "setProxy"> };
}

/**
 * The `net` for update traffic (the public release feed, https downloads): a session of its own, so its proxy is not
 * the window's. On the host Mac it takes the proxy Gooko is set to use (the host says so in its `server.update.getProxy` answer,
 * to a client on the same Mac only: `takeHostProxy`); elsewhere, and until told, the system's.
 */
export function createUpdateNet({ app, session }: UpdateNetDeps) {
  let proxy = "";
  const updateSession = () => session.fromPartition("gooko-updates");
  return {
    net: {
      fetch: async (url: string, init?: RequestInit): Promise<Response> => {
        await app.whenReady();
        return updateSession().fetch(url, init);
      },
    } satisfies UpdateNet,
    /** Puts in place the proxy the host's `server.update.getProxy` answer names (`http(s)://host:port`; anything else or none: the system's). */
    takeHostProxy: async (answer: unknown): Promise<void> => {
      const host: { proxy?: unknown } = answer && typeof answer === "object" ? answer : {};
      await applyProxy(host.proxy).catch(() => undefined);
    },
  };

  async function applyProxy(address: unknown): Promise<void> {
    let next = "";
    try {
      const url = new URL(typeof address === "string" ? address : "");
      if (url.protocol === "http:" || url.protocol === "https:") next = `${url.protocol}//${url.host}`;
    } catch {}
    if (next === proxy) return;
    await app.whenReady();
    await updateSession().setProxy(next ? { mode: "fixed_servers", proxyRules: next, proxyBypassRules: "<local>" } : { mode: "system" });
    // Only once it is in place: a failed change is tried again with the next answer.
    proxy = next;
  }
}
