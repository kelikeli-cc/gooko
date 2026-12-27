import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import diagnostics from "node:diagnostics_channel";
import { readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { WebSocket } from "ws";
import { ConversationHost } from "../src/conversations.ts";
import { writeBlobBufferSync } from "../src/files/blobs.ts";
import { parseByteRange } from "../src/files/http-range.ts";
import { archiveHostFileSync } from "../src/files/ingest.ts";
import { MAX_UPLOAD_BYTES, pngHasAlpha } from "../src/files/types.ts";
import { LiveDeltaCoalescer } from "../src/live-coalesce.ts";
import { PROTOCOL_VERSION } from "../src/protocol.ts";
import { startServer } from "../src/server.ts";
import { ensureTlsIdentity } from "../src/tls.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const require = createRequire(import.meta.url);
const { openAny, orderCandidateUrls } = require("../apps/desktop/electron/transport.ts") as {
  openAny: (
    urls: string[],
    fp: string,
    isAborted?: () => boolean,
    signal?: AbortSignal,
    rtt?: Map<string, number>,
    staggerMs?: number,
  ) => Promise<{ socket: WebSocket; url: string; rttMs: number }>;
  orderCandidateUrls: (urls: string[], rtt?: Map<string, number>) => string[];
};
const { destroyPinnedAgents, FileDiskCache, openPinnedHttps, unbracketHost, uploadBinaryPinned } = require("../apps/desktop/electron/file-proxy.ts") as {
  destroyPinnedAgents: () => void;
  FileDiskCache: new (
    dir: string,
    maxBytes?: number,
  ) => {
    get: (k: string) => Promise<{ file: string; mimeType: string; size: number; csp?: string; contentDisposition?: string } | undefined>;
    put: (
      k: string,
      b: Buffer,
      m: string,
      expectedGen?: number,
      extra?: { csp?: string; contentDisposition?: string },
    ) => Promise<{ file: string; mimeType: string; size: number } | undefined>;
    getOrFetch: (
      k: string,
      fn: () => Promise<{ buffer: Buffer; mimeType: string }>,
    ) => Promise<{ file?: string; buffer?: Buffer; mimeType: string; size: number; fromCache: boolean }>;
    pruneAsync: () => Promise<void>;
    clearAll: () => void;
  };
  openPinnedHttps: (
    target: { baseUrl: string; fp: string; token: string },
    opts: { method?: string; reqPath: string; headers?: Record<string, string>; timeoutMs?: number },
  ) => Promise<{ response: import("node:http").IncomingMessage }>;
  unbracketHost: (host: string) => string;
  uploadBinaryPinned: (
    target: { baseUrl: string; fp: string; token: string },
    opts: {
      conversation: string;
      name: string;
      mimeType?: string;
      bytes?: Uint8Array;
      filePath?: string;
      onProgress?: (p: number) => void;
      signal?: AbortSignal;
    },
  ) => Promise<{ id: string; name: string; mediaType: string; size: number }>;
};
const { createInitialSubscribeTracker } = require("../apps/desktop/electron/history-mirror.ts") as {
  createInitialSubscribeTracker: (
    getCache: () => { loadLatest: (c: string, n: number) => { mediaRev?: number; entries?: { seq: number; id?: string }[] } | undefined },
  ) => {
    noteSubscribe: (c: string) => void;
    noteUnsubscribe: (c: string) => void;
    build: () => { conversation: string; since?: { seq: number; entryId: string; mediaRev?: number } } | undefined;
    reconcileAfterWelcome: (sendUnsubscribe: (c: string) => void) => void;
    consumeIfRedundant: (c: string, hasSince?: boolean) => boolean;
    resetPiggyback: () => void;
    unsubscribed: (c: string) => void;
    clearAll: () => void;
  };
};

test("parseByteRange handles standard, open-ended, suffix, multi-range, and invalid ranges", () => {
  assert.equal(parseByteRange(undefined, 100), "none");
  assert.equal(parseByteRange("bytes=0-10, 20-30", 100), "none");
  assert.deepEqual(parseByteRange("bytes=0-9", 100), { start: 0, end: 9 });
  assert.deepEqual(parseByteRange("bytes=50-", 100), { start: 50, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-25", 100), { start: 75, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-500", 100), { start: 0, end: 99 });
  assert.deepEqual(parseByteRange("bytes=90-999", 100), { start: 90, end: 99 });
  assert.equal(parseByteRange("bytes=100-120", 100), "invalid");
  assert.equal(parseByteRange("bytes=20-10", 100), "invalid");
  assert.equal(parseByteRange("bytes=-0", 100), "invalid");
  assert.equal(parseByteRange("bytes=0-0", 0), "invalid");
  assert.equal(parseByteRange("bytes=0abc-10", 100), "invalid");
  assert.equal(parseByteRange("bytes=0-10xyz", 100), "invalid");
  assert.equal(MAX_UPLOAD_BYTES, 500 * 1024 * 1024);
  assert.equal(unbracketHost("[::1]"), "::1");
  assert.equal(unbracketHost("127.0.0.1"), "127.0.0.1");
});

test("pngHasAlpha walks PNG chunks past large PLTE/iCCP blocks to detect tRNS", () => {
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    return out;
  };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrIndexed = Buffer.alloc(13);
  ihdrIndexed[9] = 3; // indexed color (needs tRNS for alpha)
  const bigPlte = Buffer.alloc(300, 0x11);
  const trns = Buffer.from([0x00]);
  const idat = Buffer.from([0x00]);

  const fileWithTrns = join(scratch("png-alpha"), "indexed-trns.png");
  writeFileSync(fileWithTrns, Buffer.concat([sig, chunk("IHDR", ihdrIndexed), chunk("PLTE", bigPlte), chunk("tRNS", trns), chunk("IDAT", idat)]));
  assert.equal(pngHasAlpha(fileWithTrns), true);

  const fileOpaque = join(scratch("png-alpha"), "indexed-opaque.png");
  writeFileSync(fileOpaque, Buffer.concat([sig, chunk("IHDR", ihdrIndexed), chunk("PLTE", bigPlte), chunk("IDAT", idat)]));
  assert.equal(pngHasAlpha(fileOpaque), false);
});

