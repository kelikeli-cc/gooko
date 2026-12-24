// A person's agents at work on another computer of theirs: a real server, the desktop app's end of the connection and
// pi-env's daemon behind it. "The other computer" is a home folder of its own here, which its commands and paths start in.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket, { WebSocketServer } from "ws";
import type { IpcRegistrar } from "../apps/desktop/electron/ipc-main.ts";
import { createMachineAccess, piEnvDaemon } from "../apps/desktop/electron/machine-access.ts";
import type { WindowState } from "../apps/desktop/electron/window-state.ts";
import type { HostCall, JsonWrap } from "../extensions/host.ts";
import { createMachineTools } from "../extensions/machine-tools.ts";
import { ConversationHost } from "../src/conversations.ts";
import { ensurePersonGooko } from "../src/gooko/person.ts";
import { Gooko } from "../src/gooko.ts";
import { isAlive } from "../src/jobs/command.ts";
import { handleMachineDialog } from "../src/machines/dialog.ts";
import { startServer } from "../src/server.ts";
import { loadPersonSettings } from "../src/settings.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { freePort, scratch, TEST_MAIN, TEST_USER, testHome, testStore, within } from "./helpers.ts";

const DAEMON = piEnvDaemon({ isPackaged: false, getAppPath: () => resolve(import.meta.dirname, "../apps/desktop") });
const cleanups: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

async function until(holds: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!holds()) {
    if (Date.now() > end) assert.fail(`never: ${what}`);
    await sleep(20);
  }
}

/** What a command there wrote with `echo $$ > pid`. */
async function pidIn(there: string): Promise<number> {
  const file = join(there, "pid");
  await until(() => existsSync(file) && readFileSync(file, "utf8") !== "", "the command runs");
  return Number(readFileSync(file, "utf8"));
}

type Result = { readonly content: readonly { readonly type: string; readonly text?: string }[] };
const textOf = (result: Result) => result.content.map((part) => part.text ?? "").join("");

/** A server with its owner's Gooko, and the owner's laptop paired with it. */
async function setup(name: string) {
  // Resolved, as `pwd` says it: the temporary folder is a link on a Mac.
  const root = realpathSync(scratch(name));
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: "test/mock" });
  const renewed: string[] = [];
  host.recycle = async (id: string) => renewed.push(id) > 0;
  const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
  const tls = ensureTlsIdentity(join(root, "tls"));
  const port = await freePort();
  const server = await startServer({ host, store, tls, port, bind: "127.0.0.1", gooko });
  cleanups.push(async () => {
    await server.close();
    await gooko.stop();
    await gooko.dispose();
    store.close();
  });
  const url = `wss://127.0.0.1:${port}`;

  /** The Gooko app of a device: `turn` is its switch, as its settings page moves it. */
  const app = (device: { readonly deviceId: string; readonly token: string }, options: { readonly isHere?: boolean; readonly daemon?: string } = {}) => {
    const there = join(root, `home-${device.deviceId}`);
    mkdirSync(there, { recursive: true });
    let saved: WindowState["machine"];
    let ask: ((event: never, on?: unknown) => Promise<boolean | null>) | undefined;
    const ipcMain = { handle: (_channel: string, listener: never) => (ask = listener), on: () => undefined } as unknown as IpcRegistrar;
    const access = createMachineAccess({
      ipcMain,
      trusted: () => true,
      daemon: () => options.daemon ?? DAEMON,
      isHere: () => options.isHere === true,
      saved: () => saved,
      save: (choice) => (saved = choice),
      env: async () => ({ PATH: process.env.PATH, SHELL: "/bin/bash", HOME: there, WHERE: "there" }),
    });
    cleanups.push(() => access.stop());
    const pairing = { deviceId: device.deviceId, fp: tls.fingerprint, token: device.token, urls: () => [url] };
    access.paired(pairing);
    return { there, access, pairing, turn: (on?: boolean) => ask!({} as never, on), saved: () => saved };
  };
  const online = (userId = TEST_USER) =>
    gooko.machines
      .list(userId)
      .filter((machine) => machine.online)
      .map((machine) => machine.name);

  /** The tools of a conversation, as its process has them. */
  const tools = (conversation = TEST_MAIN, machine = { id: laptop.deviceId, name: "Laptop" }) => {
    const row = store.conversation(conversation)!;
    const call = (async (method: string, payload: unknown, signal?: AbortSignal) =>
      await handleMachineDialog(gooko, row, method, payload as Record<string, unknown>, signal ?? new AbortController().signal)) as HostCall;
    const json: JsonWrap = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }], details: undefined });
    const made = createMachineTools(call, json, [machine]);
    return async (tool: (typeof made)[number]["name"], params: object, signal?: AbortSignal): Promise<string> => {
      const one = made.find(({ name }) => name === tool)!;
      return textOf(await one.execute("call", { machine: machine.name, ...params } as never, signal, undefined, { cwd: root, model: undefined } as never));
    };
  };
  const pair = (called: string) => {
    const { device, token } = store.registerDevice(called);
    return { deviceId: device.id, token };
  };
  const laptop = pair("Laptop");
  const laptopOn = async () => {
    const its = app(laptop);
    await its.turn(true);
    await until(() => online().length === 1, "the laptop is online");
    return its;
  };
  return { root, home, store, host, gooko, server, app, online, tools, pair, laptop, laptopOn, renewed, url };
}

