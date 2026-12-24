// A person's agents at work on another computer of theirs: a real server, the desktop app's end of the connection and
// pi-env's daemon behind it. "The other computer" is a home folder of its own here, which its commands and paths start in.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import type { IpcRegistrar } from "../apps/desktop/electron/ipc-main.ts";
import { createMachineAccess, type MachineAccess, piEnvDaemon } from "../apps/desktop/electron/machine-access.ts";
import type { WindowState } from "../apps/desktop/electron/window-state.ts";
import type { HostCall, JsonWrap } from "../extensions/host.ts";
import { createMachineTools } from "../extensions/machine-tools.ts";
import { ConversationHost } from "../src/conversations.ts";
import { ensurePersonGooko } from "../src/gooko/person.ts";
import { Gooko } from "../src/gooko.ts";
import { handleMachineDialog } from "../src/machines/dialog.ts";
import { startServer } from "../src/server.ts";
import { loadPersonSettings } from "../src/settings.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, within } from "./helpers.ts";

const DAEMON = piEnvDaemon({ isPackaged: false, getAppPath: () => resolve(import.meta.dirname, "../apps/desktop") });
const cleanups: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });

async function until(holds: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!holds()) {
    if (Date.now() > end) assert.fail(`never: ${what}`);
    await sleep(20);
  }
}

type Result = { readonly content: readonly { readonly type: string; readonly text?: string }[] };
const textOf = (result: Result) => result.content.map((part) => part.text ?? "").join("");

/** A server with its owner's Gooko, and the owner's laptop paired with it. */
async function setup(name: string) {
  const root = scratch(name);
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
  const app = (device: { readonly deviceId: string; readonly token: string }, options: { readonly isHere?: boolean } = {}) => {
    const there = join(root, `home-${device.deviceId}`);
    mkdirSync(there, { recursive: true });
    let saved: WindowState["machine"];
    let ask: ((event: never, on?: unknown) => Promise<MachineAccess>) | undefined;
    const ipcMain = { handle: (_channel: string, listener: never) => (ask = listener), on: () => undefined } as unknown as IpcRegistrar;
    const access = createMachineAccess({
      ipcMain,
      trusted: () => true,
      daemon: () => DAEMON,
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
  const tools = (conversation = TEST_MAIN) => {
    const row = store.conversation(conversation)!;
    const call = (async (method: string, payload: unknown, signal?: AbortSignal) =>
      await handleMachineDialog(gooko, row, method, payload as Record<string, unknown>, signal ?? new AbortController().signal)) as HostCall;
    const json: JsonWrap = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }], details: undefined });
    const made = createMachineTools(call, json, ["Laptop"]);
    return async (tool: (typeof made)[number]["name"], params: object, signal?: AbortSignal): Promise<string> => {
      const one = made.find(({ name }) => name === tool)!;
      return textOf(await one.execute("call", { machine: "Laptop", ...params } as never, signal, undefined, { cwd: root, model: undefined } as never));
    };
  };
  const pair = (called: string) => {
    const { device, token } = store.registerDevice(called);
    return { deviceId: device.id, token };
  };
  const laptop = pair("Laptop");
  return { root, home, store, host, gooko, server, app, online, tools, pair, laptop, renewed, url };
}

