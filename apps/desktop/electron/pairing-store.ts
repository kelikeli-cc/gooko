// The pairing with a server (addresses, certificate fingerprint, device token), kept in userData encrypted with
// safeStorage (the macOS keychain).
import fs from "node:fs";
import type { SafeStorage } from "electron";
import type { Pairing } from "./transport.ts";

export function createPairingStore(safeStorage: Pick<SafeStorage, "decryptStringAsync" | "encryptStringAsync">, file: () => string) {
  // Encrypting and decrypting take a while, and a save or a load may be overtaken by a newer save or by `clear`: the
  // last call wins, and what was overtaken neither writes nor is believed.
  let latest = 0;
  /** The addresses in the file, once a save or a load has shown them. */
  let known: readonly string[] | undefined;

  async function save(pairing: Pairing): Promise<void> {
    const mine = ++latest;
    const target = file();
    const tmp = `${target}.tmp.${process.pid}.${mine}`;
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(pairing));
    if (mine !== latest) return;
    try {
      fs.writeFileSync(tmp, encrypted, { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, target);
    } catch (error) {
      fs.rmSync(tmp, { force: true });
      throw error;
    }
    known = pairing.urls;
  }

  /** The stored pairing, or nothing when there is none, it cannot be read, or a save or `clear` came meanwhile. */
  async function load(): Promise<Pairing | undefined> {
    const mine = latest;
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(fs.readFileSync(file()));
      if (mine !== latest) return undefined;
      const pairing = JSON.parse(result) as Pairing;
      known = pairing.urls;
      if (shouldReEncrypt) await save(pairing);
      return pairing;
    } catch {
      return undefined;
    }
  }

  /**
   * Saves the pairing with the addresses its connection now knows, when one of them is not in the file: the host
   * announces addresses the pairing link did not carry (another network, a mesh VPN). A save that failed (a locked
   * keychain, a full disk) leaves them unknown, so the next `welcome` tries again. True when there was something to
   * save.
   */
  function learn(pairing: Pairing, urls: readonly string[]): boolean {
    const have = known ?? pairing.urls ?? [];
    if (urls.every((url) => have.includes(url))) return false;
    void save({ ...pairing, urls }).catch(() => undefined);
    return true;
  }

  function clear(): void {
    latest += 1;
    known = undefined;
    fs.rmSync(file(), { force: true });
  }

  return { load, save, learn, clear };
}
