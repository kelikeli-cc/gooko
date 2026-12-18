// Pairing, certificate pinning, address switching and revocation against a real server on the host Mac, from another
// machine, with the desktop app's own transport (apps/desktop/electron/transport.ts).
//   GOOKO_SPIKE_SSH=<ssh host> GOOKO_SPIKE_EXTRA_URL=wss://<another name of the host>:4801 node spikes/remote.ts
// The server must be running on the host (from ~/Code/gooko there); the extra URL is a second address of the same
// server (its .local name, a private-network address) that the pairing link should also carry.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { WebSocket } from "ws";
import { check, summary } from "./lib.ts";

const require = createRequire(import.meta.url);
const { parsePairingLink, pair, Connection } = require("../apps/desktop/electron/transport.ts") as {
  parsePairingLink(link: string): { urls: string[]; fp: string; code: string };
  pair(link: string, name: string): Promise<{ urls: string[]; fp: string; token: string; deviceId: string }>;
  Connection: new (pairing: {
    urls: string[];
    fp: string;
    token: string;
  }) => import("node:events").EventEmitter & { url?: string; send(m: unknown): void; close(): void };
};

const sshHost = process.env.GOOKO_SPIKE_SSH;
const extraUrl = process.env.GOOKO_SPIKE_EXTRA_URL;
if (!sshHost || !extraUrl) {
  console.error("Set GOOKO_SPIKE_SSH (the host's ssh alias) and GOOKO_SPIKE_EXTRA_URL (wss://<another name of the host>:4801).");
  process.exit(2);
}
const remoteCli = (args: string, env = "") =>
  execFileSync("ssh", [sshHost, `zsh -lc 'cd ~/Code/gooko && ${env} mise exec -- node src/cli.ts ${args} 2>/dev/null'`], { encoding: "utf8" }).trim();
const newLink = () => remoteCli("pair", `GOOKO_PUBLIC_URLS=${extraUrl}`);

/** Waits for a status (or a welcome) from a Connection. */
const statusOf = (connection: import("node:events").EventEmitter, wanted: string[], timeoutMs = 15_000) =>
  new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve("timeout"), timeoutMs);
    connection.on("status", (status: string) => {
      if (wanted.includes(status)) {
        clearTimeout(timer);
        resolve(status);
      }
    });
  });

// 1. Pairing over the first reachable address; the code works once.
const link = newLink();
const data = parsePairingLink(link);
console.log(`addresses: ${data.urls.join(" ")}\ncertificate: ${data.fp}\n`);
const paired = await pair(link, "remote spike");
check("paired with a one-time code over a pinned TLS connection", Boolean(paired.token && paired.deviceId), `device ${paired.deviceId}`);
const reuse = await pair(link, "remote spike again").then(
  () => "paired",
  (error: Error) => error.message,
);
check("the same code cannot be used twice", /used/.test(reuse), reuse);

// 2. The same pairing over every address (LAN IP, .local, .lan): the pin does not depend on the host name.
for (const url of data.urls) {
  const connection = new Connection({ ...paired, urls: [url] });
  const status = await statusOf(connection, ["connected", "fingerprint", "unauthorized"]);
  check(`connected via ${url}`, status === "connected", status);
  connection.close();
}

// 3. A different certificate fingerprint: the client stops before sending its token.
const wrongPin = new Connection({ ...paired, fp: paired.fp.replace(/^../, paired.fp.startsWith("00") ? "11" : "00") });
check("wrong certificate fingerprint refused", (await statusOf(wrongPin, ["connected", "fingerprint"])) === "fingerprint");
wrongPin.close();

// 4. Plain ws:// is not served.
const plain = await new Promise<string>((resolve) => {
  const socket = new WebSocket(data.urls[0]!.replace("wss://", "ws://"), { handshakeTimeout: 5000 });
  socket.once("open", () => resolve("open"));
  socket.once("error", (error) => resolve(error.message));
});
check("plain ws:// refused", plain !== "open", plain);

// 5. Guessing is rate-limited per address (10 attempts in 10 minutes), without locking codes for everyone else.
const lockedLink = newLink();
const locked = parsePairingLink(lockedLink);
for (let i = 0; i < 10; i++) {
  const fake = Buffer.from(JSON.stringify({ ...locked, code: `WRONG${i}XX` })).toString("base64url");
  await pair(`gooko://pair#${fake}`, "guess").catch(() => undefined);
}
const afterGuesses = await pair(lockedLink, "remote spike locked").then(
  () => "paired",
  (error: Error) => error.message,
);
check("repeated wrong codes from one address are rate-limited", /rate_limited/.test(afterGuesses), afterGuesses);

// 6. Revocation drops a live connection; the token no longer works.
const live = new Connection(paired);
check("connected before revocation", (await statusOf(live, ["connected"])) === "connected", live.url);
const dropped = statusOf(live, ["revoked"], 20_000);
console.log(`  ${remoteCli(`revoke ${paired.deviceId}`)}`);
const t0 = Date.now();
check("revocation closes the live connection", (await dropped) === "revoked", `${((Date.now() - t0) / 1000).toFixed(1)}s`);
const again = new Connection(paired);
check("a revoked token is refused", (await statusOf(again, ["connected", "unauthorized"])) === "unauthorized");
again.close();

summary();
process.exit();
