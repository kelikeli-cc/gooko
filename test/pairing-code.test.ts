import assert from "node:assert/strict";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import WebSocket, { WebSocketServer } from "ws";
import { pairingAttempts } from "../apps/desktop/src/pairing.ts";
import { pairingBeacon, parseBeacons } from "../src/pairing-beacon.ts";
import { pairAsDevice, pairAsServer, SHORT_CODES_OPEN } from "../src/pairing-code.ts";
import type { ClientMessage, ServerMessage } from "../src/protocol.ts";
import { pairingDesk } from "../src/server-pairing.ts";
import { addressUrl, codeDigits, shortAddress, spacedCode } from "../src/shared/pairing-text.ts";
import { ensureTlsIdentity, type TlsIdentity } from "../src/tls.ts";
import { scratch, TEST_USER, testStore } from "./helpers.ts";

const { pair } = createRequire(import.meta.url)("../apps/desktop/electron/transport.ts") as {
  pair(target: unknown, name: string): Promise<{ urls: string[]; fp: string; token: string }>;
};

/** The last digit off by one. */
const wrong = (digits: string) => `${digits.slice(0, -1)}${(Number(digits.at(-1)) + 1) % 10}`;

/** A TLS WebSocket on loopback; `peer` answers each connection's messages. */
async function listen(t: TestContext, tls: TlsIdentity, onConnection: (ws: WebSocket) => void) {
  const http = createServer({ cert: tls.cert, key: tls.key });
  const sockets = new WebSocketServer({ server: http }).on("connection", onConnection);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets.clients) socket.terminate();
    http.close();
  });
  return `wss://127.0.0.1:${(http.address() as AddressInfo).port}`;
}

function host() {
  const dir = scratch("pairing-code-");
  const store = testStore(join(dir, "app.sqlite"));
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const desk = pairingDesk({
    store,
    port: 4801,
    fingerprint: tls.fingerprint,
    listeningAddress: () => "127.0.0.1",
    publicUrls: () => [],
    localSecret: () => undefined,
  });
  /** One connection from `address`, spoken to directly. */
  const connect = (address = "192.168.1.30") => {
    const said: ServerMessage[] = [];
    const take = desk.peer({ address, forwarded: false, send: (message) => said.push(message), close: () => undefined });
    return (message: ClientMessage) => {
      take(message);
      return said.at(-1);
    };
  };
  const attempt = (digits: string, address?: string) => {
    const say = connect(address);
    const exchange = pairAsDevice(digits, tls.fingerprint);
    const reply = say(exchange.first);
    if (reply?.t !== "pair_share") return reply;
    return say({ t: "pair_proof", proof: exchange.prove(reply) ?? "", name: "Laptop" });
  };
  const serve = (t: TestContext) =>
    listen(t, tls, (ws) => {
      const take = desk.peer({ address: "127.0.0.1", forwarded: false, send: (m) => ws.send(JSON.stringify(m)), close: (code, why) => ws.close(code, why) });
      ws.on("message", (raw) => take(JSON.parse(String(raw))));
    });
  return { dir, store, tls, desk, connect, attempt, serve };
}

test("the desktop app pairs by typing the digits and an address, and pins that server's certificate", async (t) => {
  const { store, tls, desk, serve } = host();
  const url = await serve(t);
  const { shortCode } = desk.invite(TEST_USER);
  await assert.rejects(pair({ digits: wrong(shortCode), url }, "Laptop"), /pairing failed: unknown/);
  assert.equal(store.listDevices().length, 0);
  const pairing = await pair({ digits: shortCode, url }, "Laptop");
  assert.equal(pairing.fp, tls.fingerprint);
  assert.deepEqual(pairing.urls, [url]);
  assert.equal(store.accounts.deviceByToken(pairing.token)?.name, "Laptop");
});

