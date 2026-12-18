// Where the vault's master key lives (docs/multi-user.md §4.5): `GOOKO_VAULT_KEY` (the environment or server/gooko.env),
// a key file (`GOOKO_VAULT_KEY_FILE`, or server/vault.key; 0600), else on a Mac one item in the login Keychain, else a
// key file made on the first save. It is 32 random bytes kept as 64 hex digits, never typed by anyone.
//
// `read` answers "no key" only when there surely is none: a locked Keychain, a key file others can read or a malformed
// key throw, so nothing mistakes them for a fresh install and makes a second key (src/vault/envelope.ts).
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { ClientError, clientError } from "../client-errors.ts";
import { envFileValue } from "../home.ts";
import { KEY_BYTES } from "./crypto.ts";

export interface MasterKeyStore {
  readonly kind: "keychain" | "env" | "keyfile" | "memory";
  /** Where the key is, to show (never the key). */
  readonly where: string;
  /** The key of a version; undefined only when there surely is none. */
  read(version: number): Buffer | undefined;
  /** Makes the key of a version; fails if there is one already. */
  create(version: number): Buffer;
  /** Whether the key of a version is there, without reading it. */
  exists(version: number): boolean;
}

const HEX_KEY = /^[0-9a-fA-F]{64}$/;

function parseKey(text: string, where: string): Buffer {
  const trimmed = text.trim();
  if (!HEX_KEY.test(trimmed)) throw clientError(`The vault key in ${where} is not 64 hex digits`, `${where} 里的密钥库主密钥不是 64 位十六进制数`);
  return Buffer.from(trimmed, "hex");
}

/** `GOOKO_VAULT_KEY`: a key given by whoever runs the server (Docker, a headless host). Only version 1. */
function envStore(value: string, where: string): MasterKeyStore {
  return {
    kind: "env",
    where,
    read: (version) => (version === 1 ? parseKey(value, where) : undefined),
    create: () => {
      throw clientError(`The vault key comes from ${where}; set a new one there`, `密钥库主密钥来自 ${where}，请在那里设置`);
    },
    exists: (version) => version === 1,
  };
}

/** A key file, 0600. Only version 1: rotating it is the Keychain's. */
function keyfileStore(path: string): MasterKeyStore {
  const check = () => {
    const mode = statSync(path).mode & 0o777;
    if (mode & 0o077)
      throw clientError(
        `${path} can be read by others (mode ${mode.toString(8)}); run chmod 600 on it`,
        `${path} 其他用户也能读（权限 ${mode.toString(8)}），请执行 chmod 600`,
      );
  };
  return {
    kind: "keyfile",
    where: path,
    read(version) {
      if (version !== 1 || !existsSync(path)) return undefined;
      check();
      return parseKey(readFileSync(path, "utf8"), path);
    },
    create(version) {
      if (version !== 1) throw clientError("Only a Keychain vault key can be rotated", "只有存在钥匙串里的主密钥可以轮换");
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const key = randomBytes(KEY_BYTES);
      // `wx`: never over an existing file.
      const fd = openSync(path, "wx", 0o600);
      try {
        writeSync(fd, `${key.toString("hex")}\n`);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      console.error(`${new Date().toISOString()} vault: made a new vault key at ${path}; back it up, the saved secrets open only with it`);
      return key;
    },
    exists: (version) => version === 1 && existsSync(path),
  };
}

/**
 * The login keychain does not let this session read it (`security` exit 36, errSecInteractionNotAllowed), as from an
 * SSH login: the server, in the desktop session, may well read it. Run there (Terminal on the Mac), not over SSH.
 */
export class KeychainNotHere extends ClientError {}

/** An SSH login, where the login keychain's values cannot be read. */
export const overSsh = (env: NodeJS.ProcessEnv = process.env): boolean => Boolean(env.SSH_CONNECTION || env.SSH_TTY);

const SECURITY = "/usr/bin/security";
/** `errSecItemNotFound`: the only answer that means "no key". */
const NOT_FOUND = 44;

/** One item in the login Keychain per key version (`master-key-v1`, …), read and written through `security`. */
function keychainStore(service: string): MasterKeyStore {
  const account = (version: number) => `master-key-v${version}`;
  const find = (version: number, withValue: boolean) =>
    spawnSync(SECURITY, ["find-generic-password", "-s", service, "-a", account(version), ...(withValue ? ["-w"] : [])], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    });
  const failed = (status: number | null) =>
    status === 36 && overSsh()
      ? new KeychainNotHere(
          `The login keychain cannot be read from an SSH session (${service}); the server reads it in the Mac’s desktop session: see System status in Settings → Updates & about, or run this in Terminal on the Mac`,
          `SSH 会话里读不了登录钥匙串（${service}）；服务端在 Mac 的桌面会话里能读：查看「设置 → 更新与关于」里的「系统状态」，或在 Mac 的终端里运行`,
        )
      : clientError(
          `Couldn’t read the master key for saved secrets from macOS Keychain (${service}, code ${status ?? "timeout"}). Unlock your login keychain or set GOOKO_VAULT_KEY.`,
          `无法从 macOS 钥匙串读取密钥库主密钥（${service}，错误码 ${status ?? "超时"}），请解锁登录钥匙串或设置 GOOKO_VAULT_KEY`,
        );
  const store: MasterKeyStore = {
    kind: "keychain",
    where: `Keychain ${service}`,
    read(version) {
      const res = find(version, true);
      if (res.status === NOT_FOUND) return undefined;
      if (res.status !== 0) throw failed(res.status);
      return parseKey(res.stdout, `Keychain ${service}`);
    },
    create(version) {
      const key = randomBytes(KEY_BYTES);
      const text = key.toString("hex");
      // Through stdin (`security -i`) so the key is never in a process's arguments; no `-U`: never over an existing item.
      const res = spawnSync(SECURITY, ["-i"], {
        input: `add-generic-password -s ${service} -a ${account(version)} -X ${Buffer.from(text, "utf8").toString("hex")}\n`,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 10_000,
      });
      if (res.error || res.status !== 0 || /security:/i.test(res.stderr ?? "")) {
        throw clientError(
          `Couldn’t save the master key in macOS Keychain (${service}). Unlock your login keychain or set GOOKO_VAULT_KEY.`,
          `无法将密钥库主密钥保存到 macOS 钥匙串（${service}），请解锁登录钥匙串或设置 GOOKO_VAULT_KEY`,
        );
      }
      const back = store.read(version);
      if (!back?.equals(key)) throw clientError(`The vault key read back from the Keychain differs (${service})`, `从钥匙串读回的主密钥不一致（${service}）`);
      back.fill(0);
      console.error(`${new Date().toISOString()} vault: made a new vault key in the Keychain (${service} / ${account(version)})`);
      return key;
    },
    exists(version) {
      const res = find(version, false);
      if (res.status === NOT_FOUND) return false;
      if (res.status !== 0) throw failed(res.status);
      return true;
    },
  };
  return store;
}