test("a computer is only the agents' once its own switch is on, and no longer once it is off", async () => {
  const { app, online, tools, laptop, renewed, home } = await setup("machines-switch");
  const laptopApp = app(laptop);
  laptopApp.access.reachable();
  assert.equal(await laptopApp.turn(), false);
  const use = tools();
  await assert.rejects(use("machine_bash", { command: "true" }), /No machine is called "Laptop"/);

  await laptopApp.turn(true);
  await until(() => online().length === 1, "the laptop is online");
  assert.ok(renewed.includes(TEST_MAIN), "the conversations get the tools");
  assert.equal(await use("machine_bash", { command: 'echo "$WHERE $PWD"' }), `there ${laptopApp.there}`);

  const running = use("machine_bash", { command: "echo started > mark; sleep 60; echo late >> mark" });
  await until(() => existsSync(join(laptopApp.there, "mark")), "the command runs");
  await laptopApp.turn(false);
  await assert.rejects(within(running, 5_000, "the cut command"), /Nobody knows how it ended.*: it went offline/s);
  await until(() => laptopApp.saved() === undefined, "the server knows");
  assert.deepEqual(loadPersonSettings(home, TEST_USER).machines.devices, []);
  await assert.rejects(use("machine_bash", { command: "true" }), /No machine is called/);
});

test("a computer that is away is said to be, and what was meant for it runs nowhere", async () => {
  const { online, tools, laptopOn, root, gooko } = await setup("machines-offline");
  const laptopApp = await laptopOn();
  laptopApp.access.stop();
  await until(() => online().length === 0, "it went away");
  assert.deepEqual(
    gooko.machines.list(TEST_USER).map(({ name, online }) => [name, online]),
    [["Laptop", false]],
    "still theirs",
  );
  const mark = join(root, "mark");
  await assert.rejects(tools()("machine_bash", { command: `touch ${mark}` }), /Laptop is offline.*Nothing was done/s);
  await assert.rejects(tools()("machine_write", { path: mark, content: "x" }), /Laptop is offline/);
  assert.equal(existsSync(mark), false);
  laptopApp.access.reachable();
  await until(() => online().length === 1, "it comes back by itself");
  await tools()("machine_bash", { command: `touch ${mark}` });
  assert.equal(existsSync(mark), true);
});

test("stopping the turn stops the command on the other computer, and a time limit does too", async () => {
  const { tools, laptopOn } = await setup("machines-stop");
  const { there } = await laptopOn();
  const use = tools();
  const stop = new AbortController();
  const stopped = use("machine_bash", { command: "echo $$ > pid; sleep 60; echo late > late" }, stop.signal);
  const pid = await pidIn(there);
  stop.abort();
  await assert.rejects(within(stopped, 5_000, "the stopped call"));
  await until(() => !isAlive(pid), "the command is gone there");

  await assert.rejects(use("machine_bash", { command: "echo before; sleep 60", timeout: 1 }), /before\n\nStopped: it ran into its time limit/);
  await assert.rejects(use("machine_bash", { command: "echo no >&2; exit 3" }), /no\n\nCommand exited with code 3/);
});

