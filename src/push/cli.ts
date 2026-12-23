// CLI subcommands for direct APNs push management (`node src/cli.ts push status|setup|test`).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { GookoHome } from "../home.ts";
import { acquireLock } from "../lock.ts";
import { cliCommand } from "../release.ts";
import type { Store } from "../store.ts";
import { SecretVaults } from "../vault/vaults.ts";
import { PushService } from "./service.ts";

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function pushCommand(home: GookoHome, store: Store, args: readonly string[]): Promise<number> {
  const [sub, ...rest] = args;
  const vaults = new SecretVaults(home, store);
  const push = new PushService({
    home,
    store,
    serverVault: vaults.server(),
    presence: { devicesForUser: () => [] },
    disabled: false,
  });
  try {
    if (sub === "status") {
      const cfg = push.configView(true);
      console.log("APNs direct config:", JSON.stringify(cfg, null, 2));
      for (const user of store.accounts.listUsers()) {
        const regs = store.push.activeForUser(user.id);
        for (const r of regs) {
          console.log(
            `  device=${r.deviceId} user=${user.name} (${user.id}) mode=${r.mode} env=${r.environment} topic=${r.topic} kv=${r.keyVersion} failures=${r.consecutiveFailures}${r.lastError ? ` error=${r.lastError}` : ""}`,
          );
        }
      }
      return 0;
    }
    if (sub === "setup") {
      let values: { "key-id"?: string; "team-id"?: string; topic?: string; "key-file"?: string };
      try {
        values = parseArgs({
          args: rest,
          options: {
            "key-id": { type: "string" },
            "team-id": { type: "string" },
            topic: { type: "string" },
            "key-file": { type: "string" },
          },
        }).values;
      } catch (error) {
        console.error(`push: ${errMsg(error)}`);
        return 64;
      }
      if (!values["key-id"] || !values["team-id"] || !values.topic) {
        console.error(`usage: ${cliCommand()} push setup --key-id <10-char> --team-id <10-char> --topic <bundle-id> [--key-file <path.p8>]`);
        return 64;
      }
      try {
        acquireLock(join(home.root, "server", "server.lock"));
      } catch (error) {
        console.error(`push: ${errMsg(error)}; stop the server first or configure APNs via save_push_config`);
        return 1;
      }
      try {
        const privateKeyPem = values["key-file"] ? readFileSync(values["key-file"], "utf8") : undefined;
        const saved = push.configureDirectApns({
          keyId: values["key-id"],
          teamId: values["team-id"],
          defaultTopic: values.topic,
          ...(privateKeyPem !== undefined ? { privateKeyPem } : {}),
        });
        console.log("Saved APNs config:", JSON.stringify(saved, null, 2));
        return 0;
      } catch (error) {
        console.error(`push: ${errMsg(error)}`);
        return 1;
      }
    }
    if (sub === "test") {
      let values: { user?: string; device?: string };
      try {
        values = parseArgs({
          args: rest,
          options: {
            user: { type: "string" },
            device: { type: "string" },
          },
        }).values;
      } catch (error) {
        console.error(`push: ${errMsg(error)}`);
        return 64;
      }
      try {
        const userId = values.user ?? store.accounts.owner().id;
        const result = await push.sendTest(userId, values.device);
        console.log(`sent=${result.sent}${result.errors.length ? ` errors=${result.errors.join("; ")}` : ""}`);
        return result.sent > 0 ? 0 : 1;
      } catch (error) {
        console.error(`push: ${errMsg(error)}`);
        return 1;
      }
    }
    console.error(
      `usage: ${cliCommand()} push status | setup --key-id <id> --team-id <id> --topic <bundle-id> [--key-file <path.p8>] | test [--user <id>] [--device <id>]`,
    );
    return 64;
  } finally {
    push.close();
    vaults.dispose();
  }
}
