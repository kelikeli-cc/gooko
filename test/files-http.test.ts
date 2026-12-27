import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { blobPath } from "../src/files/blobs.ts";
import { handleFilesHttpRequest } from "../src/files/http.ts";
import { initFilesTables, insertFileRef } from "../src/files/store.ts";
import { SVG_SANDBOX_CSP } from "../src/files/types.ts";
import { mainOf } from "../src/people.ts";
import type { WireError } from "../src/shared/error-codes.ts";
import { scratch, TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

async function startTestHttp() {
  const dir = scratch("files-http-");
  const dbPath = join(dir, "app.sqlite");
  const store = testStore(dbPath);
  const db = new DatabaseSync(dbPath);
  initFilesTables(db);

  const member = store.accounts.createMember("Bob");
  const aliceToken = store.registerDevice("Alice Mac").token;
  const bobCode = store.accounts.createPairingCode(member.id);
  const bobPaired = store.accounts.redeemPairingCode(bobCode, "Bob Mac");
  assert.equal(bobPaired.ok, true);
  const bobToken = bobPaired.ok ? bobPaired.token : "";

  const aliceWork = join(dir, "alice-work");
  const bobWork = join(dir, "bob-work");
  const serverDir = join(dir, "server");
  mkdirSync(aliceWork, { recursive: true });
  mkdirSync(bobWork, { recursive: true });
  mkdirSync(serverDir, { recursive: true });
  writeFileSync(join(serverDir, "secrets.vault.json"), '{"secret":"nope"}', { mode: 0o600 });

  const bobMain = mainOf(member.id);
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: aliceWork, title: "Alice", userId: TEST_USER, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: bobMain, kind: "main", cwd: bobWork, title: "Bob", userId: member.id, ownerConversation: bobMain });

  const server: Server = createServer((req, res) => {
    handleFilesHttpRequest({ store, db, homeRoot: dir }, req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const cleanup = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  };

  return { dir, store, db, aliceWork, bobWork, serverDir, bobMain, aliceToken, bobToken, baseUrl, cleanup };
}

test("POST /v1/files, pure immutable GET /v1/files/:id, Range/304, XSS disposition, and multi-user isolation", async () => {
  const ctx = await startTestHttp();
  try {
    // Unauthenticated request rejected
    const unauth = await fetch(`${ctx.baseUrl}/v1/files`, { method: "POST", body: TINY_PNG });
    assert.equal(unauth.status, 401);

    // Cross-user upload into Alice's conversation rejected
    const crossUp = await fetch(`${ctx.baseUrl}/v1/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.bobToken}`,
        "x-gooko-conversation": TEST_MAIN,
        "x-gooko-filename": "pic.png",
      },
      body: TINY_PNG,
    });
    assert.equal(crossUp.status, 404);
    assert.equal(((await crossUp.json()) as { error: WireError }).error.code, "not_found");

    // Alice uploads PNG
    const upPng = await fetch(`${ctx.baseUrl}/v1/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.aliceToken}`,
        "x-gooko-conversation": TEST_MAIN,
        "x-gooko-filename": encodeURIComponent("design 稿.png"),
      },
      body: TINY_PNG,
    });
    assert.equal(upPng.status, 200);
    const { file: pngFile } = (await upPng.json()) as { file: { id: string; name: string; mediaType: string; size: number; width: number; height: number } };
    assert.equal(pngFile.mediaType, "image/png");
    assert.equal(pngFile.width, 1);
    assert.equal(pngFile.height, 1);
    assert.equal(pngFile.size, TINY_PNG.length);

    // Alice reads immutable blob (inline allowed for PNG)
    const getPng = await fetch(`${ctx.baseUrl}/v1/files/${pngFile.id}?disposition=inline`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}` },
    });
    assert.equal(getPng.status, 200);
    assert.equal(getPng.headers.get("cache-control"), "private, max-age=31536000, immutable");
    assert.equal(getPng.headers.get("x-content-type-options"), "nosniff");
    assert.match(getPng.headers.get("content-disposition") ?? "", /^inline;/);
    const etag = getPng.headers.get("etag")!;
    assert.equal(etag, `"${pngFile.id}"`);
    assert.deepEqual(Buffer.from(await getPng.arrayBuffer()), TINY_PNG);

    // If-None-Match -> 304
    const notMod = await fetch(`${ctx.baseUrl}/v1/files/${pngFile.id}`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}`, "if-none-match": etag },
    });
    assert.equal(notMod.status, 304);

    // Range -> 206 & unsatisfiable -> 416
    const partial = await fetch(`${ctx.baseUrl}/v1/files/${pngFile.id}`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}`, range: "bytes=0-7" },
    });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), `bytes 0-7/${TINY_PNG.length}`);
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), TINY_PNG.subarray(0, 8));

    const badRange = await fetch(`${ctx.baseUrl}/v1/files/${pngFile.id}`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}`, range: "bytes=9999-10000" },
    });
    assert.equal(badRange.status, 416);

    // Bob cannot read Alice's fileId (404, not leaking existence)
    const bobGet = await fetch(`${ctx.baseUrl}/v1/files/${pngFile.id}`, {
      headers: { authorization: `Bearer ${ctx.bobToken}` },
    });
    assert.equal(bobGet.status, 404);

    // Active HTML upload requested with ?disposition=inline is downgraded to attachment
    const upHtml = await fetch(`${ctx.baseUrl}/v1/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.aliceToken}`,
        "x-gooko-conversation": TEST_MAIN,
        "x-gooko-filename": "xss.html",
      },
      body: "<html><script>alert(1)</script></html>",
    });
    assert.equal(upHtml.status, 200);
    const { file: htmlFile } = (await upHtml.json()) as { file: { id: string } };
    const getHtml = await fetch(`${ctx.baseUrl}/v1/files/${htmlFile.id}?disposition=inline`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}` },
    });
    assert.equal(getHtml.status, 200);
    assert.match(getHtml.headers.get("content-disposition") ?? "", /^attachment;/, "HTML must NEVER render inline");

    // SVG requested with ?disposition=inline carries sandbox CSP
    const upSvg = await fetch(`${ctx.baseUrl}/v1/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.aliceToken}`,
        "x-gooko-conversation": TEST_MAIN,
        "x-gooko-filename": "diagram.svg",
      },
      body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    });
    const { file: svgFile } = (await upSvg.json()) as { file: { id: string } };
    const getSvg = await fetch(`${ctx.baseUrl}/v1/files/${svgFile.id}?disposition=inline`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}` },
    });
    assert.equal(getSvg.status, 200);
    assert.equal(getSvg.headers.get("content-security-policy"), SVG_SANDBOX_CSP);

    // Avatar upload rejects SVG
    const badAvatar = await fetch(`${ctx.baseUrl}/v1/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.aliceToken}`,
        "x-gooko-conversation": TEST_MAIN,
        "x-gooko-filename": "avatar.svg",
        "x-gooko-purpose": "avatar",
      },
      body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    });
    assert.equal(badAvatar.status, 400);

    // Conversation files endpoint excludes __staged__ and respects ownership
    insertFileRef(ctx.db, {
      fileId: pngFile.id,
      conversationId: TEST_MAIN,
      entryId: "entry-real-1",
      role: "upload",
      name: "design 稿.png",
      mediaType: "image/png",
      createdAt: 1000,
    });
    const listAlice = await fetch(`${ctx.baseUrl}/v1/conversations/${TEST_MAIN}/files`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}` },
    });
    assert.equal(listAlice.status, 200);
    const listBody = (await listAlice.json()) as { items: { entryId: string; file: { id: string } }[] };
    assert.equal(listBody.items.length, 1);
    assert.equal(listBody.items[0]!.entryId, "entry-real-1");

    const listBob = await fetch(`${ctx.baseUrl}/v1/conversations/${TEST_MAIN}/files`, {
      headers: { authorization: `Bearer ${ctx.bobToken}` },
    });
    assert.equal(listBob.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test("GET /v1/fs serves live workspace files/dirs and blocks symlinks into ~/.gooko/files, ~/.gooko/server, and outside roots", async () => {
  const ctx = await startTestHttp();
  try {
    // Upload a file so ~/.gooko/files/blobs/ has a real blob
    const up = await fetch(`${ctx.baseUrl}/v1/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.aliceToken}`,
        "x-gooko-conversation": TEST_MAIN,
        "x-gooko-filename": "blob.png",
      },
      body: TINY_PNG,
    });
    const { file } = (await up.json()) as { file: { id: string } };
    const casBlob = blobPath({ root: ctx.dir }, file.id);

    const liveTxt = join(ctx.aliceWork, "readme.txt");
    const liveHtml = join(ctx.aliceWork, "page.html");
    const subDir = join(ctx.aliceWork, "sub");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(liveTxt, "hello live file");
    writeFileSync(liveHtml, "<h1>hi</h1>");

    // Symlink attacks inside Alice's allowed workspace
    const symToCas = join(ctx.aliceWork, "escape-cas");
    const symToServer = join(ctx.aliceWork, "escape-server");
    const symToEtc = join(ctx.aliceWork, "escape-etc");
    symlinkSync(casBlob, symToCas);
    symlinkSync(join(ctx.serverDir, "secrets.vault.json"), symToServer);
    symlinkSync("/etc/hosts", symToEtc);

    // Direct and symlinked access to ~/.gooko/files and ~/.gooko/server must fail with 404
    for (const forbidden of [casBlob, join(ctx.serverDir, "secrets.vault.json"), symToCas, symToServer, symToEtc]) {
      const res = await fetch(`${ctx.baseUrl}/v1/fs?path=${encodeURIComponent(forbidden)}`, {
        headers: { authorization: `Bearer ${ctx.aliceToken}` },
      });
      assert.equal(res.status, 404, `expected 404 for forbidden path ${forbidden}`);
    }

    // Legitimate live text file succeeds with no-cache and X-Gooko-Path
    const okRes = await fetch(`${ctx.baseUrl}/v1/fs?path=${encodeURIComponent(liveTxt)}&disposition=inline`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}` },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("cache-control"), "private, no-cache");
    assert.match(okRes.headers.get("content-disposition") ?? "", /^inline;/);
    assert.ok(okRes.headers.get("x-gooko-path"));
    assert.equal(await okRes.text(), "hello live file");

    // Live HTML file forced to attachment even with ?disposition=inline
    const htmlRes = await fetch(`${ctx.baseUrl}/v1/fs?path=${encodeURIComponent(liveHtml)}&disposition=inline`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}` },
    });
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get("content-disposition") ?? "", /^attachment;/);

    // Directory listing returns dirs first and never follows child symlinks
    const dirRes = await fetch(`${ctx.baseUrl}/v1/fs?kind=dir&path=${encodeURIComponent(ctx.aliceWork)}`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}` },
    });
    assert.equal(dirRes.status, 200);
    const dirBody = (await dirRes.json()) as { path: string; entries: { name: string; kind: string }[]; truncated: boolean };
    assert.equal(dirBody.entries[0]!.name, "sub");
    assert.equal(dirBody.entries[0]!.kind, "dir");
    const symEntry = dirBody.entries.find((e) => e.name === "escape-cas");
    assert.equal(symEntry, undefined);

    // Adversarial: Bob cannot bypass /v1/fs with uppercase FILE:// URI into Alice's session folder
    const aliceSessionDir = join(ctx.dir, "sessions", TEST_MAIN);
    mkdirSync(aliceSessionDir, { recursive: true });
    const aliceSecret = join(aliceSessionDir, "private.txt");
    writeFileSync(aliceSecret, "alice private");
    const fileUriBypass = await fetch(`${ctx.baseUrl}/v1/fs?path=${encodeURIComponent(`FILE://${aliceSecret}`)}`, {
      headers: { authorization: `Bearer ${ctx.bobToken}` },
    });
    assert.equal(fileUriBypass.status, 404, "Bob must not read Alice's session via uppercase FILE://");

    // Adversarial: uppercase SERVER / FILES path casing on macOS APFS still rejected
    const upperServer = await fetch(`${ctx.baseUrl}/v1/fs?path=${encodeURIComponent(join(ctx.dir, "SERVER", "secrets.vault.json"))}`, {
      headers: { authorization: `Bearer ${ctx.aliceToken}` },
    });
    assert.equal(upperServer.status, 404);

    // Adversarial: padded SVG disguised as .heic avatar must be rejected (magic bytes enforced)
    const paddedSvg = `${" ".repeat(600)}<svg xmlns="http://www.w3.org/2000/svg"></svg>`;
    const fakeHeicAvatar = await fetch(`${ctx.baseUrl}/v1/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.aliceToken}`,
        "x-gooko-conversation": TEST_MAIN,
        "x-gooko-filename": "evil.heic",
        "x-gooko-purpose": "avatar",
      },
      body: paddedSvg,
    });
    assert.equal(fakeHeicAvatar.status, 400);

    // Invalid cursor format returns 400
    for (const badCursor of ["abc", ":123", "123:"]) {
      const badCurRes = await fetch(`${ctx.baseUrl}/v1/conversations/${TEST_MAIN}/files?cursor=${encodeURIComponent(badCursor)}`, {
        headers: { authorization: `Bearer ${ctx.aliceToken}` },
      });
      assert.equal(badCurRes.status, 400, `cursor ${badCursor} must return 400`);
    }

    // Method & kind validation on /v1/fs
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/v1/fs?kind=dir&path=${encodeURIComponent(ctx.aliceWork)}`, {
          method: "HEAD",
          headers: { authorization: `Bearer ${ctx.aliceToken}` },
        })
      ).status,
      400,
    );
    assert.equal(
      (await fetch(`${ctx.baseUrl}/v1/fs?kind=dir&path=${encodeURIComponent(liveTxt)}`, { headers: { authorization: `Bearer ${ctx.aliceToken}` } })).status,
      400,
    );
    assert.equal(
      (await fetch(`${ctx.baseUrl}/v1/fs?path=${encodeURIComponent(ctx.aliceWork)}`, { headers: { authorization: `Bearer ${ctx.aliceToken}` } })).status,
      400,
    );
  } finally {
    await ctx.cleanup();
  }
});