test("a long output comes cut, with all of it in a file there", async () => {
  const { tools, laptopOn } = await setup("machines-output");
  await laptopOn();
  const said = await tools()("machine_bash", { command: "seq 1 200000" });
  assert.match(said, /\n200000\n/);
  assert.ok(said.length < 60_000, `${said.length} characters`);
  const file = /Full output on Laptop: (\S+)\]/.exec(said)?.[1];
  assert.ok(file, said.slice(-300));
  assert.equal(readFileSync(file, "utf8").split("\n").length, 200_001);
});

test("files there are read, written and edited as the local tools do it", async () => {
  const { tools, laptopOn } = await setup("machines-files");
  const { there } = await laptopOn();
  const use = tools();
  await use("machine_write", { path: "~/notes/plan.md", content: "one\ntwo\nthree\n" });
  assert.equal(readFileSync(join(there, "notes/plan.md"), "utf8"), "one\ntwo\nthree\n");
  assert.match(await use("machine_read", { path: "notes/plan.md", offset: 2, limit: 1 }), /^two\n/);

  chmodSync(join(there, "notes/plan.md"), 0o755);
  await use("machine_edit", { path: join(there, "notes/plan.md"), edits: [{ oldText: "two", newText: "2" }] });
  assert.equal(readFileSync(join(there, "notes/plan.md"), "utf8"), "one\n2\nthree\n");
  await assert.rejects(use("machine_edit", { path: "notes/plan.md", edits: [{ oldText: "four", newText: "4" }] }), /Could not find/);
  await assert.rejects(use("machine_edit", { path: "notes/none.md", edits: [{ oldText: "a", newText: "b" }] }), /none\.md/);
  await assert.rejects(use("machine_read", { path: "notes/none.md" }), /no such file|not found|ENOENT/i);
  assert.equal(existsSync(join(there, "notes/none.md")), false);
});

test("a file larger than one message is copied whole, both ways", async () => {
  const { tools, laptopOn, root } = await setup("machines-copy");
  const { there } = await laptopOn();
  const use = tools();
  const bytes = randomBytes(37 * 2 ** 20 + 11);
  const sum = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const [here, back] = [join(root, "big.bin"), join(root, "back.bin")];
  writeFileSync(here, bytes);
  mkdirSync(join(there, "in"));
  assert.match(await use("machine_copy", { direction: "to_machine", source: here, destination: "~/in" }), /"path":".*\/in\/big\.bin"/);
  assert.equal(sum(join(there, "in/big.bin")), sum(here));
  await use("machine_copy", { direction: "from_machine", source: "in/big.bin", destination: back });
  assert.equal(sum(back), sum(here));
  await assert.rejects(use("machine_copy", { direction: "from_machine", source: "in/none.bin", destination: back }));
  assert.equal(sum(back), sum(here), "a copy that fails leaves what was there");
  assert.deepEqual(readdirSync(join(there, "in")), ["big.bin"], "and no part of one");
});

test("a link to a folder there is copied into, not replaced", async () => {
  const { tools, laptopOn, root } = await setup("machines-links");
  const { there } = await laptopOn();
  mkdirSync(join(there, "disk"));
  symlinkSync(join(there, "disk"), join(there, "work"));
  writeFileSync(join(root, "a.txt"), "a");
  await tools()("machine_copy", { direction: "to_machine", source: join(root, "a.txt"), destination: "~/work" });
  assert.equal(readFileSync(join(there, "disk/a.txt"), "utf8"), "a");
  assert.ok(lstatSync(join(there, "work")).isSymbolicLink());

  // The size that counts is the file's: read whole, it would fill the server's memory.
  writeFileSync(join(there, "huge.log"), "");
  truncateSync(join(there, "huge.log"), 11 * 2 ** 20);
  symlinkSync(join(there, "huge.log"), join(there, "current.log"));
  await assert.rejects(tools()("machine_read", { path: "current.log", limit: 5 }), /too large to read whole/);
});

test("work meant for one computer never goes to another that has its name since", async () => {
  const { app, online, tools, laptopOn, pair, laptop, gooko, store } = await setup("machines-same-name");
  await laptopOn();
  const second = pair("Laptop");
  const other = app(second);
  await other.turn(true);
  await until(() => online().length === 2, "both are online");
  store.revokeDevice(laptop.deviceId);
  gooko.machines.revoked({ id: laptop.deviceId, userId: TEST_USER });
  await until(() => online().join() === "Laptop", "the other one is the only Laptop now");
  await assert.rejects(tools()("machine_bash", { command: "touch mark" }), /No machine is called/);
  assert.equal(existsSync(join(other.there, "mark")), false);
});

