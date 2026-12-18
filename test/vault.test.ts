import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { rotateVaultKey } from "../src/vault/cli.ts";
import { open, personKey, seal } from "../src/vault/crypto.ts";
import { EnvelopeVault, readVaultFile, VaultKey, vaultFileOf } from "../src/vault/envelope.ts";
import { secretGetPath, writeSecretGet } from "../src/vault/helper.ts";
import { keychainServiceFor, masterKeyStoreFor, memoryKeyStore, takeVaultKeyFromEnv } from "../src/vault/master-key.ts";
import { validateSecretName } from "../src/vault/secrets.ts";
import { vaultStatus } from "../src/vault/status.ts";
import { scratch, zhError } from "./helpers.ts";

const PEM = `-----BEGIN PRIVATE KEY-----\n${"QUJD".repeat(15_000)}\n-----END PRIVATE KEY-----\n多行 ✓`;

test("a sealed value opens only with its key, person and name, and any changed byte is refused", () => {
  const master = randomBytes(32);
  const key = personKey(master, "u1");
  const sealed = seal(key, "u1", "PEM_KEY", PEM, 1);
  assert.ok(Buffer.byteLength(PEM) > 60_000);
  assert.equal(open(key, "u1", "PEM_KEY", sealed), PEM);
  assert.notDeepEqual(seal(key, "u1", "PEM_KEY", PEM, 1).iv, sealed.iv, "a fresh IV every time");
  // Each person's key differs; the AAD binds the person and the name.
  assert.notDeepEqual(personKey(master, "u2"), key);
  assert.throws(() => open(personKey(master, "u2"), "u2", "PEM_KEY", sealed), /does not open/);
  assert.throws(() => open(key, "u2", "PEM_KEY", sealed), /does not open/);
  assert.throws(() => open(key, "u1", "OTHER", sealed), /does not open/);
  const flip = (b64: string) => {
    const bytes = Buffer.from(b64, "base64");
    bytes[0]! ^= 1;
    return bytes.toString("base64");
  };
  for (const field of ["iv", "tag", "ciphertext"] as const) {
    assert.throws(() => open(key, "u1", "PEM_KEY", { ...sealed, [field]: flip(sealed[field]) }), /does not open/);
  }
  // A truncated tag would weaken the check: refused before trying.
  assert.throws(() => open(key, "u1", "PEM_KEY", { ...sealed, tag: Buffer.from(sealed.tag, "base64").subarray(0, 8).toString("base64") }), /damaged/);
});

test("the vault file holds no value, is written whole at 0600, and a damaged one is refused, never taken for empty", () => {
  const root = scratch("vault-file");
  const keys = memoryKeyStore();
  const key = new VaultKey(root, keys);
  const vault = new EnvelopeVault({ root, userId: "u1", key, now: () => 5 });
  assert.equal(vault.has("API_KEY"), false);
  assert.equal(keys.keys.size, 0, "reading an empty vault makes no key");
  vault.set("API_KEY", "sk-live-abcdef123456");
  vault.set("PEM_KEY", PEM);
  const path = vaultFileOf(root, "u1");
  const text = readFileSync(path, "utf8");
  // A run of the PEM's body, not one "QUJD": four characters turn up in ~80 KB of random base64 now and then.
  assert.ok(!text.includes("sk-live-abcdef123456") && !text.includes("QUJD".repeat(8)));
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(readVaultFile(path)!.entries).sort(), ["API_KEY", "PEM_KEY"]);
  assert.equal(vault.get("PEM_KEY"), PEM);
  assert.equal(vault.delete("API_KEY"), true);
  assert.equal(vault.get("API_KEY"), undefined);
  // Another person's vault file copied over this one does not open (the AAD and the key are theirs).
  const other = new EnvelopeVault({ root, userId: "u2", key });
  other.set("PEM_KEY", "theirs");
  writeFileSync(path, readFileSync(vaultFileOf(root, "u2")));
  assert.throws(() => vault.get("PEM_KEY"), /does not open/);
  writeFileSync(path, "{ not json");
  assert.throws(() => vault.has("PEM_KEY"), zhError(/已损坏/));
  assert.throws(() => vault.set("NEW_KEY", "value-123"), zhError(/已损坏/));
  assert.equal(readFileSync(path, "utf8"), "{ not json", "left as it is");
});

