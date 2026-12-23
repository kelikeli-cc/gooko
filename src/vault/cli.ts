// `node src/cli.ts vault status | get | rotate-key`: the saved-secrets vault on this machine (src/vault). `get` is
// also what `server/bin/secret-get` runs for Pi's MCP servers (src/vault/helper.ts).
//   status [--json]                                   where the key is, what each person has sealed
//   get --user <id> --name <NAME> [--prefix <p>]      prints one value (prefixed, no newline); read-only, no database
//   rotate-key                                        seals everything with a new Keychain key; server stopped
import { join } from "node:path";
import { parseArgs } from "node:util";
import { acquireLock } from "../lock.ts";
import { cliCommand } from "../release.ts";
import { keyIdOf, open, openServer, personKey, seal, sealServer, serverKey } from "./crypto.ts";
import { readVaultFile, VaultKey, vaultFiles, writeVaultFile } from "./envelope.ts";
import { vaultGet } from "./get.ts";
import { type MasterKeyStore, masterKeyStoreFor } from "./master-key.ts";
import { vaultStatus } from "./status.ts";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function status(root: string, json: boolean): number {
  const report = vaultStatus(root, masterKeyStoreFor(root));
  const sealed = report.people.some((p) => p.sealed > 0) || (report.server?.sealed ?? 0) > 0;
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`key: ${report.where} (${report.kind})`);
    for (const k of report.keys)
      console.log(
        `  v${k.version}: ${k.present === true ? "present" : k.present === false ? (sealed ? "MISSING: the saved secrets cannot be opened" : "not made yet") : k.present}`,
      );
    if (report.server) {
      const s = report.server;
      const line = s.error ? s.error : `${s.sealed} sealed${s.keyVersion ? ` (key v${s.keyVersion}${s.keyId ? `, id ${s.keyId}` : ""})` : ""}`;
      console.log(`server: ${line}`);
    }
    if (report.people.length === 0 && !report.server) console.log("no one has saved a secret yet");
    for (const p of report.people) {
      const parts = p.error ? [p.error] : [`${p.sealed} sealed${p.keyVersion ? ` (key v${p.keyVersion}${p.keyId ? `, id ${p.keyId}` : ""})` : ""}`];
      console.log(`${p.userId}: ${parts.join("; ")}`);
    }
  }
  const broken = report.people.some((p) => p.error) || Boolean(report.server?.error) || (report.keys.some((k) => k.present !== true) && sealed);
  return broken ? 1 : 0;
}

/**
 * Re-seals every vault file with a new master key (`master-key-v<n+1>`); the old one stays until the owner deletes it.
 * Everything is opened first: if anything does not open, nothing is changed. Each file says its key version, so a
 * rotation stopped halfway leaves every file readable, and running it again finishes it.
 */
export function rotateVaultKey(root: string, store: MasterKeyStore): { readonly from: number; readonly to: number; readonly files: number } {
  if (store.kind !== "keychain" && store.kind !== "memory") throw new Error(`the key comes from ${store.where}; only a Keychain key is rotated here`);
  const key = new VaultKey(root, store);
  try {
    const opened = vaultFiles(root).map(({ scope, userId, path }) => {
      const file = readVaultFile(path)!;
      if (Object.keys(file.entries).length === 0) return { scope, userId, path, file, values: [] as (readonly [string, string])[] };
      const master = key.read(file.keyVersion, file.keyId);
      const dk = scope === "server" ? serverKey(master) : personKey(master, userId);
      const values = Object.entries(file.entries).map(
        ([name, sealed]) => [name, scope === "server" ? openServer(dk, name, sealed) : open(dk, userId, name, sealed)] as const,
      );
      dk.fill(0);
      return { scope, userId, path, file, values };
    });
    const newest = Math.max(1, ...opened.map((o) => o.file.keyVersion));
    // A rotation that stopped halfway (files under two versions, the newer key there) is finished with that key;
    // otherwise a new version. One stopped after making its key (no file uses it yet) goes on with that key.
    const halfway = opened.some((o) => o.file.keyVersion < newest) && store.exists(newest);
    const to = halfway ? newest : newest + 1;
    const from = Math.min(newest, ...opened.map((o) => o.file.keyVersion));
    const master = store.read(to) ?? store.create(to);
    const keyId = keyIdOf(master);
    const known = opened.find((o) => o.file.keyVersion === to && o.values.length > 0)?.file.keyId;
    if (known && known !== keyId) throw new Error(`master-key-v${to} is not the key some files were sealed with`);
    for (const { scope, userId, path, file, values } of opened) {
      const dk = scope === "server" ? serverKey(master) : personKey(master, userId);
      const entries = Object.fromEntries(
        values.map(([name, value]) => {
          const sealed =
            scope === "server" ? sealServer(dk, name, value, file.entries[name]!.updatedAt) : seal(dk, userId, name, value, file.entries[name]!.updatedAt);
          const reopened = scope === "server" ? openServer(dk, name, sealed) : open(dk, userId, name, sealed);
          if (reopened !== value) throw new Error(`re-sealing ${name} did not round-trip`);
          return [name, sealed];
        }),
      );
      dk.fill(0);
      writeVaultFile(path, { version: file.version, cipher: file.cipher, kdf: file.kdf, keyVersion: to, keyId, entries });
    }
    master.fill(0);
    return { from, to, files: opened.length };
  } finally {
    key.dispose();
  }
}

function rotate(root: string): number {
  const store = masterKeyStoreFor(root);
  try {
    const { from, to, files } = rotateVaultKey(root, store);
    const service = store.where.replace(/^Keychain /, "");
    console.log(
      `vault: sealed ${files} vault file(s) with master-key-v${to}. The old key (master-key-v${from}) is still in the Keychain; delete it once Gooko reads the secrets: security delete-generic-password -s ${service} -a master-key-v${from}`,
    );
    return 0;
  } catch (error) {
    console.error(`vault: ${message(error)}`);
    return 1;
  }
}

export function vaultCommand(root: string, args: readonly string[]): number {
  const [sub, ...rest] = args;
  if (sub === "get") return vaultGet(root, rest);
  const usage = () => {
    console.error(`usage: ${cliCommand()} vault status [--json] | get --user <id> --name <NAME> [--prefix <p>] | rotate-key`);
    return 64;
  };
  let values: { json?: boolean };
  try {
    values = parseArgs({ args: rest, options: { json: { type: "boolean" } } }).values;
  } catch (error) {
    console.error(`vault: ${message(error)}`);
    return usage();
  }
  if (sub === "status") return status(root, values.json === true);
  if (sub !== "rotate-key") return usage();
  // This writes: with the server stopped (its lock).
  try {
    acquireLock(join(root, "server", "server.lock"));
  } catch (error) {
    console.error(`vault: ${message(error)}; stop the server first`);
    return 1;
  }
  return rotate(root);
}
