// Pi keeps the models of a provider in `models-store.json` and locks it for the milliseconds it reads or writes it. An
// agent killed in that moment leaves the lock, and Pi takes it for a live one for 30 s: no agent of that person starts.
import { rmSync, statSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const HELD_MS = 1_000;

/** Waits for the lock to be let go of, and removes one that nobody holds any more. */
export async function clearCatalogLock(piDir: string): Promise<void> {
  const lock = `${piDir}/models-store.json.lock`;
  for (;;) {
    const taken = statSync(lock, { throwIfNoEntry: false });
    if (!taken) return;
    if (Date.now() - taken.mtimeMs > HELD_MS) return rmSync(lock, { recursive: true, force: true });
    await delay(50);
  }
}
