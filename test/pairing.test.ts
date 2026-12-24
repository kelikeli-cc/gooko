import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { NetworkInterfaceInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { codeRefused, pairingAttempts, pairingErrorMessage, parseClientPairingLink } from "../apps/desktop/src/pairing.ts";
import { ConversationHost } from "../src/conversations.ts";
import { gookoHome, prepareHome } from "../src/home.ts";
import {
  buildPairingLink,
  checkLocalPair,
  collectHostLanAddresses,
  collectLanUrls,
  isLocalClientAddress,
  isLocalConnection,
  isLoopback,
  normalizeIp,
  pairingUrls,
  removeLocalCredential,
  writeLocalCredential,
} from "../src/pairing.ts";
import type { HostInfo, ServerMessage } from "../src/protocol.ts";
import { startServer } from "../src/server.ts";
import { normalizeServerUrl } from "../src/shared/pairing-text.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch, testStore } from "./helpers.ts";

const require = createRequire(import.meta.url);
interface TestConnection {
  readonly candidateUrls: readonly string[];
  mergeHostUrls(host: Partial<HostInfo>): void;
  on(event: "message", listener: (message: ServerMessage) => void): void;
  close(): void;
}
const { localSecretFor } = require("../apps/desktop/electron/local.ts") as { localSecretFor(fp: string): string | undefined };
const { createPairingStore } = require("../apps/desktop/electron/pairing-store.ts") as {
  createPairingStore(
    safeStorage: {
      encryptStringAsync(text: string): Promise<Buffer>;
      decryptStringAsync(data: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
    },
    file: () => string,
  ): {
    load(): Promise<{ urls: string[] } | undefined>;
    save(pairing: object): Promise<void>;
    learn(pairing: object, urls: readonly string[]): boolean;
    clear(): void;
  };
};
const transport = require("../apps/desktop/electron/transport.ts") as {
  Connection: new (pairing: { urls: string[]; fp: string; token: string }, options?: { getLocalSecret?: () => string | undefined }) => TestConnection;
  isServerUrl(value: string): boolean;
  parsePairingLink(link: string): { v: number; urls: string[]; fp: string; code: string };
  parseSafePairingLink(raw: string): { link: string; urls: string[]; fp: string } | undefined;
  shouldNotifyOnDevice(input: {
    myDeviceId?: string;
    focused: boolean;
    conversation: { kind: string; unread: boolean; lastClientDeviceId?: string };
    onlineDevices: { deviceId: string }[];
  }): boolean;
};

test("isLoopback and checkLocalPair enforce loopback and constant-time secret match", () => {
  assert.equal(isLoopback("127.0.0.1"), true);
  assert.equal(isLoopback("::1"), true);
  assert.equal(isLoopback("::ffff:127.0.0.1"), true);
  assert.equal(isLoopback("192.168.1.10"), false);
  assert.equal(isLoopback(undefined), false);

  const secret = "a".repeat(64);
  assert.equal(checkLocalPair("127.0.0.1", secret, secret), true);
  assert.equal(checkLocalPair("::1", secret, secret), true);
  assert.equal(checkLocalPair("::ffff:127.0.0.1", secret, secret), true);
  assert.equal(checkLocalPair("192.168.1.10", secret, secret), false);
  assert.equal(checkLocalPair("127.0.0.1", "b".repeat(64), secret), false);
  assert.equal(checkLocalPair("127.0.0.1", "short", secret), false);
  assert.equal(checkLocalPair("127.0.0.1", "", secret), false);
  assert.equal(checkLocalPair("127.0.0.1", secret, undefined), false);
});

test("normalizeServerUrl strictly validates wss:// addresses and works with client isServerUrl", () => {
  assert.equal(normalizeServerUrl("wss://100.64.0.3:4801"), "wss://100.64.0.3:4801");
  assert.equal(normalizeServerUrl("  wss://gooko.example.com:443/ "), "wss://gooko.example.com");
  assert.equal(transport.isServerUrl("wss://gooko.example.com"), true);
  assert.equal(transport.isServerUrl("wss://100.64.0.3:4801"), true);
  assert.equal(normalizeServerUrl("ws://100.64.0.3:4801"), undefined);
  assert.equal(normalizeServerUrl("https://100.64.0.3:4801"), undefined);
  assert.equal(normalizeServerUrl("wss://100.64.0.3:4801/ws"), undefined);
  assert.equal(normalizeServerUrl("wss://100.64.0.3:4801?a=1"), undefined);
  assert.equal(normalizeServerUrl("wss://100.64.0.3:4801#x"), undefined);
  assert.equal(normalizeServerUrl("wss://user:pass@100.64.0.3:4801"), undefined);
});

test("collectLanUrls excludes virtual/tunnel NICs, keeps USB/LAN NICs, and merges publicUrls + GOOKO_PUBLIC_URLS", () => {
  const nic = (address: string, internal = false): NetworkInterfaceInfo => ({
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`,
  });
  const fakeNics: NodeJS.Dict<NetworkInterfaceInfo[]> = {
    lo0: [nic("127.0.0.1", true)],
    en0: [nic("192.168.1.20")],
    usb0: [nic("192.168.1.21")],
    bridge100: [nic("10.0.0.64")],
    utun3: [nic("198.18.0.1")],
    awdl0: [nic("169.254.1.2")],
    llw0: [nic("169.254.1.3")],
    vmenet0: [nic("10.0.0.65")],
    anpi0: [nic("169.254.9.9")],
    en5: [nic("169.254.10.10")],
  };
  const lan = collectLanUrls(4801, fakeNics, "Host");
  assert.deepEqual(lan, ["wss://192.168.1.20:4801", "wss://192.168.1.21:4801", "wss://host.local:4801"]);

  const merged = pairingUrls(
    4801,
    ["wss://100.64.0.3:4801", "wss://gooko.example.com:443"],
    { GOOKO_PUBLIC_URLS: "wss://100.64.0.3:4801,wss://100.64.0.9:4801,ws://ignored:4801" },
    fakeNics,
    "Host",
  );
  assert.deepEqual(merged, [
    "wss://192.168.1.20:4801",
    "wss://192.168.1.21:4801",
    "wss://host.local:4801",
    "wss://100.64.0.3:4801",
    "wss://gooko.example.com",
    "wss://100.64.0.9:4801",
  ]);

  const link = buildPairingLink({ v: 1, urls: merged, fp: "AA:BB:CC", code: "ABCD1234" });
  const parsed = transport.parsePairingLink(link);
  assert.deepEqual(parsed.urls, merged);
  assert.equal(parsed.fp, "AA:BB:CC");
  assert.equal(parsed.code, "ABCD1234");
});

test("writeLocalCredential enforces 0600 even over an existing lax file and removeLocalCredential cleans up", () => {
  const dir = scratch("local-cred");
  const file = join(dir, "local.json");
  writeFileSync(file, '{"old":true}', { mode: 0o644 });
  chmodSync(file, 0o644);
  assert.equal(statSync(file).mode & 0o777, 0o644);

  writeLocalCredential(dir, { port: 4801, fp: "AA:BB", secret: "s".repeat(64) });
  assert.equal(statSync(file).mode & 0o777, 0o600);

  removeLocalCredential(dir);
  assert.equal(existsSync(file), false);
});

test("store.registerDevice creates an active revocable device token", () => {
  const store = testStore(join(scratch("register-device"), "app.sqlite"));
  const { device, token } = store.registerDevice("Mac mini (Local)");
  assert.equal(store.deviceByToken(token)?.id, device.id);
  assert.equal(store.revokeDevice(device.id), true);
  assert.equal(store.deviceByToken(token), undefined);
});

test("main process parseSafePairingLink and renderer parseClientPairingLink agree on valid and invalid links", () => {
  const valid = buildPairingLink({
    v: 1,
    urls: ["wss://192.168.1.3:4801", "wss://gooko.example.com"],
    fp: "AA:BB:CC:DD",
    code: "ABCD1234",
  });
  const mainParsed = transport.parseSafePairingLink(`  ${valid}  `);
  const rendererParsed = parseClientPairingLink(`  ${valid}  `);
  assert.ok(mainParsed && rendererParsed);
  assert.deepEqual(mainParsed, { link: rendererParsed.link, urls: [...rendererParsed.urls], fp: rendererParsed.fp });

  const badCases = [
    "",
    "https://example.com/pair#abc",
    "gooko://pair#not-json",
    buildPairingLink({ v: 1, urls: ["ws://192.168.1.3:4801"], fp: "AA", code: "ABCD" }),
    buildPairingLink({ v: 1, urls: ["wss://192.168.1.3:4801"], fp: "AA", code: "   " }),
    buildPairingLink({ v: 1, urls: ["wss://192.168.1.3:4801"], fp: "   ", code: "ABCD" }),
    `gooko://pair#${Buffer.from("null").toString("base64url")}`,
    `gooko://pair#${Buffer.from(JSON.stringify({ v: 2, urls: ["wss://h:4801"], fp: "AA", code: "ABCD" })).toString("base64url")}`,
  ];
  for (const sample of badCases) {
    assert.equal(transport.parseSafePairingLink(sample), undefined, `main should reject ${sample}`);
    assert.equal(parseClientPairingLink(sample), undefined, `renderer should reject ${sample}`);
  }
});

test("pairingErrorMessage maps network and TLS close errors to unreachable instead of badLink", () => {
  const id = (key: string) => key;
  assert.equal(pairingErrorMessage(new Error("closed before TLS check at wss://192.168.1.3:4801"), id), "pair.unreachable");
  assert.equal(pairingErrorMessage(new Error("getaddrinfo ENOTFOUND host.local"), id), "pair.unreachable");
  assert.equal(pairingErrorMessage(new Error("Opening handshake has timed out"), id), "pair.unreachable");
  // The server on this very computer: no other device or network to look at.
  assert.equal(pairingErrorMessage(new Error("Opening handshake has timed out"), id, true), "pair.localUnreachable");
  assert.equal(pairingErrorMessage(new Error("not a Gooko pairing link"), id), "pair.badLink");
  assert.equal(pairingErrorMessage(new Error("certificate fingerprint mismatch at wss://192.168.1.3:4801"), id), "pair.fingerprint");
});

test("a failed pairing says why each address failed", () => {
  const id = (key: string) => key;
  const attempts = [
    { url: "wss://192.168.1.3:4801", reason: "ECONNREFUSED" },
    { url: "wss://host.local:4801", reason: "ENOTFOUND" },
    { url: "wss://100.64.0.1:4801", reason: "FINGERPRINT" },
    { url: "wss://10.0.0.1:4801", reason: "Opening handshake has timed out" },
  ];
  const reason = new Error(
    `Error invoking remote method 'gooko:pair': Error: certificate fingerprint mismatch at wss://100.64.0.1:4801 attempts=${JSON.stringify(attempts)}`,
  );
  assert.equal(pairingErrorMessage(reason, id), "pair.fingerprint");
  assert.deepEqual(
    pairingAttempts(reason).map((a) => a.why),
    ["pair.tried.refused", "pair.tried.notFound", "pair.tried.fingerprint", "pair.tried.timeout"],
  );
  assert.deepEqual(pairingAttempts(new Error("pairing failed: expired")), []);
});

test("isLocalClientAddress distinguishes host interfaces from remote peers while keeping checkLocalPair loopback-only", () => {
  const nic = (address: string, internal = false): NetworkInterfaceInfo => ({
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`,
  });
  const fakeNics: NodeJS.Dict<NetworkInterfaceInfo[]> = {
    lo0: [nic("127.0.0.1", true)],
    en0: [nic("192.168.1.3")],
    utun3: [nic("100.64.0.3")],
  };
  assert.equal(normalizeIp("::ffff:192.168.1.3"), "192.168.1.3");
  assert.equal(normalizeIp("fe80::1%en0"), "fe80::1");
  assert.equal(isLocalClientAddress("127.0.0.1", fakeNics), true);
  assert.equal(isLocalClientAddress("::1", fakeNics), true);
  assert.equal(isLocalClientAddress("::ffff:192.168.1.3", fakeNics), true);
  assert.equal(isLocalClientAddress("100.64.0.3", fakeNics), true);
  assert.equal(isLocalClientAddress("192.168.1.101", fakeNics), false);
  assert.equal(isLocalClientAddress("100.64.0.99", fakeNics), false);
  // The mesh VPN address is one a paired device reaches the host at, though it sits on a tunnel interface.
  assert.deepEqual(collectHostLanAddresses(fakeNics), ["192.168.1.3", "100.64.0.3"]);
  // Security boundary: pair_local must still refuse non-loopback even if it is a host interface IP.
  assert.equal(checkLocalPair("192.168.1.3", "s".repeat(64), "s".repeat(64)), false);
});

test("a mesh VPN address on a tunnel interface is in the pairing link, behind the LAN ones; other tunnels are not", () => {
  const nic = (address: string, internal = false): NetworkInterfaceInfo => ({
    address,
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal,
    cidr: `${address}/24`,
  });
  const fakeNics: NodeJS.Dict<NetworkInterfaceInfo[]> = {
    lo0: [nic("127.0.0.1", true)],
    utun4: [nic("100.64.0.3")],
    utun3: [nic("198.18.0.1")],
    utun5: [nic("10.0.0.2")],
    bridge100: [nic("10.0.0.64")],
    en0: [nic("192.168.1.20")],
    en7: [nic("100.63.255.255"), nic("100.128.0.1")],
  };
  assert.deepEqual(collectHostLanAddresses(fakeNics), ["192.168.1.20", "100.63.255.255", "100.128.0.1", "100.64.0.3"]);
  assert.deepEqual(pairingUrls(4801, ["wss://gooko.example.com"], {}, fakeNics, "Host"), [
    "wss://192.168.1.20:4801",
    "wss://100.63.255.255:4801",
    "wss://100.128.0.1:4801",
    "wss://100.64.0.3:4801",
    "wss://host.local:4801",
    "wss://gooko.example.com",
  ]);
});

test("a connection is the host's own app only with the local secret: the host's address alone is not enough", () => {
  const nic: NetworkInterfaceInfo = {
    address: "192.168.1.3",
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:00:00:00:00:00",
    internal: false,
    cidr: "192.168.1.3/24",
  };
  const fakeNics: NodeJS.Dict<NetworkInterfaceInfo[]> = { en0: [nic] };
  const secret = "s".repeat(64);
  assert.equal(isLocalConnection("127.0.0.1", secret, secret, fakeNics), true);
  assert.equal(isLocalConnection("::ffff:192.168.1.3", secret, secret, fakeNics), true);
  // A phone behind a tunnel that ends on the host arrives from the host's own address, without the secret.
  assert.equal(isLocalConnection("127.0.0.1", undefined, secret, fakeNics), false);
  assert.equal(isLocalConnection("192.168.1.3", undefined, secret, fakeNics), false);
  assert.equal(isLocalConnection("192.168.1.3", "", secret, fakeNics), false);
  assert.equal(isLocalConnection("192.168.1.3", "x".repeat(64), secret, fakeNics), false);
  // The secret from another machine, and a server that is draining (no secret), make nothing local.
  assert.equal(isLocalConnection("192.168.1.101", secret, secret, fakeNics), false);
  assert.equal(isLocalConnection("127.0.0.1", secret, undefined, fakeNics), false);
});

test("the desktop app is local to its own host by showing the local secret in hello, read at each connect", async () => {
  const dir = scratch("local-hello");
  const home = gookoHome({ GOOKO_HOME: dir });
  prepareHome(home);
  const store = testStore(join(dir, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-6" });
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const port = 18000 + Math.floor(Math.random() * 20000);
  const secret = "s".repeat(64);
  const server = await startServer({ host, store, tls, port, bind: "127.0.0.1", localSecret: () => secret });
  const isLocal = (getLocalSecret?: () => string | undefined) =>
    new Promise<boolean | undefined>((resolve, reject) => {
      const { token } = store.registerDevice("Mac");
      const conn = new transport.Connection({ urls: [`wss://127.0.0.1:${port}`], fp: tls.fingerprint, token }, { getLocalSecret });
      const timer = setTimeout(() => {
        conn.close();
        reject(new Error("no welcome"));
      }, 5000);
      conn.on("message", (message) => {
        if (message.t !== "welcome") return;
        clearTimeout(timer);
        conn.close();
        resolve(message.self?.isLocal);
      });
    });
  try {
    assert.equal(await isLocal(() => secret), true);
    // Both arrive over loopback: an app that cannot read the host's credential is another device behind a tunnel.
    assert.equal(await isLocal(), false);
    assert.equal(await isLocal(() => "x".repeat(64)), false);
  } finally {
    await server.close();
  }
});

test("the desktop keeps at most 16 addresses: the working one, those the host announces, then names before old IPs", () => {
  const old = Array.from({ length: 15 }, (_, i) => `wss://192.168.1.${i + 10}:4801`);
  const conn = new transport.Connection({ urls: ["wss://192.168.1.3:4801", ...old, "wss://host.local:4801"], fp: "AA", token: "t" });
  conn.close();
  conn.mergeHostUrls({ lanAddresses: ["192.168.1.3", "100.64.0.3"], publicUrls: ["wss://gooko.example.com", "ws://ignored:4801"] });
  assert.deepEqual(conn.candidateUrls, [
    "wss://192.168.1.3:4801",
    "wss://gooko.example.com",
    "wss://100.64.0.3:4801",
    "wss://host.local:4801",
    ...old.slice(0, 12),
  ]);
});

test("the host's LAN addresses are reached at the port it listens on, not the port of a public name", () => {
  const viaPublicName = () => {
    const conn = new transport.Connection({ urls: ["wss://gooko.example.com:8443"], fp: "AA", token: "t" });
    conn.close();
    return conn;
  };
  const conn = viaPublicName();
  conn.mergeHostUrls({ port: 4801, lanAddresses: ["192.168.1.3", "100.64.0.3"], publicUrls: [] });
  assert.deepEqual(conn.candidateUrls, ["wss://gooko.example.com:8443", "wss://192.168.1.3:4801", "wss://100.64.0.3:4801"]);
  // A host from before the field: the working address's port stands in, as it did.
  const legacy = viaPublicName();
  legacy.mergeHostUrls({ lanAddresses: ["192.168.1.3"], publicUrls: [] });
  assert.deepEqual(legacy.candidateUrls, ["wss://gooko.example.com:8443", "wss://192.168.1.3:8443"]);
});

test("the pairing store keeps the last call: a save overtaken by a newer save or by clear writes nothing", async () => {
  const file = join(scratch("pairing-store"), "pairing.bin");
  const pending: (() => void)[] = [];
  const safeStorage = {
    encryptStringAsync: (text: string) => new Promise<Buffer>((resolve) => pending.push(() => resolve(Buffer.from(text, "utf8")))),
    decryptStringAsync: async (data: Buffer) => ({ result: data.toString("utf8"), shouldReEncrypt: false }),
  };
  const pairings = createPairingStore(safeStorage, () => file);
  const first = pairings.save({ urls: ["wss://192.168.1.3:4801"] });
  const second = pairings.save({ urls: ["wss://192.168.1.3:4801", "wss://100.64.0.3:4801"] });
  // The older one finishes encrypting last.
  pending[1]?.();
  await second;
  pending[0]?.();
  await first;
  assert.deepEqual((await pairings.load())?.urls, ["wss://192.168.1.3:4801", "wss://100.64.0.3:4801"]);

  const late = pairings.save({ urls: ["wss://192.168.1.3:4801"] });
  pairings.clear();
  pending[2]?.();
  await late;
  assert.equal(existsSync(file), false);
});

test("the pairing store tries again after a save that failed, and leaves no temporary file behind", async () => {
  const dir = scratch("pairing-store-retry");
  const file = join(dir, "missing", "pairing.bin");
  const safeStorage = {
    encryptStringAsync: async (text: string) => Buffer.from(text, "utf8"),
    decryptStringAsync: async (data: Buffer) => ({ result: data.toString("utf8"), shouldReEncrypt: false }),
  };
  const pairings = createPairingStore(safeStorage, () => file);
  const pairing = { urls: ["wss://192.168.1.3:4801"], fp: "AA", token: "t", deviceId: "d" };
  const urls = ["wss://192.168.1.3:4801", "wss://100.64.0.3:4801"];
  // The directory is not there: the write fails, as with a locked keychain or a full disk.
  assert.equal(pairings.learn(pairing, urls), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(existsSync(file), false);
  mkdirSync(join(dir, "missing"));
  // Nothing was saved, so the same addresses are still new at the next welcome.
  assert.equal(pairings.learn(pairing, urls), true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual((await pairings.load())?.urls, urls);
  assert.equal(pairings.learn(pairing, urls), false);
  assert.deepEqual(readdirSync(join(dir, "missing")), ["pairing.bin"]);
});

test("a load overtaken by a new pairing or by clear returns nothing and does not write the old pairing back", async () => {
  const file = join(scratch("pairing-store-load"), "pairing.bin");
  let release: (() => void) | undefined;
  const safeStorage = {
    encryptStringAsync: async (text: string) => Buffer.from(text, "utf8"),
    // The keychain says the stored pairing should be encrypted again, and takes its time.
    decryptStringAsync: (data: Buffer) =>
      new Promise<{ result: string; shouldReEncrypt: boolean }>((resolve) => {
        release = () => resolve({ result: data.toString("utf8"), shouldReEncrypt: true });
      }),
  };
  writeFileSync(file, JSON.stringify({ urls: ["wss://192.168.1.3:4801"], token: "old" }));
  const pairings = createPairingStore(safeStorage, () => file);
  const loading = pairings.load();
  await pairings.save({ urls: ["wss://192.168.1.9:4801"], token: "new" });
  release?.();
  assert.equal(await loading, undefined);
  assert.match(readFileSync(file, "utf8"), /"token":"new"/);

  const again = pairings.load();
  pairings.clear();
  release?.();
  assert.equal(await again, undefined);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(existsSync(file), false);
});

test("the app shows the local secret only to the server its pairing is pinned to", () => {
  const dir = scratch("local-secret");
  const before = process.env.GOOKO_HOME;
  process.env.GOOKO_HOME = dir;
  try {
    assert.equal(localSecretFor("AA:BB"), undefined);
    mkdirSync(join(dir, "server"));
    writeLocalCredential(join(dir, "server"), { port: 4801, fp: "AA:BB", secret: "s".repeat(64) });
    assert.equal(localSecretFor("AA:BB"), "s".repeat(64));
    // Paired with another host: this Mac's own server is not that one.
    assert.equal(localSecretFor("CC:DD"), undefined);
  } finally {
    if (before === undefined) delete process.env.GOOKO_HOME;
    else process.env.GOOKO_HOME = before;
  }
});

test("a refused code is told apart from a computer that could not be reached, or that takes no more tries for now", () => {
  for (const reason of ["unknown", "used", "expired", "locked"]) assert.equal(codeRefused(new Error(`pairing failed: ${reason}`)), true, reason);
  for (const message of ["pairing failed: rate_limited", 'ECONNREFUSED attempts=[{"url":"wss://host.local:4801","reason":"ECONNREFUSED"}]']) {
    assert.equal(codeRefused(new Error(message)), false, message);
  }
});