test("someone in between with a certificate of their own gets no token, no device name and no pin", async (t) => {
  const { store, desk, serve } = host();
  const real = await serve(t);
  const { shortCode } = desk.invite(TEST_USER);
  const heard: string[] = [];
  const between = await listen(t, ensureTlsIdentity(join(scratch("between-"), "tls")), (ws) => {
    const on = new WebSocket(real, { rejectUnauthorized: false });
    const opened = new Promise((resolve) => on.once("open", resolve));
    ws.on("message", (raw) => {
      heard.push(String(raw));
      void opened.then(() => on.send(String(raw)));
    });
    on.on("message", (raw) => ws.send(String(raw)));
  });
  await assert.rejects(pair({ digits: shortCode, url: between }, "Laptop"), /pairing failed: unknown/);
  assert.equal(heard.length, 1);
  assert.doesNotMatch(heard.join(), /Laptop/);
  assert.equal(store.listDevices().length, 0);
});

test("a server that skips its proof and says it is done is not believed", async (t) => {
  const url = await listen(t, ensureTlsIdentity(join(scratch("skips-"), "tls")), (ws) => {
    ws.on("message", () => ws.send(JSON.stringify({ t: "paired", deviceId: "d", token: "t" })));
  });
  await assert.rejects(pair({ digits: "482917", url }, "Laptop"), /pairing failed: unknown/);
});

test("a server nobody verified yet cannot put a text of its own before the person", async (t) => {
  const says = "Call 555 0100 for a new code";
  for (const reason of [says, "call_5550100"]) {
    const answers = await listen(t, ensureTlsIdentity(join(scratch("says-"), "tls")), (ws) => {
      ws.on("message", () => ws.send(JSON.stringify({ t: "pair_failed", reason })));
    });
    await assert.rejects(pair({ digits: "482917", url: answers }, "Laptop"), /pairing failed: unknown$/);
  }
  const hangsUp = await listen(t, ensureTlsIdentity(join(scratch("says-"), "tls")), (ws) => {
    ws.on("message", () => ws.close(4000, says));
  });
  await assert.rejects(pair({ digits: "482917", url: hangsUp }, "Laptop"), /closed 4000$/);
});

test("an address nothing answers at is told apart from a wrong code", async () => {
  const failed = await pair({ digits: "482917", url: "wss://127.0.0.1:1" }, "Laptop").catch((error: unknown) => error);
  assert.deepEqual(pairingAttempts(failed), [{ url: "wss://127.0.0.1:1", why: "pair.tried.refused" }]);
});

test("five wrong guesses end a code, wherever they come from, and the right digits then fail too", () => {
  const { store, desk, attempt } = host();
  const { shortCode } = desk.invite(TEST_USER);
  for (let i = 0; i < 5; i++) assert.deepEqual(attempt(wrong(shortCode), `192.168.1.${i}`), { t: "pair_failed", reason: "unknown" });
  assert.deepEqual(attempt(shortCode, "192.168.1.99"), { t: "pair_failed", reason: "locked" });
  assert.equal(store.accounts.shortCodesOpen(), false);
  assert.equal((attempt(desk.invite(TEST_USER).shortCode, "192.168.1.99") as ServerMessage).t, "paired", "a new code has tries of its own");
});

test("a guess is counted once the server answered it, also when the other side just leaves", () => {
  const { desk, tls, connect } = host();
  const { shortCode } = desk.invite(TEST_USER);
  for (let i = 0; i < 5; i++) assert.equal(connect(`192.168.1.${i}`)(pairAsDevice(shortCode, tls.fingerprint).first)?.t, "pair_share");
  assert.deepEqual(connect("192.168.1.99")(pairAsDevice(shortCode, tls.fingerprint).first), { t: "pair_failed", reason: "locked" });
});

test("making a new code ends the one before it: its link, its digits, and an exchange begun with them", () => {
  const { store, desk, tls, connect, attempt } = host();
  const old = desk.invite(TEST_USER);
  const say = connect();
  const exchange = pairAsDevice(old.shortCode, tls.fingerprint);
  const reply = say(exchange.first);
  assert.ok(reply?.t === "pair_share");
  const next = desk.invite(TEST_USER);
  assert.equal(say({ t: "pair_proof", proof: exchange.prove(reply) ?? "", name: "Laptop" })?.t, "pair_failed");
  assert.equal(connect()({ t: "pair", code: old.code, name: "Laptop" })?.t, "pair_failed");
  assert.equal(attempt(old.shortCode)?.t, "pair_failed");
  assert.equal(store.listDevices().length, 0);
  assert.equal(attempt(next.shortCode)?.t, "paired");
});