test("the switch turned off ends what runs, also when the server never answers the close", async () => {
  const { app, laptop, root } = await setup("machines-silent-server");
  const tls = ensureTlsIdentity(join(root, "silent-tls"));
  const https = createServer({ key: tls.key, cert: tls.cert });
  const silent = new WebSocketServer({ server: https });
  const said: string[] = [];
  silent.on("connection", (socket) => {
    socket.on("message", (data, isBinary) => {
      if (isBinary) return;
      said.push(String(data));
      socket.send(JSON.stringify({ t: "serve", token: "ab".repeat(16) }));
    });
    // Deaf from the moment the app hangs up: its close is never read.
    socket.on("message", () => setTimeout(() => socket.pause(), 500));
  });
  await new Promise<void>((done) => https.listen(0, "127.0.0.1", done));
  const url = `wss://127.0.0.1:${(https.address() as AddressInfo).port}`;
  cleanups.push(() => {
    for (const socket of silent.clients) socket.terminate();
    https.close();
  });
  const marker = join(root, "daemon-pid");
  const daemon = join(root, "daemon.sh");
  writeFileSync(daemon, `#!/bin/sh\necho $$ > '${marker}'\nexec sleep 60\n`);
  chmodSync(daemon, 0o755);
  const its = app(laptop, { daemon });
  its.access.paired({ ...its.pairing, fp: tls.fingerprint, urls: () => [url] });
  await its.turn(true);
  await until(() => existsSync(marker) && readFileSync(marker, "utf8") !== "", "the daemon runs");
  const pid = Number(readFileSync(marker, "utf8"));
  await sleep(600);
  await its.turn(false);
  const end = Date.now() + 3_000;
  while (isAlive(pid) && Date.now() < end) await sleep(20);
  assert.equal(isAlive(pid), false, "what ran there is gone at once");
  await until(() => said.some((one) => one.includes('"on":false')), "the server is told");
  await sleep(300);
  assert.equal(Number(readFileSync(marker, "utf8")), pid, "and nothing starts again, whatever it asks for");
});

test("a computer is its person's alone: another member neither sees nor uses it", async () => {
  const { tools, laptopOn, home, gooko, store, host } = await setup("machines-people");
  await laptopOn();
  const bob = store.accounts.createMember("Bob");
  const code = store.accounts.redeemPairingCode(store.accounts.createPairingCode(bob.id), "Bob's phone");
  assert.ok(code.ok);
  ensurePersonGooko(home, store, host, bob.id);
  const bobs = store.listConversations().find((row) => row.userId === bob.id && row.kind === "main")!;
  assert.deepEqual(gooko.machines.list(bob.id), []);
  await assert.rejects(tools(bobs.id)("machine_bash", { command: "true" }), /No machine is called "Laptop".*none/s);
  await assert.rejects(gooko.machines.removeSsh(bob.id, "any"), /already been removed/);
});

test("a device that is removed loses its connection, and what runs there ends", async () => {
  const { tools, laptop, laptopOn, store, server } = await setup("machines-revoked");
  const { there } = await laptopOn();
  const running = tools()("machine_bash", { command: "echo $$ > pid; sleep 60" });
  const pid = await pidIn(there);
  store.revokeDevice(laptop.deviceId);
  server.disconnectDevice(laptop.deviceId);
  await assert.rejects(tools()("machine_bash", { command: "true" }), /No machine is called/);
  await assert.rejects(within(running, 5_000, "the cut command"), /Nobody knows/);
  await until(() => !isAlive(pid), "the command is gone there");
});

test("the switch holds for one pairing, and there is none on the computer Gooko runs on", async () => {
  const { app, online, laptopOn, pair } = await setup("machines-pairing");
  const laptopApp = await laptopOn();
  const next = pair("Laptop");
  laptopApp.access.paired({ ...laptopApp.pairing, deviceId: next.deviceId, token: next.token });
  laptopApp.access.reachable();
  assert.deepEqual([await laptopApp.turn(), laptopApp.saved()], [false, undefined]);
  await until(() => online().length === 0, "the old connection is gone");

  const same = app(pair("Server"), { isHere: true });
  assert.equal(await same.turn(true), null);
});