test("LiveDeltaCoalescer merges adjacent deltas and flushes in strict FIFO order before control events", async () => {
  const emitted: unknown[] = [];
  const coalescer = new LiveDeltaCoalescer((_id, event) => emitted.push(event), 15);
  const delta = (type: "text_delta" | "thinking_delta", contentIndex: number, text: string) =>
    ({
      type: "message_update",
      assistantMessageEvent: { type, contentIndex, delta: text },
    }) as const;

  coalescer.push("c1", delta("text_delta", 0, "Hel"));
  coalescer.push("c1", delta("text_delta", 0, "lo "));
  coalescer.push("c1", delta("text_delta", 0, "world"));
  assert.equal(emitted.length, 0, "buffered within window");

  // Non-delta event must flush buffered text_delta first.
  coalescer.push("c1", { type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0 } });
  assert.equal(emitted.length, 2);
  assert.deepEqual(emitted[0], delta("text_delta", 0, "Hello world"));
  assert.deepEqual(emitted[1], { type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0 } });

  // Switching contentIndex or type flushes the prior delta immediately.
  coalescer.push("c1", delta("thinking_delta", 0, "a"));
  coalescer.push("c1", delta("thinking_delta", 0, "b"));
  coalescer.push("c1", delta("text_delta", 1, "c"));
  assert.equal(emitted.length, 3);
  assert.deepEqual(emitted[2], delta("thinking_delta", 0, "ab"));

  // Timer flushes the trailing delta automatically.
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(emitted.length, 4);
  assert.deepEqual(emitted[3], delta("text_delta", 1, "c"));
  coalescer.clearAll();
});