test("the master key is made on the first save only, and never again while anything is sealed with it", () => {
  const root = scratch("vault-key");
  const keys = memoryKeyStore();
  const vault = (key: VaultKey) => new EnvelopeVault({ root, userId: "u1", key });
  const first = new VaultKey(root, keys);
  vault(first).set("API_KEY", "value-123456");
  assert.equal(keys.keys.size, 1);
  first.dispose();
  // The key is gone (deleted, another Mac): reading says so, and a save does not make a second one.
  keys.keys.clear();
  const again = new VaultKey(root, keys);
  assert.throws(() => vault(again).get("API_KEY"), zhError(/找不到密钥库主密钥/));
  assert.throws(() => vault(again).set("OTHER_KEY", "value-123456"), zhError(/找不到密钥库主密钥/));
  assert.throws(() => new EnvelopeVault({ root, userId: "u2", key: again }).set("OTHER_KEY", "value-123456"), zhError(/找不到/));
  assert.equal(keys.keys.size, 0);
  // Wiped from memory on dispose.
  const seeded = memoryKeyStore(randomBytes(32));
  const held = new VaultKey(scratch("vault-key2"), seeded);
  const buffer = held.read(1);
  held.dispose();
  assert.ok(buffer.every((byte) => byte === 0));
});

test("where the master key comes from: the environment, gooko.env, a 0600 key file, else the Keychain (its own item per home)", () => {
  const root = scratch("vault-store");
  mkdirSync(join(root, "server"), { recursive: true });
  const hex = randomBytes(32).toString("hex");
  assert.equal(masterKeyStoreFor(root, { GOOKO_VAULT_KEY: hex }, "darwin").read(1)?.toString("hex"), hex);
  assert.throws(() => masterKeyStoreFor(root, { GOOKO_VAULT_KEY: "short" }, "darwin").read(1), zhError(/64 位/));
  writeFileSync(join(root, "server", "gooko.env"), `GOOKO_HTTP_PROXY=http://127.0.0.1:9\nexport GOOKO_VAULT_KEY="${hex}"\n`);
  const fromFile = masterKeyStoreFor(root, {}, "darwin");
  assert.equal(fromFile.kind, "env");
  assert.equal(fromFile.read(1)?.toString("hex"), hex);
  writeFileSync(join(root, "server", "gooko.env"), "");
  assert.equal(masterKeyStoreFor(root, {}, "darwin").kind, "keychain");
  // Off a Mac: a key file, made on the first save with 0600, refused when others can read it.
  const linux = masterKeyStoreFor(root, {}, "linux");
  assert.equal(linux.kind, "keyfile");
  assert.equal(linux.read(1), undefined);
  const made = linux.create(1);
  assert.equal(statSync(join(root, "server", "vault.key")).mode & 0o777, 0o600);
  assert.deepEqual(masterKeyStoreFor(root, {}, "darwin").read(1), made, "a key file wins over the Keychain on a Mac too");
  assert.throws(() => linux.create(1));
  chmodSync(join(root, "server", "vault.key"), 0o644);
  assert.throws(() => linux.read(1), zhError(/chmod 600/));
  // ~/.gooko has the plain name; any other home its own item, so a test or a trial run never touches it.
  assert.equal(keychainServiceFor(join(homedir(), ".gooko")), "gooko.vault");
  assert.match(keychainServiceFor(root), /^gooko\.vault\.[0-9a-f]{8}$/);
  assert.notEqual(keychainServiceFor(root), keychainServiceFor(scratch("vault-store2")));
});

