// How a new device finds the server a short code was read off (src/pairing-code.ts): while such a code can be used, the
// host's Bonjour name says so on its own network, and the pairing screens look for it. Nothing here is trusted: anyone
// on the network can say the same, and the exchange over the code is what tells the right server from another. A
// server on a Mac says it; elsewhere, and across networks, the person types the address.
import { type ChildProcess, spawn } from "node:child_process";

const SERVICE = "_gooko._tcp";
const DNS_SD = "/usr/bin/dns-sd";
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

/** Starts saying it; the function it returns stops it. The shell ends `dns-sd` when its input closes, so also when the server dies. */
function announce({ name, url }: FoundServer): () => void {
  const shown = fitName(name);
  const service = [DNS_SD, "-R", shown, SERVICE, "local", new URL(url).port, `name=${shown}`, `url=${url}`];
  const child = spawn("/bin/sh", ["-c", '"$@" & said=$!; read -r _; kill "$said"', "sh", ...service], { stdio: ["pipe", "ignore", "ignore"] });
  child.on("error", () => undefined);
  child.stdin.on("error", () => undefined);
  return () => child.stdin.end();
}

/** Says where the server is for as long as `open()` holds; ask it again with `refresh` whenever that may have changed. */
export function pairingBeacon(options: {
  /** The server as others on its network reach it; undefined when they cannot, or while no short code can be used. */
  readonly open: () => FoundServer | undefined;
  readonly announce?: (server: FoundServer) => () => void;
}): { refresh(): void; close(): void } {
  const start = options.announce ?? (process.platform === "darwin" ? announce : undefined);
  let said: { url: string; stop: () => void } | undefined;
  const say = (server: FoundServer | undefined) => {
    if (!start || server?.url === said?.url) return;
    said?.stop();
    said = server && { url: server.url, stop: start(server) };
  };
  return { refresh: () => say(options.open()), close: () => say(undefined) };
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

/** Looks around on this Mac's network for `ms`; nothing elsewhere. */
export function findServers(ms = 1500): Promise<FoundServer[]> {
  if (process.platform !== "darwin") return Promise.resolve([]);
  return new Promise((resolve) => {
    let output = "";
    const child: ChildProcess = spawn(DNS_SD, ["-Z", SERVICE, "local"], { stdio: ["ignore", "pipe", "ignore"] });
    const done = () => {
      clearTimeout(timer);
      child.kill();
      resolve(parseBeacons(output));
    };
    const timer = setTimeout(done, ms);
    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      if (output.length < 100_000) output += text;
    });
    child.once("error", done);
    child.once("exit", done);
  });
}