test("HTTPS binary /v1/files, Range, POST /v1/files, /v1/fs, pinned TLS rejection, and hello piggyback subscribe work end-to-end", async () => {
  const dir = scratch("http-files-e2e");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const entry1 = { id: "e1", type: "message", timestamp: new Date().toISOString(), message: { role: "user", content: [{ type: "text", text: "hi" }] } };
  const entry2 = { id: "e2", type: "message", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "text", text: "yo" }] } };
  store.appendEntries(TEST_MAIN, [entry1, entry2]);

  const bob = store.accounts.createMember("Bob");
  const ownerDev = store.registerDevice("OwnerMac");
  const bobCode = store.createPairingCode(bob.id);
  const bobRedeem = store.redeemPairingCode(bobCode, "BobMac");
  assert.equal(bobRedeem.ok, true);
  const bobToken = bobRedeem.ok ? bobRedeem.token : "";

  // Seed one stored image and one stored video owned by TEST_USER via CAS ingest.
  const pngBytes = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c4944415408d763f8cfc000000301010018dd8db00000000049454e44ae426082",
    "hex",
  );
  const imgBlob = writeBlobBufferSync(home, pngBytes);
  const imgId = imgBlob.id;
  assert.equal(imgId, createHash("sha256").update(pngBytes).digest("hex"));
  store.files.upsertFile({ id: imgId, sniffedType: "image/png", size: imgBlob.size, width: 1, height: 1 });
  store.files.insertRef({
    conversationId: TEST_MAIN,
    entryId: "e2",
    fileId: imgId,
    role: "markdown_media",
    name: "demo.png",
    mediaType: "image/png",
    sourcePath: "/tmp/demo.png",
  });

  const videoBytes = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ");
  const vidBlob = writeBlobBufferSync(home, videoBytes);
  const vidId = vidBlob.id;
  store.files.upsertFile({ id: vidId, sniffedType: "video/mp4", size: vidBlob.size });
  store.files.insertRef({
    conversationId: TEST_MAIN,
    entryId: "e2",
    fileId: vidId,
    role: "markdown_media",
    name: "demo.mp4",
    mediaType: "video/mp4",
    sourcePath: "/tmp/demo.mp4",
  });

  const probe = createNetServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-4-5" });
  const tls = ensureTlsIdentity(join(dir, "tls"));
  const server = await startServer({ host, store, tls, port, bind: "127.0.0.1", homeRoot: home.root });

  try {
    const baseUrl = `https://127.0.0.1:${port}`;
    const ownerTarget = { baseUrl, fp: tls.fingerprint, token: ownerDev.token };
    const bobTarget = { baseUrl, fp: tls.fingerprint, token: bobToken };

    // 1. Wrong fingerprint must fail before reading body.
    await assert.rejects(() => openPinnedHttps({ baseUrl, fp: "00:11:22", token: ownerDev.token }, { reqPath: `/v1/files/${imgId}` }), /fingerprint mismatch/);

    // 2. Owner downloads binary image + ETag 304; member gets 404 (multi-user ACL).
    const imgRes = await openPinnedHttps(ownerTarget, { reqPath: `/v1/files/${imgId}` });
    assert.equal(imgRes.response.statusCode, 200);
    assert.equal(imgRes.response.headers["content-type"], "image/png");
    const chunks: Buffer[] = [];
    for await (const c of imgRes.response) chunks.push(c as Buffer);
    assert.deepEqual(Buffer.concat(chunks), pngBytes);

    const etag = imgRes.response.headers.etag as string;
    const notMod = await openPinnedHttps(ownerTarget, { reqPath: `/v1/files/${imgId}`, headers: { "if-none-match": etag } });
    assert.equal(notMod.response.statusCode, 304);
    notMod.response.resume();

    const denied = await openPinnedHttps(bobTarget, { reqPath: `/v1/files/${imgId}` });
    assert.equal(denied.response.statusCode, 404);
    denied.response.resume();

    // 3. Video Range 206 Partial Content + 416 out-of-range.
    const partial = await openPinnedHttps(ownerTarget, { reqPath: `/v1/files/${vidId}`, headers: { range: "bytes=10-19" } });
    assert.equal(partial.response.statusCode, 206);
    assert.equal(partial.response.headers["content-range"], `bytes 10-19/${videoBytes.length}`);
    const pChunks: Buffer[] = [];
    for await (const c of partial.response) pChunks.push(c as Buffer);
    assert.equal(Buffer.concat(pChunks).toString("utf8"), "abcdefghij");

    const oob = await openPinnedHttps(ownerTarget, { reqPath: `/v1/files/${vidId}`, headers: { range: "bytes=999-1000" } });
    assert.equal(oob.response.statusCode, 416);
    oob.response.resume();

    // 4. Binary POST /v1/files streams raw bytes into CAS and enforces conversation ownership.
    const progress: number[] = [];
    const uploaded = await uploadBinaryPinned(ownerTarget, {
      conversation: TEST_MAIN,
      name: "hello.txt",
      mimeType: "text/plain",
      bytes: Buffer.from("binary-upload-payload"),
      onProgress: (p) => progress.push(p),
    });
    assert.equal(uploaded.size, 21);
    assert.equal(uploaded.name, "hello.txt");
    assert.equal(progress.at(-1), 1);

    const body = async (res: { response: AsyncIterable<unknown> }) => {
      const parts: Buffer[] = [];
      for await (const c of res.response) parts.push(c as Buffer);
      return Buffer.concat(parts).toString("utf8");
    };
    const uploadedRead = await openPinnedHttps(ownerTarget, { reqPath: `/v1/files/${uploaded.id}` });
    assert.equal(uploadedRead.response.statusCode, 200);
    assert.equal(await body(uploadedRead), "binary-upload-payload");

    await assert.rejects(
      () => uploadBinaryPinned(bobTarget, { conversation: TEST_MAIN, name: "x.txt", bytes: Buffer.from("nope") }),
      /Conversation not found|No such conversation|forbidden|HTTP 403/,
    );

    // 4b. GET /v1/fs streams live allowed files and denies unauthorized/cross-user paths; /v1/files/:id stays immutable after source deletion.
    const linked = join(dir, "交接.pdf");
    writeFileSync(linked, "%PDF-1.4 kept");
    const archived = archiveHostFileSync(home, store.files.db, realpathSync(linked), "markdown_file");
    assert.ok(archived.file);
    store.files.insertRef({
      conversationId: TEST_MAIN,
      entryId: "e2",
      fileId: archived.file.id,
      role: "markdown_file",
      name: archived.file.name,
      mediaType: archived.file.mediaType,
      sourcePath: linked,
    });
    const byPath = await openPinnedHttps(ownerTarget, { reqPath: `/v1/fs?kind=file&path=${encodeURIComponent(linked)}` });
    assert.equal(byPath.response.statusCode, 200);
    assert.equal(byPath.response.headers["x-gooko-path"], encodeURIComponent(realpathSync(linked)));
    assert.equal(await body(byPath), "%PDF-1.4 kept");
    for (const [target, targetPath] of [
      [bobTarget, linked],
      [bobTarget, pathToFileURL(linked).href],
      [ownerTarget, "/etc/hosts"],
    ] as const) {
      const refused = await openPinnedHttps(target, { reqPath: `/v1/fs?kind=file&path=${encodeURIComponent(targetPath)}` });
      assert.equal(refused.response.statusCode, 404);
      refused.response.resume();
    }
    rmSync(linked);
    const liveGone = await openPinnedHttps(ownerTarget, { reqPath: `/v1/fs?kind=file&path=${encodeURIComponent(linked)}` });
    assert.equal(liveGone.response.statusCode, 404);
    liveGone.response.resume();
    const kept = await openPinnedHttps(ownerTarget, { reqPath: `/v1/files/${archived.file.id}` });
    assert.equal(kept.response.statusCode, 200);
    assert.equal(kept.response.headers["content-type"], "application/pdf");
    assert.equal(await body(kept), "%PDF-1.4 kept");
    const keptDenied = await openPinnedHttps(bobTarget, { reqPath: `/v1/files/${archived.file.id}` });
    assert.equal(keptDenied.response.statusCode, 404);
    keptDenied.response.resume();

    // Reject directory path cleanly in uploadBinaryPinned and reject a Content-Length over the limit with 413 + no orphan .part.
    await assert.rejects(
      () => uploadBinaryPinned(ownerTarget, { conversation: TEST_MAIN, name: "dir", filePath: dir }),
      /Folders can’t be uploaded|不支持直接上传文件夹/,
    );
    const tooLarge = await openPinnedHttps(ownerTarget, {
      method: "POST",
      reqPath: "/v1/files",
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(MAX_UPLOAD_BYTES + 1),
        "x-gooko-conversation": TEST_MAIN,
        "x-gooko-filename": "huge.zip",
      },
    });
    assert.equal(tooLarge.response.statusCode, 413);
    tooLarge.response.resume();
    const filesTmpDir = join(home.root, "files", "tmp");
    const leftoverParts = readdirSync(filesTmpDir, { recursive: true }).filter((f) => String(f).endsWith(".part"));
    assert.deepEqual(leftoverParts, []);

    // An upload the person takes back stops on the way, and nothing of it stays on the host.
    const stop = new AbortController();
    await assert.rejects(
      () =>
        uploadBinaryPinned(ownerTarget, {
          conversation: TEST_MAIN,
          name: "taken-back.bin",
          bytes: Buffer.alloc(64 * 1024 * 1024),
          onProgress: () => stop.abort(),
          signal: stop.signal,
        }),
      { name: "AbortError" },
    );
    const partsLeft = () => readdirSync(filesTmpDir, { recursive: true }).filter((f) => String(f).endsWith(".part"));
    for (let i = 0; i < 100 && partsLeft().length > 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(partsLeft(), []);

    // The largest attachment has the time to arrive over a 2 Mbit/s uplink (Node's own limit is 5 minutes a request).
    const listener = await new Promise<{ requestTimeout: number }>((resolve) => {
      const seen = (message: unknown) => {
        diagnostics.unsubscribe("http.server.request.start", seen);
        resolve((message as { server: { requestTimeout: number } }).server);
      };
      diagnostics.subscribe("http.server.request.start", seen);
      void openPinnedHttps(ownerTarget, { reqPath: `/v1/files/${uploaded.id}` }).then((r) => r.response.resume());
    });
    assert.ok((MAX_UPLOAD_BYTES * 8) / 2_000_000 < listener.requestTimeout / 1000);

    // 5. P2 hello with piggybacked subscribe AND RFC 7692 server_no_context_takeover client offer both succeed.
    const ws = new WebSocket(`wss://127.0.0.1:${port}`, {
      rejectUnauthorized: false,
      perMessageDeflate: { serverNoContextTakeover: true },
    });
    const received: { t: string; delta?: boolean; entries?: unknown[]; host?: { uploads?: { maxFileBytes: number } } }[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.once("error", reject);
      ws.once("open", () => {
        ws.send(
          JSON.stringify({
            t: "hello",
            protocol: PROTOCOL_VERSION,
            token: ownerDev.token,
            platform: "macos",
            subscribe: { conversation: TEST_MAIN, since: { seq: 1, entryId: "e1" } },
          }),
        );
      });
      ws.on("message", (raw) => {
        received.push(JSON.parse(String(raw)));
        if (received.length === 2) resolve();
      });
    });
    ws.close();
    assert.equal(received[0]?.t, "welcome");
    // What the apps go by is what the upload above was held to.
    assert.equal(received[0]?.host?.uploads?.maxFileBytes, MAX_UPLOAD_BYTES);
    assert.equal(received[1]?.t, "snapshot");
    assert.equal(received[1]?.delta, true);
    assert.equal(received[1]?.entries?.length, 1);

    // Weak ETag and quoted list in If-None-Match return 304.
    const weakNotMod = await openPinnedHttps(ownerTarget, {
      reqPath: `/v1/files/${imgId}`,
      headers: { "if-none-match": `"other", W/${etag}` },
    });
    assert.equal(weakNotMod.response.statusCode, 304);
    weakNotMod.response.resume();

    // 6. Desktop Happy Eyeballs openAny beats a blackholed/stalled primary in ~60ms instead of 8000ms.
    const silentServer = createNetServer(() => {
      // Accept TCP and intentionally never reply to simulate a blackholed LAN IP.
    });
    await new Promise<void>((resolve) => silentServer.listen(0, "127.0.0.1", resolve));
    const silentPort = (silentServer.address() as { port: number }).port;
    try {
      const started = Date.now();
      const raced = await openAny([`wss://127.0.0.1:${silentPort}`, `wss://127.0.0.1:${port}`], tls.fingerprint, undefined, undefined, undefined, 60);
      const elapsed = Date.now() - started;
      raced.socket.terminate();
      assert.equal(raced.url, `wss://127.0.0.1:${port}`);
      assert.ok(elapsed < 2000, `Happy Eyeballs should bypass stalled primary quickly (took ${elapsed}ms)`);
    } finally {
      silentServer.close();
    }
  } finally {
    destroyPinnedAgents();
    await server.close();
    store.close();
  }
});