test("secret-get prints one value for Pi's MCP config, from a path with spaces, and refuses a path-like id", () => {
  const root = join(scratch("vault-get"), "Gooko Server.app home");
  mkdirSync(join(root, "server"), { recursive: true });
  const hex = randomBytes(32).toString("hex");
  // The key as the service has it in server/gooko.env; Pi's environment carries none (and a project's is dropped).
  writeFileSync(join(root, "server", "gooko.env"), `GOOKO_VAULT_KEY=${hex}\n`);
  const key = new VaultKey(root, masterKeyStoreFor(root, {}));
  new EnvelopeVault({ root, userId: "u1", key }).set("CF_TOKEN", "cf-secret-value-123");
  writeSecretGet(root);
  assert.equal(statSync(secretGetPath(root)).mode & 0o777, 0o700);
  const env = { ...process.env, GOOKO_HOME: root, GOOKO_VAULT_KEY: randomBytes(32).toString("hex"), NODE_OPTIONS: "--require /nonexistent.cjs" };
  const run = (...args: string[]) => spawnSync(secretGetPath(root), args, { env, encoding: "utf8" });
  const ok = run("--user", "u1", "--name", "CF_TOKEN", "--prefix=Bearer ");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, "Bearer cf-secret-value-123");
  // As Pi runs it: through sh, with GOOKO_HOME from its environment.
  const viaShell = execFileSync("/bin/sh", ["-c", `"\${GOOKO_HOME:-$HOME/.gooko}/server/bin/secret-get" --user u1 --name CF_TOKEN`], { env, encoding: "utf8" });
  assert.equal(viaShell, "cf-secret-value-123");
  const missing = run("--user", "u1", "--name", "NOPE_KEY");
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, "");
  for (const args of [
    ["--user", "../u1", "--name", "CF_TOKEN"],
    ["--user", "u1", "--name", "CF_TOKEN", "--prefix", "$(id)"],
    ["--user", "u1"],
  ]) {
    const refused = run(...args);
    assert.equal(refused.status, 64, args.join(" "));
    assert.equal(refused.stdout, "");
  }
  // A wrong key is refused by its id, without printing anything of the value.
  writeFileSync(join(root, "server", "gooko.env"), `GOOKO_VAULT_KEY=${randomBytes(32).toString("hex")}\n`);
  const wrong = run("--user", "u1", "--name", "CF_TOKEN");
  assert.equal(wrong.status, 1);
  assert.equal(wrong.stdout, "");
  assert.match(wrong.stderr, /not the one/);
  assert.doesNotMatch(wrong.stderr, /cf-secret/);
});

test("rotating the key re-seals every file with a new version and keeps the old key; a file that does not open stops it first", () => {
  const root = scratch("vault-rotate");
  const keys = memoryKeyStore();
  const key = new VaultKey(root, keys);
  new EnvelopeVault({ root, userId: "u1", key }).set("API_KEY", "value-one-123");
  new EnvelopeVault({ root, userId: "u2", key }).set("PEM_KEY", PEM);
  const before = readFileSync(vaultFileOf(root, "u1"), "utf8");
  assert.deepEqual(rotateVaultKey(root, keys), { from: 1, to: 2, files: 2 });
  assert.notEqual(readFileSync(vaultFileOf(root, "u1"), "utf8"), before);
  assert.equal(readVaultFile(vaultFileOf(root, "u2"))?.keyVersion, 2);
  assert.ok(keys.keys.has(1) && keys.keys.has(2));
  const fresh = new VaultKey(root, keys);
  assert.equal(new EnvelopeVault({ root, userId: "u2", key: fresh }).get("PEM_KEY"), PEM);
  // A new person's file uses the newest version; without the old key the rotated files still open.
  new EnvelopeVault({ root, userId: "u3", key: fresh }).set("NEW_KEY", "value-three-123");
  assert.equal(readVaultFile(vaultFileOf(root, "u3"))?.keyVersion, 2);
  keys.keys.delete(1);
  assert.equal(new EnvelopeVault({ root, userId: "u1", key: new VaultKey(root, keys) }).get("API_KEY"), "value-one-123");
  // A key that does not open a file stops the rotation before anything is written.
  keys.keys.set(2, randomBytes(32));
  const stuck = readFileSync(vaultFileOf(root, "u1"), "utf8");
  assert.throws(() => rotateVaultKey(root, keys), /not the one|does not open/);
  assert.equal(readFileSync(vaultFileOf(root, "u1"), "utf8"), stuck);
  assert.throws(() => rotateVaultKey(root, masterKeyStoreFor(root, { GOOKO_VAULT_KEY: randomBytes(32).toString("hex") })), /only a Keychain key/);
});

test("vault status says what is sealed, what still waits in the Keychain and whether the key is there, without reading it", () => {
  const root = scratch("vault-status");
  const keys = memoryKeyStore();
  new EnvelopeVault({ root, userId: "u1", key: new VaultKey(root, keys) }).set("API_KEY", "value-123456");
  mkdirSync(join(root, "users", "u3"), { recursive: true });
  const status = vaultStatus(root, keys);
  assert.deepEqual(status.keys, [{ version: 1, present: true }]);
  assert.deepEqual(
    status.people.map((p) => [p.userId, p.sealed]),
    [["u1", 1]],
  );
  keys.keys.clear();
  assert.deepEqual(vaultStatus(root, keys).keys, [{ version: 1, present: false }]);
  writeFileSync(vaultFileOf(root, "u1"), "[]");
  assert.match(vaultStatus(root, keys).people[0]?.error ?? "", /damaged/);
});