test("a connection that shows no token of a device gets nowhere", async () => {
  const { online, url } = await setup("machines-stranger");
  const socket = new WebSocket(url, { rejectUnauthorized: false });
  const closed = new Promise<number>((done) => socket.on("close", done));
  socket.on("open", () => socket.send(JSON.stringify({ t: "machine", token: "x".repeat(43), on: true })));
  assert.equal(await within(closed, 5_000, "the refusal"), 4401);
  assert.deepEqual(online(), []);
});

/** An `ssh` that reaches a "server" on this computer: a home folder with a host key of its own. */
function fakeSsh(root: string) {
  const [bin, server] = [join(root, "bin"), join(root, "server-home")];
  for (const dir of [bin, server]) mkdirSync(dir, { recursive: true });
  const newKey = () => {
    execFileSync("rm", ["-f", join(root, "host"), join(root, "host.pub")]);
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", join(root, "host")]);
  };
  newKey();
  writeFileSync(
    join(bin, "ssh"),
    `#!/bin/sh
while [ "$1" != -- ]; do
  case "$1" in
    UserKnownHostsFile=*) known=$(printf %s "\${1#*=}" | tr -d '"') ;;
    HostKeyAlias=*) alias=\${1#*=} ;;
    StrictHostKeyChecking=*) strict=\${1#*=} ;;
  esac
  shift
done
shift 2
key="$alias $(cut -d' ' -f1,2 '${root}/host.pub')"
if [ "$strict" = accept-new ]; then echo "$key" >> "$known"
elif ! grep -q "^$alias " "$known" 2>/dev/null; then echo "No ED25519 host key is known for $alias and you have requested strict checking." >&2; exit 255
elif ! grep -qxF "$key" "$known"; then echo "@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @" >&2; exit 255
fi
HOME='${server}' exec sh -c "$*"
`,
    { mode: 0o755 },
  );
  const before = process.env.PATH;
  process.env.PATH = `${bin}:${before}`;
  cleanups.push(() => {
    process.env.PATH = before;
  });
  return { server, newKey };
}

test("a server is used only with the key its person looked at, and not when that changed", async () => {
  const { tools, root, gooko, store } = await setup("machines-ssh");
  const { server, newKey } = fakeSsh(root);
  const { machines } = gooko;
  const id = machines.addSsh(TEST_USER, { name: "Laptop", address: "me@builder" });
  const use = (command: string) => tools(TEST_MAIN, { id, name: "Laptop" })("machine_bash", { command });
  const keyShown = async (status: string) => {
    const check = await machines.checkSsh(TEST_USER, id);
    assert.ok(check.status === status && "fingerprints" in check, JSON.stringify(check));
    assert.match(check.fingerprints.join(), /^ED25519 SHA256:\S+$/);
    return check.fingerprints;
  };
  await assert.rejects(use("touch ran"), /an SSH key your person has trusted.*Nothing was done/s);
  const first = await keyShown("unknown_key");
  await assert.rejects(machines.trustSsh(TEST_USER, id, ["ED25519 SHA256:other"]), /not the one shown/);
  await machines.trustSsh(TEST_USER, id, first);
  assert.deepEqual(await machines.checkSsh(TEST_USER, id), { status: "ok" });
  assert.equal(await use("pwd"), server);

  newKey();
  machines.close();
  await assert.rejects(use("touch ran"), /an SSH key your person has trusted.*Nothing was done/s);
  const second = await keyShown("changed_key");
  assert.notDeepEqual(second, first);
  await assert.rejects(machines.trustSsh(TEST_USER, id, first), /not the one shown/);
  assert.equal(existsSync(join(server, "ran")), false);
  await machines.trustSsh(TEST_USER, id, second);
  assert.equal(await use("echo back"), "back");

  assert.throws(() => machines.addSsh(TEST_USER, { name: "laptop", address: "other" }), /already the name of another/);
  machines.addSsh(TEST_USER, { name: "Alice’s box", address: "box" });
  assert.throws(() => machines.addSsh(TEST_USER, { name: "alice's box", address: "other" }), /already the name of another/);
  assert.throws(() => machines.addSsh(TEST_USER, { name: "x", address: "-oProxyCommand=touch" }), /server address/);
  const bob = store.accounts.createMember("Bob");
  await assert.rejects(machines.checkSsh(bob.id, id), /already been removed/);
  await machines.removeSsh(TEST_USER, id);
  await assert.rejects(use("true"), /No machine is called/);
});
