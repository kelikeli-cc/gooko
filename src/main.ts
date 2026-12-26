// `node src/main.ts` — the Gooko server: the app database, the conversation host and the client API (wss, paired
// devices). Runs under launchd (scripts/launchd.sh, or the app's service) or, as its own package on a machine without
// the app, under systemd (src/standalone). Pair a device with `node src/cli.ts pair` (`gooko-server pair`).
// Projects are ~/.gooko/projects/<id>/project.json (src/projects.ts); each person's things are ~/.gooko/users/<id>/
// (src/people.ts, docs/multi-user.md).
// Settings (default model, branch prefix, worktree root) are ~/.gooko/settings.json (src/settings.ts).
// Env: GOOKO_BIND (instead of the settings' listenOnNetwork and listenOn: 0.0.0.0, 127.0.0.1 or one address), GOOKO_PORT (default 4801),
//      GOOKO_MODEL (overrides the settings' model), GOOKO_IDLE_MINUTES (default 30),
//      GOOKO_MAX_PROCESSES (default 8), GOOKO_MAX_RUNNING_SESSIONS (per person, default 3),
//      GOOKO_VAULT_KEY / GOOKO_VAULT_KEY_FILE (the saved secrets' master key instead of the Keychain: src/vault).

import { randomBytes } from "node:crypto";
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { join } from "node:path";
import { clearCompileCache } from "./agent/compile-cache.ts";
import { findCuaDriverBinary } from "./computer-control.ts";
import { ConversationHost } from "./conversations.ts";
import { CuaDaemonKeeper, ensureCuaDaemon } from "./cua-daemon.ts";
import { askDriverApp, CuaSetup, canAskDriverApp, driverAddedByHand, installCuaDriver } from "./cua-setup.ts";
import { ensurePersonGooko } from "./gooko/person.ts";
import { Gooko } from "./gooko.ts";
import { gookoHome, hostProxy, isDefaultHome, prepareHome, withoutPassword } from "./home.ts";
import { acquireLock } from "./lock.ts";
import { loginShellPath } from "./login-path.ts";
import { removeLocalCredential, writeLocalCredential } from "./pairing.ts";
import { runningRelease } from "./release.ts";
import { startServer } from "./server.ts";
import { listenAddress, loadSettings, openForPairing, pinListenOnNetwork, saveSettings } from "./settings.ts";
import { Store } from "./store.ts";
import { ensureTlsIdentity } from "./tls.ts";
import { createUpdateControl, detectService, writeServiceInfo } from "./update/control.ts";
import { ensureUpdateDirs, markInterrupted, updatePaths } from "./update/report.ts";
import { putBackupBack } from "./update/rollback-db.ts";
import { createUpdateService, setUpdateService } from "./update/service.ts";
import { writeSecretGet } from "./vault/helper.ts";
import { takeVaultKeyFromEnv } from "./vault/master-key.ts";
import { SecretVaults } from "./vault/vaults.ts";

// A service manager gives the server a fixed PATH: the person's tools are on their login shell's, read before anything
// else is spawned (src/login-path.ts).
if (detectService().manager !== "none") process.env.PATH = await loginShellPath(process.env.PATH ?? "");
const home = gookoHome();
prepareHome(home);
const serverDir = join(home.root, "server");
acquireLock(join(serverDir, "server.lock"));
// Before the database exists: a home that does not say otherwise listens on this computer alone (src/settings.ts).
if (pinListenOnNetwork(home) && process.env.GOOKO_BIND === undefined)
  console.error(
    `${new Date().toISOString()} the server now listens on this computer alone: to let your other devices in again, turn on "Allow other devices to connect" in Settings`,
  );
clearCompileCache(home.root);
const updateFiles = updatePaths(serverDir);
ensureUpdateDirs(updateFiles);
for (const report of markInterrupted(updateFiles)) console.error(`${new Date().toISOString()} update ${report.id} was interrupted: ${report.error}`);
const database = join(serverDir, "app.sqlite");
const newerKept = putBackupBack(updateFiles, database);
if (newerKept) console.error(`${new Date().toISOString()} rolled back: the database is the update's backup again; the newer one is kept at ${newerKept}`);
const store = new Store(database);
// The updater's boot smoke test (src/update/system.ts): this server runs on a copy of the state and must only prove
// that it starts, so it never starts a Pi child, a routine or a PR check.
const smoke = process.env.GOOKO_SMOKE === "1";
const numberEnv = (name: string, fallback: number) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : fallback);
const maxRunningSessions = numberEnv("GOOKO_MAX_RUNNING_SESSIONS", 3);
takeVaultKeyFromEnv();
const secrets = new SecretVaults(home, store);
writeSecretGet(home.root);
const host = new ConversationHost(home, store, {
  model: loadSettings(home).model,
  idleMs: numberEnv("GOOKO_IDLE_MINUTES", 30) * 60_000,
  longTermIdleMs: numberEnv("GOOKO_LONG_TERM_IDLE_MINUTES", 65) * 60_000,
  maxProcesses: numberEnv("GOOKO_MAX_PROCESSES", 8),
  maxRunningSessions,
});
// The live install only: a smoke test or a throwaway home (a spike) must not restart the Mac's driver, nor install one.
const live = !smoke && process.platform === "darwin" && isDefaultHome(home);
const cuaDaemon = live ? new CuaDaemonKeeper((bin) => ensureCuaDaemon(serverDir, bin)) : undefined;
// The driver's own processes send its maker usage counts unless told not to.
process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED ??= "0";
const cuaApp = live
  ? new CuaSetup({ install: installCuaDriver, ask: askDriverApp, canAsk: canAskDriverApp, addedByHand: driverAddedByHand, proxy: () => hostProxy(home) })
  : undefined;
