// Facts about folders that may sit on a slow volume (the code folder is often an external disk), which the server asks
// for synchronously all the time: every project list, access check and timer. A read that waits on a stalled volume
// holds the event loop, and with it every connection. So each fact is read from the disk once, then answered from
// memory and refreshed in the background with asynchronous calls (which wait on a thread pool, not the event loop).
// What a person is waiting on (creating a session, archiving one) still reads the disk itself.

interface Fact {
  value: unknown;
  at: number;
  refreshing: boolean;
}

const facts = new Map<string, Fact>();

export interface DiskFactOptions<T> {
  /** After this long the next ask starts a background refresh; the ask itself is answered with what is known. */
  readonly maxAgeMs: number;
  /** The first read, when nothing is known yet. */
  readonly readSync: () => T;
  readonly read: () => Promise<T>;
  /** The background refresh found another value than the one known. */
  readonly onChange?: (value: T) => void;
  readonly now?: number;
}

export function diskFact<T>(key: string, options: DiskFactOptions<T>): T {
  const now = options.now ?? Date.now();
  let fact = facts.get(key);
  if (!fact) {
    fact = { value: options.readSync(), at: now, refreshing: false };
    facts.set(key, fact);
    return fact.value as T;
  }
  if (now - fact.at >= options.maxAgeMs && !fact.refreshing) {
    const current = fact;
    current.refreshing = true;
    void options
      .read()
      .then((value) => {
        // Set or forgotten meanwhile: that is newer than what this read saw.
        if (facts.get(key) !== current) return;
        const changed = !Object.is(current.value, value);
        current.value = value;
        current.at = Date.now();
        if (changed) options.onChange?.(value);
      })
      .catch(() => {
        // Could not be read: what is known stays, and the next try waits its turn like any other.
        current.at = Date.now();
      })
      .finally(() => {
        current.refreshing = false;
      });
  }
  return fact.value as T;
}

/** What the server itself just made true (it wrote or removed the thing): known without reading the disk. */
export function setDiskFact<T>(key: string, value: T, now = Date.now()): void {
  facts.set(key, { value, at: now, refreshing: false });
}

/** Forgets facts (all, or those whose key starts with `prefix`): the next ask reads the disk. */
export function forgetDiskFacts(prefix = ""): void {
  for (const key of [...facts.keys()]) if (key.startsWith(prefix)) facts.delete(key);
}
