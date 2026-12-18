// Each person's saved secrets, sealed in `users/<id>/secrets.vault.json` (0600) with a key derived from the install's
// master key (src/vault/master-key.ts, src/vault/crypto.ts). Listing never opens a value; the master key is read once
// per process and made only on the first save of an install with nothing sealed yet.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";
import { clientError } from "../client-errors.ts";
import { isSealed, keyIdOf, open, openServer, personKey, type SealedSecret, seal, sealServer, serverKey } from "./crypto.ts";
import type { MasterKeyStore } from "./master-key.ts";
import type { SecretBackend } from "./secrets.ts";

export interface VaultFile {
  readonly version: 1;
  readonly cipher: "aes-256-gcm";
  readonly kdf: "hkdf-sha256";
  /** Which master key the entries are sealed with (`master-key-v<n>`)… */
  readonly keyVersion: number;
  /** …and its id (crypto.ts keyIdOf): a different key under the same name is refused, never mixed in. */
  readonly keyId?: string;
  readonly entries: Readonly<Record<string, SealedSecret>>;
}

export const vaultFileOf = (root: string, userId: string): string => join(root, "users", userId, "secrets.vault.json");
export const serverVaultFileOf = (root: string): string => join(root, "server", "secrets.vault.json");

const damaged = (path: string) =>
  clientError(`The saved secrets file is damaged and was left as it is: ${path}`, `保存密钥的文件已损坏，原样保留未改动：${path}`);

/** A person's vault file; undefined when there is none. A file that does not parse throws: it is never taken for empty. */
export function readVaultFile(path: string): VaultFile | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let parsed: Partial<VaultFile>;
  try {
    parsed = JSON.parse(text) as Partial<VaultFile>;
  } catch {
    throw damaged(path);
  }
  const entries = parsed?.entries;
  if (
    parsed?.version !== 1 ||
    parsed.cipher !== "aes-256-gcm" ||
    parsed.kdf !== "hkdf-sha256" ||
    !Number.isInteger(parsed.keyVersion) ||
    (parsed.keyVersion ?? 0) < 1 ||
    (parsed.keyId !== undefined && typeof parsed.keyId !== "string") ||
    !entries ||
    typeof entries !== "object" ||
    Array.isArray(entries) ||
    !Object.values(entries).every(isSealed)
  ) {
    throw damaged(path);
  }
  // Only what this file is made of: anything else in it (what a version before this one kept beside the entries) is
  // left out, and gone from the file at its next write.
  return {
    version: 1,
    cipher: "aes-256-gcm",
    kdf: "hkdf-sha256",
    keyVersion: parsed.keyVersion as number,
    ...(parsed.keyId !== undefined ? { keyId: parsed.keyId } : {}),
    entries: entries as VaultFile["entries"],
  };
}