test("orderCandidateUrls, FileDiskCache generation guard, and createInitialSubscribeTracker work cleanly", async () => {
  const rtt = new Map([
    ["wss://primary.example:4801", 250],
    ["wss://slow.example:4801", 180],
    ["wss://fast.example:4801", 12],
  ]);
  // Index 0 stays pinned as primary while remaining candidates sort by RTT.
  assert.deepEqual(
    orderCandidateUrls(
      ["wss://primary.example:4801", "wss://slow.example:4801", "wss://unknown.example:4801", "wss://fast.example:4801", "wss://fast.example:4801"],
      rtt,
    ),
    ["wss://primary.example:4801", "wss://fast.example:4801", "wss://slow.example:4801", "wss://unknown.example:4801"],
  );

  const cacheDir = join(scratch("file-disk-cache"), "cache");
  const cache = new FileDiskCache(cacheDir, 100);
  let fetchCount = 0;
  const [a, b] = await Promise.all([
    cache.getOrFetch("k1", async () => {
      fetchCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { buffer: Buffer.alloc(60, 1), mimeType: "image/png" };
    }),
    cache.getOrFetch("k1", async () => {
      fetchCount += 1;
      return { buffer: Buffer.alloc(60, 1), mimeType: "image/png" };
    }),
  ]);
  assert.equal(fetchCount, 1, "concurrent fetches for same key deduplicate");
  assert.equal(a.size, 60);
  assert.equal(b.size, 60);
  const hit = await cache.getOrFetch("k1", async () => {
    fetchCount += 1;
    return { buffer: Buffer.alloc(60, 1), mimeType: "image/png" };
  });
  assert.equal(hit.fromCache, true);
  assert.equal(fetchCount, 1);

  // Trigger pruning past 100-byte cap.
  await new Promise((r) => setTimeout(r, 10));
  await cache.put("k2", Buffer.alloc(70, 2), "image/jpeg");
  await cache.pruneAsync();
  assert.equal(await cache.get("k1"), undefined, "oldest entry pruned when over budget");
  assert.ok(await cache.get("k2"), "newest entry kept");

  // clearAll() during an in-flight fetch must not write stale bytes back to disk.
  const staleFetch = cache.getOrFetch("stale", async () => {
    await new Promise((r) => setTimeout(r, 20));
    return { buffer: Buffer.alloc(20, 9), mimeType: "image/png" };
  });
  cache.clearAll();
  await staleFetch;
  assert.equal(await cache.get("stale"), undefined, "post-unpair write-back suppressed");

  const tracker = createInitialSubscribeTracker(() => ({ loadLatest: () => ({ mediaRev: 3, entries: [{ seq: 42, id: "ent-42" }] }) }));
  tracker.noteSubscribe("main_u1");
  // Transient disconnect resets piggyback state without forgetting desired conversation.
  tracker.resetPiggyback();
  assert.deepEqual(tracker.build(), { conversation: "main_u1", since: { seq: 42, entryId: "ent-42", mediaRev: 3 } });
  // Force-full subscribe (hasSince=false) must NOT be swallowed when hello sent `since`.
  assert.equal(tracker.consumeIfRedundant("main_u1", false), false);

  assert.deepEqual(tracker.build(), { conversation: "main_u1", since: { seq: 42, entryId: "ent-42", mediaRev: 3 } });
  assert.equal(tracker.consumeIfRedundant("main_u1", true), true);
  assert.equal(tracker.consumeIfRedundant("main_u1", true), false, "consumed only once");

  // Switching away before welcome arrives reconciles by sending unsubscribe.
  assert.deepEqual(tracker.build(), { conversation: "main_u1", since: { seq: 42, entryId: "ent-42", mediaRev: 3 } });
  tracker.noteUnsubscribe("main_u1");
  const unsubscribed: string[] = [];
  tracker.reconcileAfterWelcome((c) => unsubscribed.push(c));
  assert.deepEqual(unsubscribed, ["main_u1"]);

  // Left after welcome (the unsubscribe went out) and opened again at once: that subscribe goes out too.
  tracker.noteSubscribe("main_u1");
  tracker.build();
  tracker.reconcileAfterWelcome(() => undefined);
  tracker.noteUnsubscribe("main_u1");
  tracker.unsubscribed("main_u1");
  tracker.noteSubscribe("main_u1");
  assert.equal(tracker.consumeIfRedundant("main_u1", true), false);
});

test("openAny says why each address failed", async () => {
  const closedPort = async () => {
    const server = createNetServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return port;
  };
  const urls = [`wss://127.0.0.1:${await closedPort()}`, `wss://127.0.0.1:${await closedPort()}`];
  const error = (await openAny(urls, "AA:BB", undefined, undefined, undefined, 10).catch((e: unknown) => e)) as {
    attempts?: { url: string; reason: string }[];
  };
  assert.deepEqual(error.attempts?.map((a) => a.url).sort(), [...urls].sort());
  assert.ok(error.attempts?.every((a) => a.reason === "ECONNREFUSED"));
  const one = (await openAny(urls.slice(0, 1), "AA:BB").catch((e: unknown) => e)) as { attempts?: unknown[] };
  assert.equal(one.attempts?.length, 1);
});
