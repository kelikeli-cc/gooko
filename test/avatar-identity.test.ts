import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { avatarSvg, designAvatars, parseAvatarArt } from "../src/avatar.ts";
import { avatarChoiceFiles, gookoIdentityRequest, identityAvatar, readIdentity, readSoul, saveIdentity, soulForPrompt } from "../src/gooko/identity.ts";
import { personGookoDir } from "../src/people.ts";
import { scratch, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

test("avatars in Gooko's style: the same seed gives the same six, each a dark square and a few flat shapes", () => {
  const a = designAvatars("seed-1");
  assert.equal(a.length, 6);
  assert.deepEqual(designAvatars("seed-1"), a);
  assert.notDeepEqual(designAvatars("seed-2"), a);
  for (const art of a) {
    assert.match(art.bg, /^#[0-9A-F]{6}$/i);
    assert.ok(art.shapes.length >= 3 && art.shapes.length <= 12);
    // What it makes is what it accepts back.
    assert.deepEqual(parseAvatarArt(JSON.parse(JSON.stringify(art))), { ...art, mirror: art.mirror === true });
    const svg = avatarSvg(art);
    assert.match(svg, /^<svg [^>]*viewBox="0 0 320 320"/);
    assert.doesNotMatch(svg, /script|href|on[a-z]+=/i);
  }
});

test("an avatar from outside is only shapes and colors", () => {
  const art = designAvatars("x")[0]!;
  assert.throws(() => parseAvatarArt({ ...art, bg: "red" }), zhError(/头像格式不对/));
  assert.throws(() => parseAvatarArt({ ...art, shapes: [{ kind: "path", d: "M0 0 <script>", fill: "#000000" }] }), zhError(/头像格式不对/));
  assert.throws(() => parseAvatarArt({ ...art, shapes: [{ kind: "image", href: "x", fill: "#000000" }] }), zhError(/头像格式不对/));
  assert.throws(() => parseAvatarArt({ ...art, v: 2 }), zhError(/头像格式不对/));
});

test("a person shapes their own Gooko: name, avatar and impression, each kept until changed", async () => {
  const dir = scratch("identity");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  assert.deepEqual(readIdentity(home, TEST_USER), { name: "Gooko" });
  const art = designAvatars("pick")[2]!;
  saveIdentity(home, TEST_USER, { name: "  小蛙  ", avatar: { kind: "art", art }, soul: "# 小蛙\n\n说话简短。" });
  assert.equal(readIdentity(home, TEST_USER).name, "小蛙");
  assert.deepEqual(readIdentity(home, TEST_USER).avatar, { kind: "art", art: { ...art, mirror: art.mirror === true } });
  assert.equal(readSoul(home, TEST_USER), "# 小蛙\n\n说话简短。\n");
  // Only what is given changes (a new name also reaches the impression's title); null goes back to the default avatar.
  saveIdentity(home, TEST_USER, { name: "Frog" });
  assert.equal(readSoul(home, TEST_USER), "# Frog\n\n说话简短。\n");
  assert.equal(readIdentity(home, TEST_USER).avatar?.kind, "art");
  saveIdentity(home, TEST_USER, { avatar: null });
  assert.equal(readIdentity(home, TEST_USER).avatar, undefined);
  assert.throws(() => saveIdentity(home, TEST_USER, { name: "   " }), zhError(/名字不能为空/));

  const renamed: string[] = [];
  const reply = (await gookoIdentityRequest(home, store, TEST_USER, { op: "save", name: "Pip" }, (saved) => renamed.push(saved.name))) as {
    identity: { name: string };
  };
  assert.equal(reply.identity.name, "Pip");
  assert.deepEqual(renamed, ["Pip"]);
  const design = (await gookoIdentityRequest(home, store, TEST_USER, { op: "design", seed: "abc" }, () => {})) as { seed: string; options: unknown[] };
  assert.equal(design.seed, "abc");
  assert.equal(design.options.length, 6);
  // The app sends an AvatarSpec: Starlight is anyone's; Gooko's picture is the default, so it is not stored.
  await gookoIdentityRequest(home, store, TEST_USER, { op: "save", avatar: { kind: "preset", id: "starlight" } }, () => {});
  assert.deepEqual(identityAvatar(home, TEST_USER), { avatar: { kind: "preset", id: "starlight" } });
  await gookoIdentityRequest(home, store, TEST_USER, { op: "save", avatar: { kind: "preset", id: "gooko" } }, () => {});
  assert.deepEqual(identityAvatar(home, TEST_USER), {});
  await assert.rejects(() => gookoIdentityRequest(home, store, TEST_USER, { op: "save", avatar: { kind: "monogram" } }, () => {}), zhError(/头像设置无效/));
  // A preset Gooko no longer ships, still in identity.json, reads as Gooko's own picture; a client cannot choose it anew.
  const retired = { kind: "preset", id: "retired" };
  writeFileSync(join(personGookoDir(home, TEST_USER), "identity.json"), `${JSON.stringify({ name: "Pip", avatar: retired }, null, 2)}\n`);
  assert.deepEqual(readIdentity(home, TEST_USER), { name: "Pip" });
  assert.deepEqual(identityAvatar(home, TEST_USER), {});
  await assert.rejects(() => gookoIdentityRequest(home, store, TEST_USER, { op: "save", avatar: retired }, () => {}), zhError(/头像设置无效/));
  assert.equal(JSON.parse(readFileSync(join(personGookoDir(home, TEST_USER), "identity.json"), "utf8")).avatar.id, "retired");

  const files = avatarChoiceFiles(personGookoDir(home, TEST_USER), "abc");
  assert.equal(files.seed, "abc");
  assert.equal(files.files.length, 6);
  assert.ok(files.files.every((f) => existsSync(f) && readFileSync(f, "utf8").startsWith("<svg")));
  assert.ok(files.files[0]?.startsWith(join(personGookoDir(home, TEST_USER), "avatar-abc-")));
  store.close();
});

test("a rename reaches the template's lines of the impression and leaves what the person wrote", async () => {
  const home = testHome(scratch("identity-rename"));
  const soul = "# Gooko\n\nYou are Gooko, one person's long-term assistant.\n你是 Gooko，一个人的长期助手。\n\nGooko likes tea.\n";
  saveIdentity(home, TEST_USER, { soul });
  saveIdentity(home, TEST_USER, { name: "Pip" });
  assert.equal(readSoul(home, TEST_USER), "# Pip\n\nYou are Pip, one person's long-term assistant.\n你是 Pip，一个人的长期助手。\n\nGooko likes tea.\n");
  // A title that is not just the old name stays.
  saveIdentity(home, TEST_USER, { soul: "# Pip's notes\n" });
  saveIdentity(home, TEST_USER, { name: "Pea" });
  assert.equal(readSoul(home, TEST_USER), "# Pip's notes\n");
  // The settings dialog sends the impression with the name: the template lines follow the new name there too.
  await gookoIdentityRequest(
    home,
    testStore(join(home.root, "app.sqlite")),
    TEST_USER,
    { op: "save", name: "Fern", avatar: null, soul: "# Pea\n\nYou are Pea, kind.\nPea likes tea.\n" },
    () => undefined,
  );
  assert.equal(readSoul(home, TEST_USER), "# Fern\n\nYou are Fern, kind.\nPea likes tea.\n");
  // An impression a rename never reached reads with the current name in the prompt.
  assert.equal(soulForPrompt("# Gooko\nYou are Gooko, kind.", "Fern"), "# Fern\nYou are Fern, kind.");
});