/** Writes a vault file whole: a temporary file beside it, flushed, renamed over (a reader sees the old or the new). */
export function writeVaultFile(path: string, file: VaultFile): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(file, null, 2)}\n`, 0o600);
}

/** Every vault file on this install: each person's plus the server-scoped vault when present. */
export function vaultFiles(root: string): { readonly scope: "user" | "server"; readonly userId: string; readonly path: string }[] {
  const out: { readonly scope: "user" | "server"; readonly userId: string; readonly path: string }[] = [];
  const serverPath = serverVaultFileOf(root);
  if (existsSync(serverPath)) out.push({ scope: "server", userId: "server", path: serverPath });
  const users = join(root, "users");
  if (existsSync(users)) {
    for (const entry of readdirSync(users, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = vaultFileOf(root, entry.name);
      if (existsSync(path)) out.push({ scope: "user", userId: entry.name, path });
    }
  }
  return out;
}

/** Everyone's vault files that read; `unreadable` when one does not (it may hold secrets). */
function readAll(root: string): { readonly files: VaultFile[]; readonly unreadable: boolean } {
  const files: VaultFile[] = [];
  let unreadable = false;
  for (const { path } of vaultFiles(root)) {
    try {
      const file = readVaultFile(path);
      if (file) files.push(file);
    } catch {
      unreadable = true;
    }
  }
  return { files, unreadable };
}

/** The install's master keys, read once and kept in memory until `dispose`. */
export class VaultKey {
  readonly store: MasterKeyStore;
  readonly #root: string;
  readonly #keys = new Map<number, { readonly key: Buffer; readonly id: string }>();

  constructor(root: string, store: MasterKeyStore) {
    this.#root = root;
    this.store = store;
  }

  #load(version: number, made?: Buffer): { readonly key: Buffer; readonly id: string } | undefined {
    const cached = this.#keys.get(version);
    if (cached) return cached;
    const key = made ?? this.store.read(version);
    if (!key) return undefined;
    const loaded = { key, id: keyIdOf(key) };
    this.#keys.set(version, loaded);
    return loaded;
  }

  #check(loaded: { readonly id: string }, keyId: string | undefined): void {
    if (keyId && keyId !== loaded.id) {
      throw clientError(
        `The master key found (${this.store.where}, ID ${loaded.id}) is not the one used to encrypt your saved secrets (ID ${keyId})`,
        `找到的密钥库主密钥（${this.store.where}，ID ${loaded.id}）与加密已保存密钥时使用的主密钥（ID ${keyId}）不匹配`,
      );
    }
  }

  /** The key a file of this version (and id, when it has one) was sealed with. Never made here. */
  read(version: number, keyId?: string): Buffer {
    const loaded = this.#load(version);
    if (!loaded) throw this.#missing();
    this.#check(loaded, keyId);
    return loaded.key;
  }

  /** The id of the key of a version, made by `forWrite` or read. */
  idOf(version: number): string {
    const loaded = this.#load(version);
    if (!loaded) throw this.#missing();
    return loaded.id;
  }

  /** The key version a new vault file is sealed with: the newest any file uses (a rotation), else 1. */
  currentVersion(): number {
    return Math.max(1, ...readAll(this.#root).files.map((file) => file.keyVersion));
  }

  /**
   * The key to seal with. For a file that has one, it must be the file's key. For a new file it must be the key the
   * other files of that version use; and it is made only when nothing is sealed with this version anywhere (nor could
   * be: a file that does not read counts as sealed). A key that is missing while secrets need it (a deleted item,
   * another Mac, a wrong environment) is an error, never replaced, or every saved secret would be lost.
   */
  forWrite(version: number, keyId?: string): Buffer {
    const known = this.#load(version);
    if (known && keyId) {
      this.#check(known, keyId);
      return known.key;
    }
    const { files, unreadable } = readAll(this.#root);
    const same = files.filter((file) => file.keyVersion === version && Object.keys(file.entries).length > 0);
    if (known) {
      for (const file of same) this.#check(known, file.keyId);
      return known.key;
    }
    if (unreadable || same.length > 0) throw this.#missing();
    return this.#load(version, this.store.create(version))!.key;
  }

  #missing() {
    return clientError(
      `Can’t find the master key for saved secrets (${this.store.where}), so saved secrets can’t be opened. Unlock your login keychain or restore the key.`,
      `找不到密钥库主密钥（${this.store.where}），暂时无法读取已保存的密钥，请解锁登录钥匙串或恢复主密钥`,
    );
  }

  /** Wipes the keys held in memory (server exit, tests). */
  dispose(): void {
    for (const { key } of this.#keys.values()) key.fill(0);
    this.#keys.clear();
  }
}

/** One person's saved secrets. Reads go to the file again only when it changed (only this server writes it). */
export class EnvelopeVault implements SecretBackend {
  readonly path: string;
  readonly #scope: "user" | "server";
  readonly #userId: string;
  readonly #key: VaultKey;
  readonly #now: () => number;
  #cache?: { readonly mtimeMs: number; readonly size: number; readonly file: VaultFile };

  constructor(options: {
    readonly root: string;
    readonly userId: string;
    readonly scope?: "user" | "server";
    readonly key: VaultKey;
    readonly now?: () => number;
  }) {
    this.#scope = options.scope ?? "user";
    this.path = this.#scope === "server" ? serverVaultFileOf(options.root) : vaultFileOf(options.root, options.userId);
    this.#userId = options.userId;
    this.#key = options.key;
    this.#now = options.now ?? Date.now;
  }

  file(): VaultFile | undefined {
    let stat: { mtimeMs: number; size: number };
    try {
      stat = statSync(this.path);
    } catch (error) {
      this.#cache = undefined;
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (this.#cache?.mtimeMs === stat.mtimeMs && this.#cache.size === stat.size) return this.#cache.file;
    const file = readVaultFile(this.path);
    this.#cache = file ? { mtimeMs: stat.mtimeMs, size: stat.size, file } : undefined;
    return file;
  }

  /** The key a file's entries open with (checked against its id when it has entries). */
  #master(file: VaultFile): Buffer {
    return this.#key.read(file.keyVersion, Object.keys(file.entries).length > 0 ? file.keyId : undefined);
  }

  #write(file: VaultFile): void {
    writeVaultFile(this.path, file);
    this.#cache = undefined;
  }

  has(name: string): boolean {
    return Object.hasOwn(this.file()?.entries ?? {}, name);
  }

  names(): string[] {
    return Object.keys(this.file()?.entries ?? {});
  }

  get(name: string): string | undefined {
    const file = this.file();
    if (!file || !Object.hasOwn(file.entries, name)) return undefined;
    const key = this.#scope === "server" ? serverKey(this.#master(file)) : personKey(this.#master(file), this.#userId);
    try {
      return this.#scope === "server" ? openServer(key, name, file.entries[name]!) : open(key, this.#userId, name, file.entries[name]!);
    } finally {
      key.fill(0);
    }
  }

  set(name: string, value: string): void {
    this.setMany([[name, value]]);
  }

  /**
   * Seals several values in one write; each is opened again and compared before anything is written. `remove` drops
   * entries in the same write.
   */
  setMany(values: readonly (readonly [string, string])[], options: { readonly remove?: readonly string[] } = {}): void {
    const file = this.file();
    const keyVersion = file?.keyVersion ?? this.#key.currentVersion();
    // An empty file's id says nothing: its key may be made anew.
    const keyId = file && Object.keys(file.entries).length > 0 ? file.keyId : undefined;
    // Nothing to seal (only removals) needs no key: none is made for it.
    const master = values.length > 0 ? this.#key.forWrite(keyVersion, keyId) : undefined;
    const key = master ? (this.#scope === "server" ? serverKey(master) : personKey(master, this.#userId)) : Buffer.alloc(0);
    try {
      const entries = new Map(Object.entries(file?.entries ?? {}));
      for (const name of options.remove ?? []) entries.delete(name);
      for (const [name, value] of values) {
        const sealed = this.#scope === "server" ? sealServer(key, name, value, this.#now()) : seal(key, this.#userId, name, value, this.#now());
        const opened = this.#scope === "server" ? openServer(key, name, sealed) : open(key, this.#userId, name, sealed);
        if (opened !== value) throw new Error(`sealing ${name} did not round-trip`);
        entries.set(name, sealed);
      }
      const id = master ? this.#key.idOf(keyVersion) : file?.keyId;
      this.#write({
        version: 1,
        cipher: "aes-256-gcm",
        kdf: "hkdf-sha256",
        keyVersion,
        ...(id ? { keyId: id } : {}),
        entries: Object.fromEntries(entries),
      });
    } finally {
      key.fill(0);
    }
  }

  /** Removes a secret. */
  delete(name: string): boolean {
    const file = this.file();
    if (!file || !Object.hasOwn(file.entries, name)) return false;
    const entries = new Map(Object.entries(file.entries));
    entries.delete(name);
    this.#write({ ...file, entries: Object.fromEntries(entries) });
    return true;
  }
}
