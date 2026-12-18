// Content-addressed disk LRU cache for immutable SHA-256 files and thumbnails (`<key>.bin` + `<key>.json`).
import fs from "node:fs";
import path from "node:path";

export const MAX_DISK_CACHE_BYTES = 200 * 1024 * 1024;
const PRUNE_TARGET_BYTES = 160 * 1024 * 1024;
const PRUNE_INTERVAL_WRITES = 16;

/** What the response headers of a kept file need beyond its type. */
export interface CachedFileExtra {
  readonly contentDisposition?: string;
  readonly csp?: string;
}

/** A file on disk in the cache. */
export interface CachedDiskFile extends CachedFileExtra {
  readonly file: string;
  readonly mimeType: string;
  readonly size: number;
}

/** A file that was fetched but could not be kept (the cache was cleared meanwhile, or the write failed). */
export interface UncachedFile extends CachedFileExtra {
  readonly buffer: Buffer<ArrayBuffer>;
  readonly mimeType: string;
  readonly size: number;
}

/** What a fetcher hands `getOrFetch`. */
export interface FetchedFile extends CachedFileExtra {
  readonly buffer: Buffer<ArrayBuffer>;
  readonly mimeType: string;
}

/** A file to answer with: on disk when it was kept, in memory when it could not be. */
export type CachedEntry = (CachedDiskFile & { readonly buffer?: undefined }) | (UncachedFile & { readonly file?: undefined });
export type CacheLookup = CachedEntry & { readonly fromCache: boolean };

export class FileDiskCache {
  #dir: string;
  #maxBytes: number;
  #writes = 0;
  #generation = 0;
  #pruning = false;
  #inFlight = new Map<string, Promise<CacheLookup>>();

  constructor(dir: string, maxBytes = MAX_DISK_CACHE_BYTES) {
    this.#dir = dir;
    this.#maxBytes = maxBytes;
  }

  get generation(): number {
    return this.#generation;
  }