test("the owner's log says once that a code ran out of tries and where from, and nothing of the code", (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  const { desk, attempt } = host();
  const { shortCode } = desk.invite(TEST_USER);
  for (let i = 0; i < 7; i++) attempt(wrong(shortCode), "192.168.1.66");
  const lines = warn.mock.calls.map((call) => call.arguments.join(" "));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /192\.168\.1\.66/);
  assert.doesNotMatch(lines[0]!, new RegExp(`${shortCode}|${wrong(shortCode)}`));
});

test("the server takes only a session id of the length devices make", () => {
  const { first } = pairAsDevice("482917", "AA:01");
  assert.ok(pairAsServer([{ digits: "482917" }], "AA:01", first));
  for (const bytes of [0, 15, 48])
    assert.equal(pairAsServer([{ digits: "482917" }], "AA:01", { ...first, sid: Buffer.alloc(bytes).toString("base64url") }), undefined);
});

test("a connection gets one exchange: no second guess, and no proof without a start", () => {
  const { store, desk, tls, connect } = host();
  const { shortCode } = desk.invite(TEST_USER);
  const say = connect();
  assert.equal(say({ t: "pair_proof", proof: "", name: "Laptop" })?.t, "pair_failed");
  assert.equal(say(pairAsDevice(shortCode, tls.fingerprint).first)?.t, "pair_share");
  const exchange = pairAsDevice(shortCode, tls.fingerprint);
  assert.equal(say(exchange.first)?.t, "pair_failed");
  assert.equal(say({ t: "pair_proof", proof: "", name: "Laptop" })?.t, "pair_failed");
  assert.equal(store.listDevices().length, 0);
});

test("one address cannot keep trying across codes", () => {
  const { desk, attempt } = host();
  for (let i = 0; i < 10; i++) attempt(wrong(desk.invite(TEST_USER).shortCode));
  assert.deepEqual(attempt(desk.invite(TEST_USER).shortCode), { t: "pair_failed", reason: "rate_limited" });
});

test("the digits and the link are one invite: using either ends both, and a new one replaces the digits", () => {
  const { store, desk, attempt } = host();
  const byLink = desk.invite(TEST_USER);
  assert.equal(store.redeemPairingCode(byLink.code, "Phone").ok, true);
  assert.deepEqual(attempt(byLink.shortCode), { t: "pair_failed", reason: "unknown" });

  const byDigits = desk.invite(TEST_USER);
  assert.equal((attempt(byDigits.shortCode) as ServerMessage).t, "paired");
  assert.deepEqual(attempt(byDigits.shortCode), { t: "pair_failed", reason: "unknown" });
  assert.deepEqual(store.redeemPairingCode(byDigits.code, "Phone"), { ok: false, reason: "used" });

  const replaced = desk.invite(TEST_USER).shortCode;
  const current = desk.invite(TEST_USER).shortCode;
  if (replaced !== current) assert.equal((attempt(replaced) as ServerMessage).t, "pair_failed");
  assert.equal((attempt(current) as ServerMessage).t, "paired");
});

test("the digits stop working after ten minutes", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, desk, attempt } = host();
  const { shortCode } = desk.invite(TEST_USER);
  t.mock.timers.tick(10 * 60_000 + 1);
  assert.equal(store.accounts.shortCodesOpen(), false);
  assert.deepEqual(attempt(shortCode), { t: "pair_failed", reason: "unknown" });
});

/** Invites for that many people, each for a device of their own. */
const invitePeople = ({ store, desk }: ReturnType<typeof host>, count: number) =>
  Array.from({ length: count }, (_, i) => {
    const { id } = store.accounts.createMember(`Member ${i}`);
    return { id, ...desk.invite(id) };
  });

test("people pairing at the same time each get their own device, whichever of them types first", () => {
  const server = host();
  const invites = invitePeople(server, SHORT_CODES_OPEN);
  for (const [i, { id, shortCode }] of [...invites.entries()].reverse()) {
    const reply = server.attempt(shortCode, `192.168.2.${i}`);
    assert.ok(reply?.t === "paired");
    assert.equal(server.store.accounts.deviceByToken(reply.token)?.userId, id);
  }
});

