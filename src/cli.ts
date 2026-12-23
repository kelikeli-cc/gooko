// `node src/cli.ts pair | members | devices | revoke <id> | doctor | update` — people, devices, health and self-update on
// the server machine; `gooko-server …` in the standalone package (scripts/gooko-server.sh).
//   pair     prints a short code with the address to type beside it, and a pairing link that carries both (each valid once,
//            10 minutes); `--user <id>` for a member.
//            A server that only this machine reaches by the settings is let onto the network where it may open by itself
//            (`networkOpening`, src/settings.ts; the running server notices within a few seconds); one kept there by
//            GOOKO_BIND is reported instead. `--url wss://…` makes a link for that address alone and opens nothing
//   listen   shows or sets where the server listens: local, one address, or all (src/standalone/cli.ts)
//   service  the standalone server's systemd service (src/standalone)
//   members  lists the people on this server
//   devices  lists paired devices
//   revoke   revokes a device; the server drops its connections within a few seconds
//   update [--check] [--force] [--by HH:MM] [--ref <commit> | --app <Gooko Server.app>]  updates the install and restarts the service (src/update)
//   auth status | login <provider> [--api-key] [--no-browser] | logout <provider> | link-pi | unlink-pi  model sign-ins (src/model-auth/cli.ts)
//   doctor [--json] [--export <file>]  read-only checks with what to do, and a diagnostics file to share (src/setup)
//   vault status | get | rotate-key  the saved secrets' vault (src/vault/cli.ts)
// Extra addresses for the link (a mesh VPN, a tunnel or a reverse proxy): settings.publicUrls or GOOKO_PUBLIC_URLS="wss://host.example.com:4801,wss://...".
import { join } from "node:path";
import { parseArgs } from "node:util";
import { filesCommand } from "./files/cli.ts";
import { envFileValue, gookoHome, prepareHome } from "./home.ts";
import { authCommand } from "./model-auth/cli.ts";
import { buildPairingLink, isLoopbackBind, normalizeServerUrl, pairingUrls } from "./pairing.ts";
import { pushCommand } from "./push/cli.ts";
import { cliCommand } from "./release.ts";
import { loadSettings, NETWORK_BIND, openForPairing, pinListenOnNetwork } from "./settings.ts";
import { doctorCommand } from "./setup/cli.ts";
import { shortAddress, spacedCode } from "./shared/pairing-text.ts";
import { listenCommand, serviceCommand, waysIn } from "./standalone/cli.ts";
import { Store } from "./store.ts";
import { ensureTlsIdentity } from "./tls.ts";
import { updateCommand } from "./update/cli.ts";
import { vaultCommand } from "./vault/cli.ts";

const home = gookoHome();
const [command, ...rest] = process.argv.slice(2);
// These never open the live database through Store. Before one does, a new home gets the setting the server would give it
// (src/settings.ts `pinListenOnNetwork`).
const opensStore = !["update", "auth", "vault", "files", "service", "listen", undefined].includes(command);
if (opensStore) {
  prepareHome(home);
  pinListenOnNetwork(home);
}
const store = opensStore ? new Store(join(home.root, "server", "app.sqlite")) : undefined;
const port = Number(process.env.GOOKO_PORT ?? 4801);
/** The service takes GOOKO_BIND from server/gooko.env, which a terminal does not load. */
const serviceEnv = (): NodeJS.ProcessEnv => {
  const bind = envFileValue(join(home.root, "server", "gooko.env"), "GOOKO_BIND");
  return process.env.GOOKO_BIND === undefined && bind !== undefined ? { ...process.env, GOOKO_BIND: bind } : process.env;
};