  #paths(key: string): { bin: string; meta: string } {
    return {
      bin: path.join(this.#dir, `${key}.bin`),
      meta: path.join(this.#dir, `${key}.json`),
    };
  }

  async get(key: string): Promise<CachedDiskFile | undefined> {
    const { bin, meta } = this.#paths(key);
    try {
      const [metaText, stat] = await Promise.all([fs.promises.readFile(meta, "utf8"), fs.promises.stat(bin)]);
      const info: { mimeType?: unknown; contentDisposition?: unknown; csp?: unknown } | null = JSON.parse(metaText);
      if (!stat.isFile() || stat.size === 0 || typeof info?.mimeType !== "string") return undefined;
      if (Date.now() - stat.mtimeMs > 3_600_000) {
        const now = new Date();
        void fs.promises.utimes(bin, now, now).catch(() => undefined);
      }
      return {
        file: bin,
        mimeType: info.mimeType,
        size: stat.size,
        contentDisposition: typeof info.contentDisposition === "string" ? info.contentDisposition : undefined,
        csp: typeof info.csp === "string" ? info.csp : undefined,
      };
    } catch {
      return undefined;
    }
  }

  async put(
    key: string,
    buffer: Buffer,
    mimeType: string,
    expectedGen = this.#generation,
    extra: CachedFileExtra | undefined = undefined,
  ): Promise<CachedDiskFile | undefined> {
    if (expectedGen !== this.#generation) return undefined;
    const { bin, meta } = this.#paths(key);
    const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
    const tmpBin = `${bin}.${suffix}.tmp`;
    const tmpMeta = `${meta}.${suffix}.tmp`;
    const metaPayload: { mimeType: string; size: number; contentDisposition?: string; csp?: string } = {
      mimeType,
      size: buffer.length,
      ...(typeof extra?.contentDisposition === "string" ? { contentDisposition: extra.contentDisposition } : {}),
      ...(typeof extra?.csp === "string" ? { csp: extra.csp } : {}),
    };
    try {
      await fs.promises.mkdir(this.#dir, { recursive: true, mode: 0o700 });
      await Promise.all([fs.promises.writeFile(tmpBin, buffer, { mode: 0o600 }), fs.promises.writeFile(tmpMeta, JSON.stringify(metaPayload), { mode: 0o600 })]);
      if (expectedGen !== this.#generation) {
        await Promise.all([fs.promises.rm(tmpBin, { force: true }).catch(() => undefined), fs.promises.rm(tmpMeta, { force: true }).catch(() => undefined)]);
        return undefined;
      }
      await fs.promises.rename(tmpBin, bin);
      await fs.promises.rename(tmpMeta, meta);
      this.#writes += 1;
      if (this.#writes % PRUNE_INTERVAL_WRITES === 0) void this.pruneAsync();
      return {
        file: bin,
        mimeType,
        size: buffer.length,
        contentDisposition: metaPayload.contentDisposition,
        csp: metaPayload.csp,
      };
    } catch {
      await Promise.all([fs.promises.rm(tmpBin, { force: true }).catch(() => undefined), fs.promises.rm(tmpMeta, { force: true }).catch(() => undefined)]);
      return undefined;
    }
  }

  async getOrFetch(key: string, fetcher: () => Promise<FetchedFile>): Promise<CacheLookup> {
    const gen = this.#generation;
    const hit = await this.get(key);
    if (hit) return { ...hit, fromCache: true };
    if (gen !== this.#generation) {
      const fetched = await fetcher();
      return {
        buffer: fetched.buffer,
        mimeType: fetched.mimeType,
        size: fetched.buffer.length,
        contentDisposition: fetched.contentDisposition,
        csp: fetched.csp,
        fromCache: false,
      };
    }
    let job = this.#inFlight.get(key);
    if (!job) {
      job = Promise.resolve()
        .then(async (): Promise<CacheLookup> => {
          const fetched = await fetcher();
          const stored = await this.put(key, fetched.buffer, fetched.mimeType, gen, {
            contentDisposition: fetched.contentDisposition,
            csp: fetched.csp,
          });
          return stored
            ? { ...stored, fromCache: false }
            : {
                buffer: fetched.buffer,
                mimeType: fetched.mimeType,
                size: fetched.buffer.length,
                contentDisposition: fetched.contentDisposition,
                csp: fetched.csp,
                fromCache: false,
              };
        })
        .finally(() => {
          if (this.#inFlight.get(key) === job) this.#inFlight.delete(key);
        });
      this.#inFlight.set(key, job);
    }
    return await job;
  }

  async pruneAsync(): Promise<void> {
    if (this.#pruning) return;
    this.#pruning = true;
    const gen = this.#generation;
    try {
      const names = await fs.promises.readdir(this.#dir).catch((): string[] => []);
      const entries: { bin: string; meta: string; size: number; mtimeMs: number }[] = [];
      let total = 0;
      for (const name of names) {
        if (!name.endsWith(".bin")) continue;
        const bin = path.join(this.#dir, name);
        try {
          const stat = await fs.promises.stat(bin);
          total += stat.size;
          entries.push({ bin, meta: bin.replace(/\.bin$/, ".json"), size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {}
      }
      if (gen !== this.#generation || total <= this.#maxBytes) return;
      entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
      const target = Math.min(PRUNE_TARGET_BYTES, Math.floor(this.#maxBytes * 0.8));
      for (const item of entries) {
        if (gen !== this.#generation || total <= target) break;
        await fs.promises.rm(item.bin, { force: true }).catch(() => undefined);
        await fs.promises.rm(item.meta, { force: true }).catch(() => undefined);
        total -= item.size;
      }
    } finally {
      this.#pruning = false;
    }
  }

  clearAll(): void {
    this.#generation += 1;
    this.#inFlight.clear();
    try {
      fs.rmSync(this.#dir, { recursive: true, force: true });
    } catch {}
  }
}
