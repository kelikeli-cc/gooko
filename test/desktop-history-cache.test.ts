import assert from "node:assert/strict";
import { closeSync, fstatSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { mergeSnapshotEntries } from "../apps/desktop/src/historyMerge.ts";
import type { ProjectedEntry } from "../src/protocol.ts";

const require = createRequire(import.meta.url);
const { HistoryCache, contiguousRuns } = require("../apps/desktop/electron/history-cache.ts") as {
  HistoryCache: new (
    dbPath: string,
    options?: { maxBytes?: number },
  ) => {
    bindDevice(deviceId: string, generation?: string): void;
    save(conversation: string, epoch: number, entries: ProjectedEntry[], total?: number, mediaRev?: number): void;
    replaceEntries(conversation: string, epoch: number, entries: ProjectedEntry[], mediaRev?: number): void;
    adoptEpoch(conversation: string, epoch: number, mediaRev?: number): void;
    loadLatest(conversation: string, limit?: number): { epoch: number; total: number; mediaRev: number; entries: ProjectedEntry[] } | undefined;
    loadOlder(conversation: string, epoch: number, beforeSeq: number, limit?: number): ProjectedEntry[] | undefined;
    searchLocal(
      query: string,
      options?: { conversationIds?: string[]; limit?: number },
    ): {
      query: string;
      tookMs: number;
      messages: { conversationId: string; seq: number; snippet: string; highlights: [number, number][] }[];
      totalMessages?: number;
    };
    cachedRanges(conversation: string, epoch: number): { minSeq: number; maxSeq: number }[];
    totalCachedBytes(): number;
    clearAll(): void;
    close(): void;
  };
  contiguousRuns: (sortedSeqs: number[]) => { minSeq: number; maxSeq: number }[];
};

const makeEntries = (start: number, end: number, padBytes = 0): ProjectedEntry[] => {
  const out: ProjectedEntry[] = [];
  const text = padBytes > 0 ? "x".repeat(padBytes) : "hello";
  for (let seq = start; seq <= end; seq += 1) {
    out.push({ seq, id: `m-${seq}`, kind: "user", text: `${text}-${seq}` });
  }
  return out;
};

describe("Desktop HistoryCache", () => {
  it("merges contiguous ranges, serves cached older pages, and detects uncached holes", () => {
    const cache = new HistoryCache(":memory:");
    try {
      assert.deepEqual(contiguousRuns([1, 2, 3, 7, 8, 10]), [
        { minSeq: 1, maxSeq: 3 },
        { minSeq: 7, maxSeq: 8 },
        { minSeq: 10, maxSeq: 10 },
      ]);

      // Save newest snapshot [51..100] and an older disconnected window [1..20].
      cache.save("conv-1", 1, makeEntries(51, 100), 100);
      cache.save("conv-1", 1, makeEntries(1, 20), 100);
      assert.deepEqual(cache.cachedRanges("conv-1", 1), [
        { minSeq: 1, maxSeq: 20 },
        { minSeq: 51, maxSeq: 100 },
      ]);

      // Cold-start loadLatest serves the newest contiguous range.
      const latest = cache.loadLatest("conv-1", 30);
      assert.ok(latest);
      assert.equal(latest.epoch, 1);
      assert.equal(latest.total, 100);
      assert.equal(latest.entries.length, 30);
      assert.equal(latest.entries[0]?.seq, 71);
      assert.equal(latest.entries[29]?.seq, 100);

      // Older page within [51..70] hits cache.
      const hit = cache.loadOlder("conv-1", 1, 71, 25);
      assert.ok(hit);
      assert.equal(hit.length, 20);
      assert.equal(hit[0]?.seq, 51);
      assert.equal(hit[19]?.seq, 70);

      // seq 50 is inside the uncached hole [21..50] -> must return undefined so renderer fetches from server.
      assert.equal(cache.loadOlder("conv-1", 1, 51, 50), undefined);

      // Filling the hole [21..50] merges all three ranges into [1..100].
      cache.save("conv-1", 1, makeEntries(21, 50));
      assert.deepEqual(cache.cachedRanges("conv-1", 1), [{ minSeq: 1, maxSeq: 100 }]);
      const bridged = cache.loadOlder("conv-1", 1, 51, 40);
      assert.ok(bridged);
      assert.equal(bridged.length, 40);
      assert.equal(bridged[0]?.seq, 11);
      assert.equal(bridged[39]?.seq, 50);
    } finally {
      cache.close();
    }
  });

  it("keeps the cached history for a reconnect's delta under a new epoch", () => {
    const cache = new HistoryCache(":memory:");
    try {
      cache.save("conv-1", 3, makeEntries(1, 30), 30);
      // Pi restarted (or the server did, counting from 0 again); the delta matched the last cached entry.
      cache.adoptEpoch("conv-1", 0);
      cache.save("conv-1", 0, makeEntries(31, 31), 31);
      assert.deepEqual(cache.cachedRanges("conv-1", 0), [{ minSeq: 1, maxSeq: 31 }]);
      assert.deepEqual(
        cache.loadOlder("conv-1", 0, 31, 5)?.map((e) => e.seq),
        [26, 27, 28, 29, 30],
      );
    } finally {
      cache.close();
    }
  });

  it("wipes stale rows on epoch change and on switching paired device", () => {
    const cache = new HistoryCache(":memory:");
    try {
      cache.bindDevice("device-a");
      cache.save("conv-1", 1, makeEntries(1, 30), 30);
      assert.equal(cache.loadOlder("conv-1", 1, 20, 10)?.length, 10);

      // Epoch bump drops epoch 1 rows atomically.
      cache.save("conv-1", 2, makeEntries(1, 5), 5);
      assert.deepEqual(cache.cachedRanges("conv-1", 1), []);
      assert.deepEqual(cache.cachedRanges("conv-1", 2), [{ minSeq: 1, maxSeq: 5 }]);
      assert.equal(cache.loadOlder("conv-1", 1, 20, 10), undefined);

      // Binding a different device clears the whole cache.
      cache.bindDevice("device-b");
      assert.equal(cache.loadLatest("conv-1"), undefined);
      assert.equal(cache.totalCachedBytes(), 0);
    } finally {
      cache.close();
    }
  });

  it("evicts least-recently-used other conversations when over budget", () => {
    const cache = new HistoryCache(":memory:", { maxBytes: 40 * 1024 });
    try {
      cache.save("old-conv", 1, makeEntries(1, 20, 1500), 20);
      // Large batch >= 256 KB isn't needed; 20 writes triggers prune check.
      for (let i = 1; i <= 20; i += 1) {
        cache.save("active-conv", 1, makeEntries(i, i, 1500), i);
      }
      assert.equal(cache.loadLatest("old-conv"), undefined);
      assert.ok(cache.loadLatest("active-conv"));
    } finally {
      cache.close();
    }
  });

  it("keeps the byte count exact while evicting conversations and old ranges", () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-history-cache-"));
    const file = join(dir, "history-cache.sqlite");
    const maxBytes = 200 * 1024;
    const cache = new HistoryCache(file, { maxBytes });
    try {
      for (let k = 0; k < 8; k += 1) cache.save(`old-${k}`, 1, makeEntries(1, 10, 1500), 10);
      // Three separate ranges in the active conversation, so eviction also drops its oldest ranges.
      cache.save("active", 1, makeEntries(1, 40, 1500), 500);
      cache.save("active", 1, makeEntries(101, 140, 1500), 500);
      for (let seq = 201; seq <= 300; seq += 5) cache.save("active", 1, makeEntries(seq, seq + 4, 1500), 500);

      assert.equal(cache.loadLatest("old-0"), undefined);
      const ranges = cache.cachedRanges("active", 1);
      assert.ok(ranges[0]!.minSeq > 1, "the oldest range of the active conversation was evicted");
      assert.equal(ranges.at(-1)?.maxSeq, 300);
      const counted = cache.totalCachedBytes();
      cache.close();
      // A reopened cache sums the table again: the running count must agree with it.
      const reopened = new HistoryCache(file, { maxBytes });
      try {
        assert.equal(reopened.totalCachedBytes(), counted);
      } finally {
        reopened.close();
      }
    } finally {
      cache.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports local offline search across cached entries with snippet highlights", () => {
    const cache = new HistoryCache(":memory:");
    try {
      cache.save(
        "main",
        1,
        [
          { seq: 1, id: "m1", kind: "user", text: "帮我查一下季度规划" },
          { seq: 2, id: "m2", kind: "assistant", parts: [{ type: "text", text: "整理好了季度路线图，版本 8.8" }] },
        ],
        2,
      );
      const res = cache.searchLocal("季度路线图", { conversationIds: ["main"] });
      assert.equal(res.totalMessages, 1);
      assert.equal(res.messages.length, 1);
      assert.equal(res.messages[0]?.seq, 2);
      const [s, e] = res.messages[0]!.highlights[0]!;
      assert.equal(res.messages[0]!.snippet.slice(s, e), "季度路线图");

      // In-place `replaceEntries` updates payload, search index (including file names), byte size, and mediaRev without adding holes.
      const fileId = "a".repeat(64);
      cache.replaceEntries(
        "main",
        1,
        [
          {
            seq: 2,
            id: "m2",
            kind: "assistant",
            parts: [{ type: "text", text: `报告见 [design.pdf](gooko://files/${fileId})` }],
            files: { [fileId]: { id: fileId, name: "quarterly-design.pdf", mediaType: "application/pdf", size: 2048 } },
          },
          // Uncached seq must be ignored (never creates holes).
          { seq: 99, id: "m99", kind: "user", text: "ghost" },
        ],
        7,
      );
      const latest = cache.loadLatest("main", 10);
      assert.equal(latest?.mediaRev, 7);
      assert.equal(latest?.entries.length, 2);
      // Within one project's conversations: another's newer hits neither show nor use up the limit.
      cache.save("other", 1, [{ seq: 1, id: "o1", kind: "user", text: "quarterly-design.pdf again" }], 1);
      assert.deepEqual(
        cache.searchLocal("quarterly", { conversationIds: ["main"], limit: 1 }).messages.map((m) => m.conversationId),
        ["main"],
      );
      assert.deepEqual(cache.searchLocal("quarterly", { conversationIds: [] }).messages, [], "a project without conversations has no messages");

      const fileHit = cache.searchLocal("quarterly-design.pdf", { conversationIds: ["main"] });
      assert.equal(fileHit.messages.length, 1);
      assert.equal(fileHit.messages[0]?.seq, 2);
    } finally {
      cache.close();
    }
  });
});

describe("Desktop HistoryCache device and history generation", () => {
  it("keeps the cache across reconnects and drops it when the server's history generation changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-history-cache-"));
    const file = join(dir, "history-cache.sqlite");
    let cache = new HistoryCache(file);
    try {
      // connect (device only), then welcome (device and generation), as main.ts does
      cache.bindDevice("device-1");
      cache.bindDevice("device-1", "g1");
      cache.save("conv-1", 1, makeEntries(1, 5), 5);
      cache.close();
      cache = new HistoryCache(file);
      cache.bindDevice("device-1");
      cache.bindDevice("device-1", "g1");
      assert.equal(cache.loadLatest("conv-1")?.entries.length, 5);
      cache.bindDevice("device-1", "g2");
      assert.equal(cache.loadLatest("conv-1"), undefined);
    } finally {
      cache.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Desktop HistoryCache damaged file", () => {
  it("rebuilds a file that is not a database instead of failing every call", () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-history-cache-"));
    const file = join(dir, "history-cache.sqlite");
    writeFileSync(file, Buffer.alloc(8192, 0x41));
    const cache = new HistoryCache(file);
    try {
      cache.bindDevice("device-1");
      cache.save("conv-1", 1, makeEntries(1, 5), 5);
      assert.equal(cache.loadLatest("conv-1")?.entries.length, 5);
    } finally {
      cache.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drops a cache written by another version of the cache instead of converting it", () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-history-cache-"));
    const file = join(dir, "history-cache.sqlite");
    let cache = new HistoryCache(file);
    try {
      cache.bindDevice("device-1");
      cache.save("conv-1", 1, makeEntries(1, 5), 5);
      assert.equal(cache.loadLatest("conv-1")?.entries.length, 5);
      cache.close();
      const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
      const raw = new DatabaseSync(file);
      raw.exec("PRAGMA user_version = 0");
      raw.close();

      cache = new HistoryCache(file);
      cache.bindDevice("device-1");
      assert.equal(cache.loadLatest("conv-1"), undefined);
      cache.save("conv-1", 1, makeEntries(1, 3), 3);
      assert.equal(cache.loadLatest("conv-1")?.entries.length, 3);
    } finally {
      cache.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rebuilds after pages are damaged and keeps the device binding", () => {
    const dir = mkdtempSync(join(tmpdir(), "gooko-history-cache-"));
    const file = join(dir, "history-cache.sqlite");
    let cache = new HistoryCache(file);
    try {
      cache.bindDevice("device-1");
      for (let k = 0; k < 40; k += 1) cache.save(`conv-${k}`, 1, makeEntries(1, 50, 3000), 50);
      cache.close();
      for (const suffix of ["-wal", "-shm"]) rmSync(`${file}${suffix}`, { force: true });
      const fd = openSync(file, "r+");
      assert.ok(fstatSync(fd).size > 4096 * 60);
      writeSync(fd, Buffer.alloc(4096 * 40, 0xff), 0, 4096 * 40, 4096 * 3);
      closeSync(fd);

      cache = new HistoryCache(file);
      cache.bindDevice("device-1");
      assert.equal(cache.loadLatest("conv-3"), undefined);
      cache.save("conv-3", 1, makeEntries(1, 5), 5);
      assert.equal(cache.loadLatest("conv-3")?.entries.length, 5);

      // The rebuilt file still knows its device: another host's pairing wipes it.
      cache.close();
      cache = new HistoryCache(file);
      cache.bindDevice("device-2");
      assert.equal(cache.loadLatest("conv-3"), undefined);
    } finally {
      cache.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("mergeSnapshotEntries", () => {
  it("preserves already-paged older entries when epoch matches and ranges overlap", () => {
    const prev = { loaded: true, epoch: 3, entries: makeEntries(1, 100) };
    const incoming = { epoch: 3, entries: makeEntries(60, 105) };
    const merged = mergeSnapshotEntries(prev, incoming);
    assert.equal(merged.length, 105);
    assert.equal(merged[0]?.seq, 1);
    assert.equal(merged[104]?.seq, 105);
  });

  it("replaces entries when epoch changes or ranges do not overlap", () => {
    const prev = { loaded: true, epoch: 2, entries: makeEntries(1, 50) };
    const diffEpoch = mergeSnapshotEntries(prev, { epoch: 3, entries: makeEntries(40, 60) });
    assert.equal(diffEpoch[0]?.seq, 40);

    const disjoint = mergeSnapshotEntries({ loaded: true, epoch: 3, entries: makeEntries(1, 50) }, { epoch: 3, entries: makeEntries(60, 100) });
    assert.equal(disjoint[0]?.seq, 60);
  });
});