if (command === "update") {
  process.exitCode = await updateCommand(home, rest);
} else if (command === "auth") {
  process.exitCode = await authCommand(home, rest);
} else if (command === "vault") {
  process.exitCode = vaultCommand(home.root, rest);
} else if (command === "files") {
  process.exitCode = await filesCommand(home, rest);
} else if (command === "service") {
  process.exitCode = await serviceCommand(home, rest);
} else if (command === "listen") {
  process.exitCode = listenCommand(home, rest, serviceEnv());
} else if (!store) {
  usage();
  process.exitCode = 1;
} else if (command === "pair") {
  const { values } = parseArgs({ args: rest, options: { user: { type: "string" }, url: { type: "string" } } });
  const env = serviceEnv();
  // One address given for this link is how that device gets here (a tunnel): the server stays where it listens, also
  // when the address is mistyped.
  const given = values.url === undefined ? undefined : normalizeServerUrl(values.url);
  const listen = values.url === undefined ? openForPairing(home, env) : undefined;
  const urls = given ? [given] : listen ? pairingUrls(port, loadSettings(home, env).publicUrls, env, undefined, undefined, listen.address) : [];
  if (values.url !== undefined && !given) {
    console.error(`--url takes an address like wss://host.example.com:4801, not ${values.url}`);
    process.exitCode = 1;
  } else if (urls.length === 0 && listen && isLoopbackBind(listen.address)) {
    console.error(
      listen.source === "env"
        ? `This server only listens on this computer: GOOKO_BIND=${listen.address} is set (in ${join(home.root, "server", "gooko.env")} or the environment), so no other device can reach it.\nRemove GOOKO_BIND and restart the server, or add a remote access URL that reaches this computer (settings.publicUrls or GOOKO_PUBLIC_URLS).`
        : waysIn(port),
    );
    process.exitCode = 1;
  } else {
    const tls = ensureTlsIdentity(join(home.root, "server", "tls"));
    // `pair --user <id>`: a link for a member's device (`members` lists the ids).
    const code = store.createPairingCode(values.user ?? store.accounts.owner().id);
    const payload = { v: 1 as const, urls, fp: tls.fingerprint, code };
    const shortCode = store.accounts.createShortCode(code);
    console.error(
      `code ${spacedCode(shortCode)}\naddress ${urls.map(shortAddress).join("  or  ")}\n\nEnter both in Gooko on the other device, or use this link there:\n`,
    );
    console.log(buildPairingLink(payload));
    console.error(`\nEither works once, within 10 minutes. Certificate ${tls.fingerprint}`);
    if (listen?.turnedOn)
      console.error(
        `\nThe server listened on this computer only; it now listens on ${listen.address === NETWORK_BIND ? "the network" : listen.address} too (settings.json listenOnNetwork), within a few seconds if it is running.`,
      );
  }
} else if (command === "doctor") {
  process.exitCode = await doctorCommand(home, store, rest);
} else if (command === "members") {
  for (const u of store.accounts.listUsers()) console.log(`${u.id}  ${u.name}  ${u.role}  ${u.status}`);
} else if (command === "devices") {
  for (const d of store.listDevices()) {
    console.log(
      `${d.id}  ${d.name}  ${d.userId}  paired ${new Date(d.createdAt).toISOString()}  seen ${d.lastSeenAt ? new Date(d.lastSeenAt).toISOString() : "-"}${d.revokedAt ? "  REVOKED" : ""}`,
    );
  }
} else if (command === "push") {
  process.exitCode = await pushCommand(home, store, rest);
} else if (command === "revoke" && rest[0]) {
  const revoked = store.revokeDevice(rest[0]);
  if (revoked) store.push.delete(rest[0]);
  console.log(revoked ? `revoked ${rest[0]}` : `no active device ${rest[0]}`);
} else {
  usage();
}

function usage(): void {
  console.error(
    `usage: ${cliCommand()} pair [--user <id>] [--url <wss://…>] | listen [local|<address>|all] | members | devices | revoke <id> | push <status|setup|test> | doctor [--json] [--export <file>] | update [--check] [--force] [--by HH:MM] [--ref <commit | tag> | --app <Gooko Server.app>] | auth <status|login|logout|link-pi|unlink-pi> | vault <status|get|rotate-key> | files <verify|gc|status> | service <install|uninstall|restart|status|logs>`,
  );
  process.exitCode = 1;
}
