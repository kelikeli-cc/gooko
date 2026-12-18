// The cryptography of the secret vault (docs/multi-user.md §4.5): one master key per install, a key per person derived
// from it (HKDF-SHA256 over their id), and each secret sealed on its own with AES-256-GCM, bound to whose it is and
// its name (the AAD), so a sealed value moved to another name or another person's file does not open.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { clientError } from "../client-errors.ts";

export const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** One sealed secret as stored in `secrets.vault.json` (base64). */
export interface SealedSecret {
  readonly iv: string;
  readonly tag: string;
  readonly ciphertext: string;
  readonly updatedAt: number;
}

/** The key of one person's vault. */
export function personKey(master: Buffer, userId: string): Buffer {
  if (master.length !== KEY_BYTES) throw new Error("the vault's master key must be 32 bytes");
  return Buffer.from(hkdfSync("sha256", master, Buffer.from(userId, "utf8"), Buffer.from("gooko-user-vault-v1", "utf8"), KEY_BYTES));
}

/** The key of the server-scoped vault (`server/secrets.vault.json`), domain-separated from every person's vault. */
export function serverKey(master: Buffer): Buffer {
  if (master.length !== KEY_BYTES) throw new Error("the vault's master key must be 32 bytes");
  return Buffer.from(hkdfSync("sha256", master, Buffer.from("server", "utf8"), Buffer.from("gooko-server-vault-v1", "utf8"), KEY_BYTES));
}

const aad = (userId: string, name: string) => Buffer.from(`gooko-vault:v1:${userId}:${name}`, "utf8");
const serverAad = (name: string) => Buffer.from(`gooko-vault:v1:server:${name}`, "utf8");

function sealWithAad(key: Buffer, aadBytes: Buffer, value: string, now: number): SealedSecret {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadBytes);
  const plain = Buffer.from(value, "utf8");
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  plain.fill(0);
  return { iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64"), updatedAt: now };
}

function openWithAad(key: Buffer, aadBytes: Buffer, name: string, sealed: SealedSecret): string {
  const iv = Buffer.from(sealed.iv, "base64");
  const tag = Buffer.from(sealed.tag, "base64");
  // A short tag would weaken the check: only the full 16 bytes are accepted.
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw clientError(`The saved value of ${name} is damaged`, `已保存的 ${name} 已损坏，无法读取`);
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aadBytes);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw clientError(`The saved value of ${name} does not open with this install’s vault key`, `当前服务的密钥无法解密已保存的 ${name}`);
  }
}

/** Seals a value with a fresh random IV (never reused: a new one on every write). */
export function seal(key: Buffer, userId: string, name: string, value: string, now: number): SealedSecret {
  return sealWithAad(key, aad(userId, name), value, now);
}

/** Opens a sealed value; a wrong key, person, name or any changed byte throws (the message names none of them). */
export function open(key: Buffer, userId: string, name: string, sealed: SealedSecret): string {
  return openWithAad(key, aad(userId, name), name, sealed);
}

/** Seals a server-scoped value (unreachable by per-user secret-get). */
export function sealServer(key: Buffer, name: string, value: string, now: number): SealedSecret {
  return sealWithAad(key, serverAad(name), value, now);
}

/** Opens a server-scoped sealed value. */
export function openServer(key: Buffer, name: string, sealed: SealedSecret): string {
  return openWithAad(key, serverAad(name), name, sealed);
}

/** Names a master key without saying anything of it: which key a vault file was sealed with. */
export function keyIdOf(master: Buffer): string {
  return createHmac("sha256", master).update("gooko-vault-key-id").digest("hex").slice(0, 16);
}

export function isSealed(value: unknown): value is SealedSecret {
  const v = value as Partial<SealedSecret> | null;
  return (
    Boolean(v) &&
    typeof v === "object" &&
    typeof v?.iv === "string" &&
    typeof v.tag === "string" &&
    typeof v.ciphertext === "string" &&
    typeof v.updatedAt === "number"
  );
}