test("a key that is not the one the secrets were sealed with is refused, for reading and for writing", () => {
  const root = scratch("vault-key-id");
  const first = masterKeyStoreFor(root, { GOOKO_VAULT_KEY: randomBytes(32).toString("hex") });
  new EnvelopeVault({ root, userId: "u1", key: new VaultKey(root, first) }).set("API_KEY", "value-123456");
  const other = new VaultKey(root, masterKeyStoreFor(root, { GOOKO_VAULT_KEY: randomBytes(32).toString("hex") }));
  assert.throws(() => new EnvelopeVault({ root, userId: "u1", key: other }).get("API_KEY"), zhError(/主密钥.*不匹配/));
  assert.throws(() => new EnvelopeVault({ root, userId: "u1", key: other }).set("NEW_KEY", "value-123456"), zhError(/不匹配/));
  // Nor does another person's first save mix a second key into the install.
  assert.throws(() => new EnvelopeVault({ root, userId: "u2", key: other }).set("NEW_KEY", "value-123456"), zhError(/不匹配/));
  assert.match(String(vaultStatus(root, other.store).keys[0]?.present), /not the one/);
  assert.equal(vaultStatus(root, first).keys[0]?.present, true);
});

test("the server takes GOOKO_VAULT_KEY out of the environment its children inherit, and keeps using it", () => {
  const hex = randomBytes(32).toString("hex");
  const before = process.env.GOOKO_VAULT_KEY;
  try {
    process.env.GOOKO_VAULT_KEY = hex;
    takeVaultKeyFromEnv();
    assert.equal(process.env.GOOKO_VAULT_KEY, undefined);
    assert.equal(masterKeyStoreFor(scratch("vault-taken")).read(1)?.toString("hex"), hex);
  } finally {
    process.env.GOOKO_VAULT_KEY = before;
  }
  // `__proto__` is no secret's name: it is a key of plain objects.
  assert.throws(() => validateSecretName("__proto__"));
});

test("a rotation stopped halfway is finished with its key, not a third one", () => {
  const root = scratch("vault-rotate-halfway");
  const keys = memoryKeyStore();
  const key = new VaultKey(root, keys);
  new EnvelopeVault({ root, userId: "u1", key }).set("A_KEY", "value-a-123");
  new EnvelopeVault({ root, userId: "u2", key }).set("B_KEY", "value-b-123");
  const u2 = readFileSync(vaultFileOf(root, "u2"));
  rotateVaultKey(root, keys);
  // As if it stopped after the first file: u2 is still under v1.
  writeFileSync(vaultFileOf(root, "u2"), u2);
  assert.deepEqual(rotateVaultKey(root, keys), { from: 1, to: 2, files: 2 });
  assert.equal(keys.keys.has(3), false);
  assert.equal(new EnvelopeVault({ root, userId: "u2", key: new VaultKey(root, keys) }).get("B_KEY"), "value-b-123");
});

test("a vault file from before reads as it is: what it kept beside the entries is left out, and gone at the next write", () => {
  const root = scratch("vault-extra-fields");
  const keys = memoryKeyStore();
  const key = new VaultKey(root, keys);
  const vault = new EnvelopeVault({ root, userId: "u1", key });
  vault.set("API_KEY", "sk-1");
  // As the host's files are: a record of where each value was copied from, kept beside the sealed entries.
  const path = vaultFileOf(root, "u1");
  const stored = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...stored, migratedFromLegacyAt: 1, legacy: { API_KEY: { keyVersion: 1, mac: "x" } } }));

  const again = new EnvelopeVault({ root, userId: "u1", key: new VaultKey(root, keys) });
  assert.equal(again.get("API_KEY"), "sk-1");
  assert.deepEqual(Object.keys(readVaultFile(path) ?? {}).sort(), ["cipher", "entries", "kdf", "keyId", "keyVersion", "version"]);
  again.set("OTHER", "v2");
  const rewritten = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(rewritten).sort(), ["cipher", "entries", "kdf", "keyId", "keyVersion", "version"]);
  assert.equal(again.get("API_KEY"), "sk-1");
  assert.equal(again.get("OTHER"), "v2");
});