/** A key held in memory, for tests. */
export function memoryKeyStore(seed?: Buffer): MasterKeyStore & { readonly keys: Map<number, Buffer> } {
  const keys = new Map<number, Buffer>(seed ? [[1, Buffer.from(seed)]] : []);
  return {
    kind: "memory",
    where: "memory",
    keys,
    read: (version) => (keys.has(version) ? Buffer.from(keys.get(version)!) : undefined),
    create(version) {
      if (keys.has(version)) throw new Error("a key of this version exists");
      const key = randomBytes(KEY_BYTES);
      keys.set(version, Buffer.from(key));
      return key;
    },
    exists: (version) => keys.has(version),
  };
}

const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/** `gooko.vault` for `~/.gooko`; another home (a test, a spike, the updater's trial run) gets its own item. */
export function keychainServiceFor(root: string): string {
  const path = real(root);
  if (path === real(join(homedir(), ".gooko"))) return "gooko.vault";
  return `gooko.vault.${createHash("sha256").update(path).digest("hex").slice(0, 8)}`;
}

/** GOOKO_VAULT_KEY as the server found it (takeVaultKeyFromEnv). */
let taken: string | undefined;

/**
 * The server takes GOOKO_VAULT_KEY out of its environment, which every child inherits (Pi, the commands an agent runs),
 * and keeps it here for its own use. `secret-get` reads it from server/gooko.env, or uses a key file.
 */
export function takeVaultKeyFromEnv(env: NodeJS.ProcessEnv = process.env): void {
  taken = env.GOOKO_VAULT_KEY?.trim() || taken;
  delete env.GOOKO_VAULT_KEY;
}

/** GOOKO_VAULT_KEY_FILE (environment, else server/gooko.env); a relative path is taken from server/. */
export function keyFilePath(root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const file = env.GOOKO_VAULT_KEY_FILE?.trim() || envFileValue(join(root, "server", "gooko.env"), "GOOKO_VAULT_KEY_FILE");
  return file ? resolve(join(root, "server"), file) : undefined;
}

/** Where this install's master key lives, in the order of the file comment. */
export function masterKeyStoreFor(root: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): MasterKeyStore {
  const envFile = join(root, "server", "gooko.env");
  const given = env.GOOKO_VAULT_KEY?.trim() || (env === process.env ? taken : undefined);
  if (given) return envStore(given, "GOOKO_VAULT_KEY");
  const inFile = envFileValue(envFile, "GOOKO_VAULT_KEY");
  if (inFile) return envStore(inFile, "GOOKO_VAULT_KEY (server/gooko.env)");
  const file = keyFilePath(root, env);
  const defaultFile = join(root, "server", "vault.key");
  if (file || existsSync(defaultFile) || platform !== "darwin") return keyfileStore(file || defaultFile);
  return keychainStore(keychainServiceFor(root));
}
