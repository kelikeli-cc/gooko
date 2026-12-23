// `gooko-server service …` and `gooko-server listen …`: the standalone server on its own machine (docs/server.md).
import { spawnSync } from "node:child_process";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import type { GookoHome } from "../home.ts";
import { isAnyBind, isLoopbackBind, normalizeIp } from "../pairing.ts";
import { cliCommand } from "../release.ts";
import { LOOPBACK_BIND, listenAddress, NETWORK_BIND, saveSettings } from "../settings.ts";
import { servicePaths, systemdService } from "./systemd.ts";

export async function serviceCommand(home: GookoHome, args: readonly string[]): Promise<number> {
  const [action, ...rest] = args;
  const service = systemdService({ home });
  try {
    if (action === "install") {
      await service.install();
      console.log(`
Next:
  ${cliCommand()} auth login <provider>   sign in to a model (or do it in the app)
  ${cliCommand()} pair                    a link that connects your Mac or iPhone`);
    } else if (action === "uninstall") service.uninstall();
    else if (action === "restart") service.restart();
    else if (action === "status") {
      const { status, output } = service.status();
      console.log(output);
      return status ?? 1;
    } else if (action === "logs") {
      const lines = /^\d+$/.test(rest[0] ?? "") ? rest[0]! : "50";
      return spawnSync("tail", ["-n", lines, ...(rest.includes("-f") ? ["-f"] : []), servicePaths(home).log], { stdio: "inherit" }).status ?? 1;
    } else {
      console.error(`usage: ${cliCommand()} service install | uninstall | restart | status | logs [<lines>] [-f]`);
      return 1;
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const describe = (address: string) =>
  isAnyBind(address) ? "every address of this machine" : isLoopbackBind(address) ? "this machine only" : `${address} and this machine`;

/** How another device can be let in, for a server that has no address it may open by itself (`networkOpening`). */
export function waysIn(port: number): string {
  // Another port than the server's own on the other device, which may run a Gooko itself.
  const near = port < 10_000 ? port + 10_000 : port - 10_000;
  return `This server listens on this machine only, and has no mesh VPN address (Tailscale and the like) to open. Choose how your devices reach it:
  ${cliCommand()} listen <address>   one address of this machine, such as its private network's
  ${cliCommand()} listen all         every address: the public internet too, if this machine is on it
  ${cliCommand()} pair --url wss://127.0.0.1:${near}
      through an SSH tunnel, opened on the other device: ssh -N -L ${near}:127.0.0.1:${port} <this machine>`;
}

export function listenCommand(home: GookoHome, args: readonly string[], env: NodeJS.ProcessEnv = process.env): number {
  const [where] = args;
  const now = listenAddress(home, env);
  if (where === undefined) {
    console.log(`${now.address}  (${describe(now.address)}${now.source === "env" ? "; GOOKO_BIND" : ""})`);
    return 0;
  }
  if (now.source === "env") {
    console.error(`GOOKO_BIND=${now.address} decides where the server listens; remove it (server/gooko.env) and restart the server`);
    return 1;
  }
  const address = where === "local" ? LOOPBACK_BIND : where === "all" ? NETWORK_BIND : where;
  if (isIP(address) === 0) {
    console.error(`usage: ${cliCommand()} listen [local | <IP address of this machine> | all]`);
    return 1;
  }
  const local = isLoopbackBind(address);
  const here = Object.values(networkInterfaces()).some((list) => list?.some((nic) => normalizeIp(nic.address) === address));
  if (!local && !isAnyBind(address) && !here) {
    console.error(`${address} is not an address of this machine`);
    return 1;
  }
  saveSettings(home, { listenOnNetwork: !local, listenOn: local ? undefined : address });
  console.log(`listening on ${address}: ${describe(address)} (a running server follows within a few seconds)`);
  return 0;
}