const driver = { daemon: cuaDaemon, app: cuaApp };
const gooko = new Gooko(home, store, host, { maxRunningSessions, secrets, driver, ...(smoke ? { scheduler: false, autoGreet: false } : {}) });
const setHold = (on: boolean) => {
  host.beginDrain(on);
  gooko.setHold(on);
};
if (smoke) setHold(true);
const release = runningRelease();
const updateControl = createUpdateControl({
  paths: updateFiles,
  release,
  inFlight: () => [
    ...host
      .list()
      .filter((c) => c.running || host.isBusy(c.id))
      .map((c) => `${c.title || c.id} (${c.id})`),
    ...gooko.inFlight(),
  ],
  setHold,
});
const cuaBin = findCuaDriverBinary();
if (cuaBin) await cuaDaemon?.ready(cuaBin);
const tls = ensureTlsIdentity(join(serverDir, "tls"));
let localSecret: string | undefined = randomBytes(32).toString("hex");

const pkgVersion: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "0.0.0";
const port = Number(process.env.GOOKO_PORT ?? 4801);
const bind = listenAddress(home).address;
const updates = smoke
  ? undefined
  : createUpdateService({
      home,
      paths: updateFiles,
      release,
      attention: store.attention,
      note: (conversation, subject, text) => {
        if (!store.conversation(conversation)) return;
        store.addNote(conversation, text, subject, "info");
        host.notifyNotesChanged(conversation);
      },
    });
setUpdateService(updates);
const server = await startServer({
  homeRoot: home.root,
  ensurePerson: (userId) => ensurePersonGooko(home, store, host, userId),
  host,
  gooko,
  store,
  tls,
  port,
  bind,
  listen: {
    wanted: () => listenAddress(home),
    openForPairing: () => openForPairing(home),
    setOnNetwork: (on) => saveSettings(home, { listenOnNetwork: on }),
  },
  localSecret: () => localSecret,
  publicUrls: () => loadSettings(home).publicUrls,
  // One with a user and password is not passed on (the app has no way to give them): the app takes the system's.
  hostProxy: () => {
    const url = hostProxy(home);
    return url && withoutPassword(url) === url.replace(/\/$/, "") ? withoutPassword(url) : undefined;
  },
  updateControl: (op, body) => updateControl.handle(op, body),
  ...(updates ? { updates } : {}),
});
// Right behind the listen, before anything awaits: the host's own app reads this file once its socket is open and
// shows the secret in its `hello`, so no connection may be answered while the file still holds an earlier run's.
writeLocalCredential(serverDir, { port, fp: tls.fingerprint, secret: localSecret });
gooko.setOnlineDevicesProvider(
  () => server.onlineDevices(),
  (id) => server.disconnectDevice(id),
  (id, name) => server.renameDevice(id, name),
  {
    devicesForUser: (userId) => server.devicesForUser(userId),
    notifyDesktop: (deviceId, notification) => server.notifyDesktop(deviceId, notification),
  },
);
if (!smoke) {
  const service = detectService(process.env, undefined, release.mode);
  writeServiceInfo(serverDir, service);
}
// How the run that restarted this server ended, for the conversation that asked.
updates?.deliverNotices();
console.log(
  `${new Date().toISOString()} Gooko v${pkgVersion} server on wss://${bind}:${port} (${listenAddress(home).source === "env" ? "GOOKO_BIND" : "listenOnNetwork"}), certificate SHA-256 ${tls.fingerprint}`,
);
// A change of listenOnNetwork from anywhere (`node src/cli.ts pair`, an edit by hand; Settings applies its own at once)
// moves the listener within a few seconds.
const settingsFile = join(home.root, "settings.json");
watchFile(settingsFile, { interval: 2000, persistent: false }, () => {
  server.applyListen().catch((error: unknown) => console.error(`${new Date().toISOString()} listen:`, error));
});

// A bug in one handler must not take the server (and every running turn) down.
process.on("unhandledRejection", (reason) => console.error(`${new Date().toISOString()} unhandled rejection:`, reason));

// Graceful drain: refuse new commands, let running turns settle and be stored, then close every connection. (Closing
// Pi's stdin alone would abort the turns.) Clients stay connected meanwhile and see the turns finish.
let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${new Date().toISOString()} ${signal}: draining`);
    // Invalidate in-memory local secret first, then delete local.json so no local pairing succeeds while draining.
    localSecret = undefined;
    removeLocalCredential(serverDir);
    // One budget for the whole shutdown, inside launchd's ExitTimeOut (180 s, scripts/launchd.sh): no new commands
    // from now, setups 15 s, running turns the rest of 150 s, then each Pi gets its stop grace.
    const deadline = Date.now() + 150_000;
    updateControl.dispose();
    host.beginDrain();
    await gooko.stop(15_000);
    await host.drainAll(Math.max(10_000, deadline - Date.now()));
    await gooko.dispose();
    updates?.dispose();
    unwatchFile(settingsFile);
    await server.close();
    store.close();
    process.exit(0);
  });
}