test("one code more than can be open ends the digits of the oldest, not its link", () => {
  const server = host();
  const [oldest, ...others] = invitePeople(server, SHORT_CODES_OPEN + 1);
  assert.deepEqual(server.attempt(oldest!.shortCode), { t: "pair_failed", reason: "unknown" });
  for (const { shortCode } of others) assert.equal(server.attempt(shortCode)?.t, "paired");
  assert.equal(server.store.redeemPairingCode(oldest!.code, "Phone").ok, true);
});

test("a wrong guess counts for every open code: having more of them open gives nobody more guesses at one", () => {
  const server = host();
  const [first, second] = invitePeople(server, 2);
  for (let i = 0; i < 5; i++) server.attempt(wrong(first!.shortCode), `192.168.1.${i}`);
  assert.deepEqual(server.attempt(second!.shortCode, "192.168.1.99"), { t: "pair_failed", reason: "locked" });
});

test("a device looks at no more answers than a server can have codes: each is a guess at what was typed", () => {
  const answered = (count: number) => {
    const device = pairAsDevice("482917", "AA:01");
    const guesses = Array.from({ length: count }, (_, i) => ({ digits: i === count - 1 ? "482917" : `00000${i}` }));
    return device.prove(pairAsServer(guesses, "AA:01", device.first)!.reply);
  };
  assert.ok(answered(SHORT_CODES_OPEN));
  assert.equal(answered(SHORT_CODES_OPEN + 1), undefined);
});

test("a share the exchange cannot take ends it instead of the server", () => {
  const { first } = pairAsDevice("482917", "AA");
  for (const share of ["", "AAAA", Buffer.alloc(32).toString("base64url"), "!".repeat(43)]) {
    assert.equal(pairAsServer([{ digits: "482917" }], "AA", { ...first, share }), undefined, share);
  }
});

test("typed digits and addresses are read as people write them", () => {
  assert.equal(codeDigits("482 917"), "482917");
  assert.equal(codeDigits("４８２-91"), "48291");
  assert.equal(codeDigits("4829173"), undefined);
  assert.equal(codeDigits("ABCD2345"), undefined);
  assert.deepEqual(["482", "4829", "482917"].map(spacedCode), ["482", "482 9", "482 917"]);
  for (const [typed, url] of [
    ["192.168.1.20", "wss://192.168.1.20:4801"],
    ["host.local:5000", "wss://host.local:5000"],
    ["wss://gooko.example.com", "wss://gooko.example.com"],
    ["fe80::1", "wss://[fe80::1]:4801"],
    ["https://example.com", undefined],
    ["alice@example.com", undefined],
    ["a b", undefined],
    ["x/y", undefined],
  ] as const) {
    assert.equal(addressUrl(typed), url, typed);
  }
  // What one device shows is what the other can type.
  for (const url of ["wss://192.168.1.20:4801", "wss://host.local:5000", "wss://gooko.example.com"]) assert.equal(addressUrl(shortAddress(url)), url);
});

test("a beacon is said only while a code can be used, and leads only to a name on this network", () => {
  let open: { name: string; url: string } | undefined;
  const said: string[] = [];
  const beacon = pairingBeacon({
    open: () => open,
    announce: ({ url }) => {
      said.push(`+${url}`);
      return () => said.push(`-${url}`);
    },
  });
  beacon.refresh();
  open = { name: "Mac", url: "wss://host.local:4801" };
  beacon.refresh();
  beacon.refresh();
  open = undefined;
  beacon.refresh();
  beacon.close();
  assert.deepEqual(said, ["+wss://host.local:4801", "-wss://host.local:4801"]);

  const found = parseBeacons(
    [
      `Alice\\032Mac._gooko._tcp                 TXT     "name=Alice\\'s Mac" "url=wss://host.local:4801"`,
      `Evil._gooko._tcp TXT "name=Alice's Mac" "url=wss://evil.example.com:4801"`,
      `Other._gooko._tcp SRV 0 0 4801 host.local.`,
    ].join("\n"),
  );
  assert.deepEqual(found, [{ name: "Alice's Mac", url: "wss://host.local:4801" }]);
});