test("a computer is only the agents' once its own switch is on, and no longer once it is off", async () => {
  const { app, online, tools, laptop, renewed, home } = await setup("machines-switch");
  const laptopApp = app(laptop);
  laptopApp.access.reachable();
  assert.deepEqual(await laptopApp.turn(), { available: true, on: false });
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
  const { app, online, tools, laptop, root, gooko } = await setup("machines-offline");
  const laptopApp = app(laptop);
  await laptopApp.turn(true);
  await until(() => online().length === 1, "the laptop is online");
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
  const { app, online, tools, laptop } = await setup("machines-stop");
  const { there, turn } = app(laptop);
  await turn(true);
  await until(() => online().length === 1, "the laptop is online");
  const use = tools();
  const stop = new AbortController();
  const stopped = use("machine_bash", { command: "echo $$ > pid; sleep 60; echo late > late" }, stop.signal);
  await until(() => existsSync(join(there, "pid")) && readFileSync(join(there, "pid"), "utf8") !== "", "the command runs");
  const pid = Number(readFileSync(join(there, "pid"), "utf8"));
  stop.abort();
  await assert.rejects(within(stopped, 5_000, "the stopped call"));
  await until(() => !alive(pid), "the command is gone there");

  await assert.rejects(use("machine_bash", { command: "echo before; sleep 60", timeout: 1 }), /before\n\nStopped: it ran into its time limit/);
  await assert.rejects(use("machine_bash", { command: "echo no >&2; exit 3" }), /no\n\nCommand exited with code 3/);
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("a long output comes cut, with all of it in a file there", async () => {
  const { app, online, tools, laptop } = await setup("machines-output");
  const { turn } = app(laptop);
  await turn(true);
  await until(() => online().length === 1, "the laptop is online");
  const said = await tools()("machine_bash", { command: "seq 1 200000" });
  assert.match(said, /\n200000\n/);
  assert.ok(said.length < 60_000, `${said.length} characters`);
  const file = /Full output on Laptop: (\S+)\]/.exec(said)?.[1];
  assert.ok(file, said.slice(-300));
  assert.equal(readFileSync(file, "utf8").split("\n").length, 200_001);
});

test("files there are read, written and edited as the local tools do it", async () => {
  const { app, online, tools, laptop } = await setup("machines-files");
  const { there, turn } = app(laptop);
  await turn(true);
  await until(() => online().length === 1, "the laptop is online");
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
  const { app, online, tools, laptop, root } = await setup("machines-copy");
  const { there, turn } = app(laptop);
  await turn(true);
  await until(() => online().length === 1, "the laptop is online");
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

test("a computer is its person's alone: another member neither sees nor uses it", async () => {
  const { app, online, tools, laptop, store, gooko, home, host } = await setup("machines-people");
  await app(laptop).turn(true);
  await until(() => online().length === 1, "the laptop is online");
  const bob = store.accounts.createMember("Bob");
  const code = store.accounts.redeemPairingCode(store.accounts.createPairingCode(bob.id), "Bob's phone");
  assert.ok(code.ok);
  ensurePersonGooko(home, store, host, bob.id);
  const bobs = store.listConversations().find((row) => row.userId === bob.id && row.kind === "main")!;
  assert.deepEqual(gooko.machines.list(bob.id), []);
  await assert.rejects(tools(bobs.id)("machine_bash", { command: "true" }), /No machine is called "Laptop".*none/s);
  await assert.rejects(gooko.machines.removeSsh(bob.id, "any"), /no longer there/);
});

test("a device that is removed loses its connection, and what runs there ends", async () => {
  const { app, online, tools, laptop, store } = await setup("machines-revoked");
  const { there, turn } = app(laptop);
  await turn(true);
  await until(() => online().length === 1, "the laptop is online");
  const running = tools()("machine_bash", { command: "echo $$ > pid; sleep 60" });
  await until(() => existsSync(join(there, "pid")) && readFileSync(join(there, "pid"), "utf8") !== "", "the command runs");
  const pid = Number(readFileSync(join(there, "pid"), "utf8"));
  store.revokeDevice(laptop.deviceId);
  await assert.rejects(tools()("machine_bash", { command: "true" }), /No machine is called/);
  await assert.rejects(within(running, 5_000, "the cut command"), /Nobody knows/);
  await until(() => !alive(pid), "the command is gone there");
});

test("the switch holds for one pairing, and there is none on the computer Gooko runs on", async () => {
  const { app, online, laptop, pair } = await setup("machines-pairing");
  const laptopApp = app(laptop);
  await laptopApp.turn(true);
  await until(() => online().length === 1, "the laptop is online");
  const next = pair("Laptop");
  laptopApp.access.paired({ ...laptopApp.pairing, deviceId: next.deviceId, token: next.token });
  laptopApp.access.reachable();
  assert.deepEqual([await laptopApp.turn(), laptopApp.saved()], [{ available: true, on: false }, undefined]);
  await until(() => online().length === 0, "the old connection is gone");

  const same = app(pair("Server"), { isHere: true });
  assert.deepEqual(await same.turn(true), { available: false, on: false });
});

test("a connection that shows no token of a device gets nowhere", async () => {
  const { url, online } = await setup("machines-stranger");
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
  const { gooko, root, tools, store } = await setup("machines-ssh");
  const { server, newKey } = fakeSsh(root);
  const { machines } = gooko;
  const id = machines.addSsh(TEST_USER, { name: "Laptop", address: "me@builder" });
  const use = (command: string) => tools()("machine_bash", { command });
  const keyShown = async (status: string) => {
    const check = await machines.checkSsh(TEST_USER, id);
    assert.ok(check.status === status && "fingerprints" in check, JSON.stringify(check));
    assert.match(check.fingerprints.join(), /^ED25519 SHA256:\S+$/);
    return check.fingerprints;
  };
  await assert.rejects(use("touch ran"), /an SSH key your person has trusted.*Nothing was done/s);
  const first = await keyShown("unknown_key");
  await assert.rejects(machines.trustSsh(TEST_USER, id, ["ED25519 SHA256:other"]), /again first/);
  await machines.trustSsh(TEST_USER, id, first);
  assert.deepEqual(await machines.checkSsh(TEST_USER, id), { status: "ok", platform: process.platform });
  assert.equal(await use("pwd"), server);

  newKey();
  machines.close();
  await assert.rejects(use("touch ran"), /an SSH key your person has trusted.*Nothing was done/s);
  const second = await keyShown("changed_key");
  assert.notDeepEqual(second, first);
  await assert.rejects(machines.trustSsh(TEST_USER, id, first), /again first/);
  assert.equal(existsSync(join(server, "ran")), false);
  await machines.trustSsh(TEST_USER, id, second);
  assert.equal(await use("echo back"), "back");

  assert.throws(() => machines.addSsh(TEST_USER, { name: "laptop", address: "other" }), /already a computer/);
  machines.addSsh(TEST_USER, { name: "Alice’s box", address: "box" });
  assert.throws(() => machines.addSsh(TEST_USER, { name: "alice's box", address: "other" }), /already a computer/);
  assert.throws(() => machines.addSsh(TEST_USER, { name: "x", address: "-oProxyCommand=touch" }), /Enter a host/);
  const bob = store.accounts.createMember("Bob");
  await assert.rejects(machines.checkSsh(bob.id, id), /no longer there/);
  await machines.removeSsh(TEST_USER, id);
  await assert.rejects(use("true"), /No machine is called/);
});
