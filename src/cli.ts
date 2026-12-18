// `node src/cli.ts pair | members | devices | revoke <id> | doctor | update` — people, devices, health and self-update on the server machine.
//   pair     prints a pairing link (addresses, certificate fingerprint, one-time code valid 10 minutes); `--user <id>` for a member
//   members  lists the people on this server
//   devices  lists paired devices
//   revoke   revokes a device; the server drops its connections within a few seconds
//   update [--check] [--force] [--by HH:MM] [--ref <commit> | --app <Gooko Server.app>]  updates the install and restarts the service (src/update)
//   auth status | login <provider> [--api-key] [--no-browser] | logout <provider> | link-pi | unlink-pi  model sign-ins (src/model-auth/cli.ts)
//   doctor [--json] [--export <file>]  read-only checks with what to do, and a diagnostics file to share (src/setup)
//   vault status | get | rotate-key  the saved secrets' vault (src/vault/cli.ts)
// Extra addresses for the link (Headscale, Surge...): settings.publicUrls or GOOKO_PUBLIC_URLS="wss://100.64.0.3:4801,wss://...".
import { join } from "node:path";
import { parseArgs } from "node:util";
import { filesCommand } from "./files/cli.ts";
import { gookoHome } from "./home.ts";
import { authCommand } from "./model-auth/cli.ts";
import { buildPairingLink, pairingUrls } from "./pairing.ts";
import { pushCommand } from "./push/cli.ts";
import { loadSettings } from "./settings.ts";
import { doctorCommand } from "./setup/cli.ts";
import { Store } from "./store.ts";
import { ensureTlsIdentity } from "./tls.ts";
import { updateCommand } from "./update/cli.ts";
import { vaultCommand } from "./vault/cli.ts";

const home = gookoHome();
const [command, ...rest] = process.argv.slice(2);
// `update`, `auth`, `vault`, and `files` never open the live database through Store.
const store =
  command === "update" || command === "auth" || command === "vault" || command === "files" ? undefined : new Store(join(home.root, "server", "app.sqlite"));
const port = Number(process.env.GOOKO_PORT ?? 4801);

if (command === "update") {
  process.exitCode = await updateCommand(home, rest);
} else if (command === "auth") {
  process.exitCode = await authCommand(home, rest);
} else if (command === "vault") {
  process.exitCode = vaultCommand(home.root, rest);
} else if (command === "files") {
  process.exitCode = await filesCommand(home, rest);
} else if (!store) {
  process.exitCode = 1;
} else if (command === "pair") {
  const { values } = parseArgs({ args: rest, options: { user: { type: "string" } } });
  const tls = ensureTlsIdentity(join(home.root, "server", "tls"));
  // `pair --user <id>`: a link for a member's device (`node src/cli.ts members` lists the ids).
  const code = store.createPairingCode(values.user ?? store.accounts.owner().id);
  const urls = pairingUrls(port, loadSettings(home).publicUrls);
  const payload = { v: 1 as const, urls, fp: tls.fingerprint, code };
  console.log(buildPairingLink(payload));
  console.error(`\ncode ${code} (10 minutes, once)\naddresses ${payload.urls.join(" ")}\ncertificate ${tls.fingerprint}`);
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
  console.error(
    "usage: node src/cli.ts pair [--user <id>] | members | devices | revoke <id> | push <status|setup|test> | doctor [--json] [--export <file>] | update [--check] [--force] [--by HH:MM] [--ref <commit> | --app <Gooko Server.app>] | auth <status|login|logout|link-pi|unlink-pi> | vault <status|get|rotate-key> | files <verify|gc|status>",
  );
  process.exitCode = 1;
}
