import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { assistantConversationId, readAssistant, saveAssistant } from "../src/assistant.ts";
import { designAvatars } from "../src/avatar.ts";
import { ingestAvatarImage, resolveAvatarInput, syncAvatarRef } from "../src/avatar-store.ts";
import { blobPath } from "../src/files/blobs.ts";
import { ingestUploadedTempFile } from "../src/files/ingest.ts";
import { imageSize } from "../src/files/types.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { readIdentity } from "../src/gooko/identity.ts";
import { mainOf } from "../src/people.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

/** A plain RGB PNG of `width` × `height`. */
function png(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x80);
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function setup(name: string) {
  const dir = scratch(name);
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const bob = store.accounts.createMember("Bob").id;
  store.upsertConversation({ id: mainOf(bob), kind: "main", cwd: dir, title: "Gooko", userId: bob, ownerConversation: mainOf(bob) });
  const file = (name: string, bytes: Buffer, folder = dir) => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), bytes);
    return join(folder, name);
  };
  return { dir, home, store, bob, file };
}

test("a picture that is already a small square PNG is kept as it is; anything else is cut square first; SVG never", async () => {
  const { home, file } = setup("avatar-ingest");
  const square = png(64, 64);
  const kept = await ingestAvatarImage(home, file("a.png", square));
  assert.deepEqual(kept, { fileId: createHash("sha256").update(square).digest("hex"), size: square.length, width: 64, height: 64 });
  assert.ok(existsSync(blobPath(home, kept.fileId)));

  const converted: string[] = [];
  const wide = await ingestAvatarImage(home, file("b.png", png(90, 60)), async (from) => {
    converted.push(from);
    return png(60, 60);
  });
  assert.equal(converted.length, 1);
  assert.equal(wide.width, 60);
  // A conversion that does not give a small square PNG is refused rather than kept.
  await assert.rejects(() => ingestAvatarImage(home, file("c.png", png(900, 900)), async () => png(600, 600)), zhError(/无法用作头像/));
  await assert.rejects(() => ingestAvatarImage(home, file("d.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))), zhError(/请选/));
});

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
test("a wide picture is cut to its middle square of at most 512 px", { skip: !existsSync("/usr/bin/sips") && !hasFfmpeg }, async () => {
  const { home, file } = setup("avatar-cut");
  const { fileId, width, height } = await ingestAvatarImage(home, file("wide.png", png(900, 600)));
  assert.deepEqual([width, height], [512, 512]);
  assert.deepEqual(imageSize(readFileSync(blobPath(home, fileId))), { width: 512, height: 512 });
});

test("a chosen picture is its person's: an upload is kept and removed, the ref lets only them read it", async () => {
  const { home, store, bob, file } = setup("avatar-refs");
  // Upload via v12 ingestUploadedTempFile (purpose: "avatar") -> staged in file_refs for TEST_MAIN.
  const tmpUpload = file("1-abc-avatar.png", png(48, 48), join(home.root, "files", "tmp"));
  const uploaded = await ingestUploadedTempFile(home, store.files.db, {
    tmpPath: tmpUpload,
    conversationId: TEST_MAIN,
    name: "avatar.png",
    purpose: "avatar",
  });
  assert.equal(existsSync(tmpUpload), false);
  const spec = await resolveAvatarInput(home, store, TEST_USER, { kind: "image", fileId: uploaded.id }, "main", { allowHostPath: false });
  assert.equal(spec?.kind, "image");
  const fileId = spec?.kind === "image" ? spec.fileId : "";
  assert.equal(fileId, uploaded.id);
  syncAvatarRef(home, store, TEST_MAIN, spec ?? undefined);
  assert.deepEqual(store.files.owners(fileId), [TEST_USER]);
  assert.equal(store.files.owners(fileId).includes(bob), false);
  // Someone else may not claim it by its id; its person may use it again.
  await assert.rejects(() => resolveAvatarInput(home, store, bob, { kind: "image", fileId }, "main"), zhError(/找不到这个文件|找不到这张图片/));
  assert.deepEqual(await resolveAvatarInput(home, store, TEST_USER, { kind: "image", fileId }, "assistant"), { kind: "image", fileId });
  // An agent's host path is kept on disk and ingested into CAS.
  const attached = file("photo.png", png(32, 32), join(home.root, "sessions", TEST_MAIN));
  await resolveAvatarInput(home, store, TEST_USER, { kind: "image", path: attached }, "main");
  assert.ok(existsSync(attached));
  // The app's request (`allowHostPath: false`) refuses raw host paths.
  const elsewhere = file("elsewhere.png", png(32, 32));
  await assert.rejects(
    () => resolveAvatarInput(home, store, TEST_USER, { kind: "image", path: elsewhere }, "main", { allowHostPath: false }),
    zhError(/找不到这张图片/),
  );
  assert.ok(existsSync(elsewhere));
  // Raw CAS paths under ~/.gooko/files/ are never readable by path; reuse goes strictly through fileId ownership.
  const bobs = await ingestAvatarImage(home, file("bob.png", png(40, 40)));
  store.files.upsertFile({ id: bobs.fileId, sniffedType: "image/png", size: bobs.size, width: bobs.width, height: bobs.height });
  syncAvatarRef(home, store, mainOf(bob), { kind: "image", fileId: bobs.fileId });
  const bobsFile = blobPath(home, bobs.fileId);
  await assert.rejects(() => resolveAvatarInput(home, store, TEST_USER, { kind: "image", path: bobsFile }, "main"), zhError(/找不到这张图片/));
  await assert.rejects(() => resolveAvatarInput(home, store, bob, { kind: "image", path: bobsFile }, "main"), zhError(/找不到这张图片/));
  await assert.rejects(
    () => resolveAvatarInput(home, store, TEST_USER, { kind: "image", fileId: bobs.fileId }, "main"),
    zhError(/找不到这个文件|找不到这张图片/),
  );
  assert.deepEqual(await resolveAvatarInput(home, store, bob, { kind: "image", fileId: bobs.fileId }, "main"), { kind: "image", fileId: bobs.fileId });
  // Another avatar drops the avatar ref (keeping only staged if any, so delete temp refs too).
  syncAvatarRef(home, store, TEST_MAIN, { kind: "preset", id: "starlight" });
  store.files.deleteTemporaryConversationRefs(TEST_MAIN);
  assert.deepEqual(store.files.owners(fileId), []);
});

test("set_assistant_avatar: Gooko changes its own and its assistants', an assistant only its own", async () => {
  const { home, store } = setup("avatar-dialog");
  const recycled: string[] = [];
  const saved: unknown[] = [];
  const ctx = {
    home,
    store,
    host: { listChanged: () => undefined, recycle: async (id: string) => recycled.push(id) },
    assistants: () => [readAssistant(home, TEST_USER, pip.id)!, readAssistant(home, TEST_USER, ivy.id)!],
    saveAssistant: async (input: Parameters<typeof saveAssistant>[1]) => {
      saved.push(input.avatar);
      const result = saveAssistant(home, input);
      syncAvatarRef(home, store, result.assistant.conversationId, result.assistant.avatar);
      return result.assistant;
    },
  } as unknown as Parameters<typeof handleGookoDialog>[0];
  const pip = saveAssistant(home, { userId: TEST_USER, name: "Pip" }).assistant;
  const ivy = saveAssistant(home, { userId: TEST_USER, name: "Ivy" }).assistant;
  for (const a of [pip, ivy]) {
    store.upsertConversation({ id: a.conversationId, kind: "assistant", cwd: home.root, title: a.name, userId: TEST_USER, ownerConversation: TEST_MAIN });
  }
  const main = store.conversation(TEST_MAIN)!;
  const asPip = store.conversation(assistantConversationId(TEST_USER, pip.id))!;

  await handleGookoDialog(ctx, main, "set_assistant_avatar", { avatar_seed: "s1", avatar_choice: 2 });
  assert.equal(readIdentity(home, TEST_USER).avatar?.kind, "art");
  await handleGookoDialog(ctx, main, "set_assistant_avatar", { target: "ivy", preset: "starlight" });
  assert.deepEqual(readAssistant(home, TEST_USER, ivy.id)?.avatar, { kind: "preset", id: "starlight" });
  await handleGookoDialog(ctx, asPip, "set_assistant_avatar", { avatar_seed: "s1", avatar_choice: 3 });
  assert.deepEqual(readAssistant(home, TEST_USER, pip.id)?.avatar, {
    kind: "art",
    art: { ...designAvatars("s1")[2]!, mirror: designAvatars("s1")[2]!.mirror === true },
  });

  await assert.rejects(() => handleGookoDialog(ctx, asPip, "set_assistant_avatar", { target: "Ivy", preset: "initials" }), zhError(/只能换自己的头像/));
  await assert.rejects(() => handleGookoDialog(ctx, asPip, "set_assistant_avatar", { preset: "gooko" }), zhError(/只有默认助手/));
  await assert.rejects(() => handleGookoDialog(ctx, main, "set_assistant_avatar", { avatar_seed: "s1" }), /together/);
  await assert.rejects(() => handleGookoDialog(ctx, main, "set_assistant_avatar", { preset: "starlight", avatar_seed: "s1", avatar_choice: 1 }), /one of/);
  await assert.rejects(() => handleGookoDialog(ctx, main, "set_assistant_avatar", { preset: "initials" }), /not initials/);
  // Only the presets Gooko ships are offered: one no longer shipped is refused before anything is saved.
  await assert.rejects(
    () => handleGookoDialog(ctx, main, "set_assistant_avatar", { target: "ivy", preset: "retired" }),
    /preset is gooko, starlight or initials/,
  );
  assert.deepEqual(readAssistant(home, TEST_USER, ivy.id)?.avatar, { kind: "preset", id: "starlight" });
  await assert.rejects(() => handleGookoDialog(ctx, main, "set_assistant_avatar", { target: "nobody", preset: "starlight" }), zhError(/没有这个助手/));
  assert.equal(saved.length, 2);
  assert.deepEqual(recycled, []);
});
