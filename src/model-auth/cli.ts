// `node src/cli.ts auth …` — model sign-ins from a terminal on the server machine (the app has the same in Settings →
// Models). `login` and `logout` are Pi's own commands run on Gooko's Pi directory (and through the proxy, if one is set).
import { spawn } from "node:child_process";
import type { GookoHome } from "../home.ts";
import { PI_CLI_ENTRY } from "../pi-cli.ts";
import { cliCommand } from "../release.ts";
import { runWorker, workerEnv } from "./manager.ts";
import { hostPiAuth, linkPiAuth, piLinkState, repairPiLink, unlinkPiAuth } from "./pi-link.ts";
import type { PiLinkState } from "./types.ts";

const USAGE = `usage: ${cliCommand()} auth status
       ${cliCommand()} auth login <provider> [--api-key] [--no-browser]
       ${cliCommand()} auth logout <provider>
       ${cliCommand()} auth link-pi | unlink-pi   use (or stop using) this computer's own Pi sign-ins`;

const pi = (home: GookoHome, args: readonly string[]) =>
  new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [PI_CLI_ENTRY, ...args], { env: workerEnv(home), stdio: "inherit" });
    child.on("close", (code) => resolve(code ?? 1));
    child.on("error", (error) => {
      console.error(error.message);
      resolve(1);
    });
  });

const linkLine = (link: PiLinkState) =>
  link.dangling
    ? `this computer's Pi sign-ins: linked, but ${hostPiAuth()} is gone (run \`auth unlink-pi\`, then sign in)`
    : link.linked
      ? `this computer's Pi sign-ins: in use (${hostPiAuth()})`
      : link.available
        ? "this computer's Pi sign-ins: available, not in use (`auth link-pi` uses them)"
        : undefined;

export async function authCommand(home: GookoHome, args: readonly string[]): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === "login" && rest[0] && !rest[0].startsWith("-")) {
    if (await repairPiLink(home)) console.log(`${hostPiAuth()} is gone: Gooko went back to its own sign-ins.`);
    const code = await pi(home, ["auth", "login", ...rest]);
    if (code === 0) console.log("Running conversations use it once they restart (they do when idle; or restart the Gooko service).");
    return code;
  }
  if (sub === "logout" && rest[0] && !rest[0].startsWith("-")) return pi(home, ["auth", "logout", rest[0]]);
  if (sub === "status") {
    const output = await runWorker(home, ["list"]);
    if (output.t !== "providers") {
      console.error(output.t === "error" ? output.message : "no answer");
      return 1;
    }
    const configured = output.providers.filter((p) => p.configured);
    for (const p of configured) {
      const how = p.stored === "oauth" ? "signed in" : p.stored === "api_key" ? "API key" : `${p.source ?? "configured"}${p.label ? ` (${p.label})` : ""}`;
      console.log(`${p.id.padEnd(24)} ${p.name.padEnd(28)} ${how}`);
    }
    if (!configured.length) console.log(`No model provider is signed in. ${cliCommand()} auth login <provider>; providers:`);
    if (!configured.length) console.log(output.providers.map((p) => p.id).join(", "));
    const line = linkLine(piLinkState(home));
    if (line) console.log(line);
    return 0;
  }
  if (sub === "link-pi" || sub === "unlink-pi") {
    try {
      const state = await (sub === "link-pi" ? linkPiAuth(home) : unlinkPiAuth(home));
      console.log(linkLine(state) ?? "this computer's Pi sign-ins: not in use");
      return 0;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  console.error(USAGE);
  return 1;
}
