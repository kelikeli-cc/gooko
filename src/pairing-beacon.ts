// How a new device finds the server a short code was read off (src/pairing-code.ts): while such a code can be used, the
// host's Bonjour name says so on its own network, and the pairing screens look for it. Nothing here is trusted: anyone
// on the network can say the same, and the exchange over the code is what tells the right server from another. A
// server on a Mac says it; elsewhere, and across networks, the person types the address.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const SERVICE = "_gooko._tcp";
const DNS_SD = "/usr/bin/dns-sd";
/** Codes run out, and `gooko pair` makes them in another process. */
const REFRESH_MS = 15_000;
const LOOK_MS = 5000;
const MOST_FOUND = 20;
/** A Bonjour name's limit. */
const NAME_BYTES = 63;

export interface FoundServer {
  readonly name: string;
  readonly url: string;
}

const fitName = (name: string) =>
  Buffer.from(name)
    .subarray(0, NAME_BYTES)
    .toString()
    .replace(/\uFFFD+$/, "");

/** Runs `dns-sd` until the input of the shell around it closes: also when this process dies. */
const dnsSd = (args: readonly string[], output: "ignore" | "pipe") =>
  spawn("/bin/sh", ["-c", '"$@" & said=$!; read -r _; kill "$said"', "sh", DNS_SD, ...args], { stdio: ["pipe", output, "ignore"] });

function stopper(child: ReturnType<typeof dnsSd>): () => void {
  child.on("error", () => undefined);
  child.stdin?.on("error", () => undefined);
  return () => child.stdin?.end();
}

/** Starts saying it; the function it returns stops it. */
function announce({ name, url }: FoundServer): () => void {
  const shown = fitName(name);
  return stopper(dnsSd(["-R", shown, SERVICE, "local", new URL(url).port, `name=${shown}`, `url=${url}`], "ignore"));
}

/** Says where the server is for as long as `open()` holds: looked at every REFRESH_MS, and at once with `refresh`. */
export function pairingBeacon(options: {
  /** The server as others on its network reach it; undefined when they cannot, or while no short code can be used. */
  readonly open: () => FoundServer | undefined;
  readonly announce?: (server: FoundServer) => () => void;
}): { refresh(): void; close(): void } {
  const start = options.announce ?? (process.platform === "darwin" ? announce : undefined);
  if (!start) return { refresh: () => undefined, close: () => undefined };
  let said: { url: string; stop: () => void } | undefined;
  const say = (server: FoundServer | undefined) => {
    if (server?.url === said?.url) return;
    said?.stop();
    said = server && { url: server.url, stop: start(server) };
  };
  const refresh = () => say(options.open());
  const timer = setInterval(refresh, REFRESH_MS).unref();
  return {
    refresh,
    close() {
      clearInterval(timer);
      say(undefined);
    },
  };
}

/** The servers in what `dns-sd -Z` prints: a line each, `<name>._gooko._tcp TXT "name=…" "url=wss://…"`. */
export function parseBeacons(output: string): FoundServer[] {
  const found = new Map<string, FoundServer>();
  for (const line of output.split("\n")) {
    if (!/\sTXT\s/.test(line)) continue;
    const said = new Map([...line.matchAll(/"(name|url)=((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1], (m[2] ?? "").replace(/\\(.)/g, "$1")]));
    const url = said.get("url") ?? "";
    // Only a Bonjour name: a beacon must not lead the app to an address of its choice elsewhere.
    if (!/^wss:\/\/[a-z0-9-]+\.local:\d{1,5}$/i.test(url) || !URL.canParse(url)) continue;
    const name = (said.get("name") ?? "").replace(/\p{C}/gu, "").trim();
    found.set(url, { name: name || new URL(url).hostname, url });
  }
  return [...found.values()];
}

let looking: { found: Map<string, FoundServer>; stop: () => void; idle: NodeJS.Timeout } | undefined;

/** The servers found so far on this Mac's network; none elsewhere. The first call starts looking, which ends once nobody asks for LOOK_MS. */
export function findServers(): FoundServer[] {
  if (process.platform !== "darwin") return [];
  clearTimeout(looking?.idle);
  const { found, stop } = looking ?? look();
  const idle = setTimeout(() => {
    looking = undefined;
    stop();
  }, LOOK_MS);
  looking = { found, stop, idle: idle.unref() };
  return [...found.values()];
}

function look() {
  const found = new Map<string, FoundServer>();
  const child = dnsSd(["-Z", SERVICE, "local"], "pipe");
  if (child.stdout) {
    createInterface({ input: child.stdout }).on("line", (line) => {
      for (const server of parseBeacons(line)) if (found.size < MOST_FOUND) found.set(server.url, server);
    });
  }
  return { found, stop: stopper(child) };
}
