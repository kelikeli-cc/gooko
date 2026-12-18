// What the vault looks like on this install, for `vault status` and doctor: where the key is, whether it is there and
// is the one the files were sealed with, and what each person has sealed.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { keyIdOf } from "./crypto.ts";
import { readVaultFile, serverVaultFileOf, vaultFileOf } from "./envelope.ts";
import { KeychainNotHere, type MasterKeyStore } from "./master-key.ts";

export interface VaultPersonStatus {
  readonly userId: string;
  readonly sealed: number;
  readonly keyVersion?: number;
  readonly keyId?: string;
  /** The vault file does not read. */
  readonly error?: string;
}

export interface VaultStatus {
  readonly kind: MasterKeyStore["kind"];
  readonly where: string;
  /** Each key version in use (1 when nothing is sealed): there, not made yet (false), or what is wrong with it. */
  readonly keys: readonly { readonly version: number; readonly present: boolean | string; readonly notHere?: boolean }[];
  readonly people: readonly VaultPersonStatus[];
  /** Server-scoped secrets (push keys, APNs provider key), when present. */
  readonly server?: { readonly sealed: number; readonly keyVersion?: number; readonly keyId?: string; readonly error?: string };
}

export function vaultStatus(root: string, store: MasterKeyStore): VaultStatus {
  let ids: string[] = [];
  try {
    ids = readdirSync(join(root, "users"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {}
  const persons = ids.flatMap((userId): VaultPersonStatus[] => {
    try {
      const file = readVaultFile(vaultFileOf(root, userId));
      if (!file) return [];
      return [{ userId, sealed: Object.keys(file.entries).length, keyVersion: file.keyVersion, ...(file.keyId ? { keyId: file.keyId } : {}) }];
    } catch (error) {
      return [{ userId, sealed: 0, error: error instanceof Error ? error.message : String(error) }];
    }
  });
  let serverStatus: VaultStatus["server"];
  try {
    const serverFile = readVaultFile(serverVaultFileOf(root));
    if (serverFile) {
      const sealedCount = Object.keys(serverFile.entries).length;
      serverStatus = {
        sealed: sealedCount,
        keyVersion: serverFile.keyVersion,
        ...(serverFile.keyId ? { keyId: serverFile.keyId } : {}),
      };
    }
  } catch (error) {
    serverStatus = { sealed: 0, error: error instanceof Error ? error.message : String(error) };
  }
  const inUse = [
    ...persons.filter((p) => p.sealed > 0).map((p) => ({ label: `${p.userId}'s`, keyVersion: p.keyVersion ?? 1, keyId: p.keyId })),
    ...(serverStatus && serverStatus.sealed > 0 ? [{ label: "server", keyVersion: serverStatus.keyVersion ?? 1, keyId: serverStatus.keyId }] : []),
  ];
  const versions = [...new Set(inUse.map((p) => p.keyVersion))].sort((a, b) => a - b);
  const keys = (versions.length ? versions : [1]).map((version) => {
    try {
      // Reading the key (no prompt: `security` made the item) tells a wrong key from the right one.
      const key = store.read(version);
      if (!key) return { version, present: false };
      const id = keyIdOf(key);
      key.fill(0);
      const other = inUse.find((p) => p.keyVersion === version && p.keyId && p.keyId !== id);
      return { version, present: other ? `the key found (id ${id}) is not the one ${other.label} secrets were sealed with (id ${other.keyId})` : true };
    } catch (error) {
      return { version, present: error instanceof Error ? error.message : String(error), ...(error instanceof KeychainNotHere ? { notHere: true } : {}) };
    }
  });
  return { kind: store.kind, where: store.where, keys, people: persons, ...(serverStatus ? { server: serverStatus } : {}) };
}
