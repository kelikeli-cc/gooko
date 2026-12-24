import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, posix } from "node:path";
import { type TestContext, test } from "node:test";
import { inflateRawSync } from "node:zlib";
import { assistantConversationId, assistantDir, saveAssistant, userFile } from "../src/assistant.ts";
import { type ZipFile, zip } from "../src/export/zip.ts";
import { blobPath, writeBlobBufferSync } from "../src/files/blobs.ts";
import { handleFilesHttpRequest } from "../src/files/http.ts";
import { insertFileRef, upsertFile } from "../src/files/store.ts";
import { mainOf, personGookoDir, personPiDir } from "../src/people.ts";
import { projectNotesPath, saveProject } from "../src/projects.ts";
import { repoWithUpstream, scratch, TEST_MAIN, TEST_USER, testHome, testStore, within } from "./helpers.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** The files of an archive, found the way other programs do: from the directory at its end. */
function unzip(archive: Buffer): Map<string, Buffer> {
  const end = archive.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "the archive has no end");
  const files = new Map<string, Buffer>();
  let at = archive.readUInt32LE(end + 16);
  for (let n = archive.readUInt16LE(end + 10); n > 0; n -= 1) {
    const [packed, size, nameLength] = [archive.readUInt32LE(at + 20), archive.readUInt32LE(at + 24), archive.readUInt16LE(at + 28)];
    const extra = archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
    const name = archive.toString("utf8", at + 46, at + 46 + nameLength);
    const start = archive.readUInt32LE(at + 42);
    const data = start + 30 + archive.readUInt16LE(start + 26) + archive.readUInt16LE(start + 28);
    const content = inflateRawSync(archive.subarray(data, data + packed));
    assert.equal(content.length, size);
    assert.ok(!files.has(name), `${name} is in the archive twice`);
    files.set(name, content);
    at += 46 + nameLength + extra;
  }
  return files;
}

const message = (id: string, role: "user" | "assistant", at: string, text: string) => ({
  id,
  type: "message",
  timestamp: at,
  message: { role, timestamp: Date.parse(at), content: [{ type: "text", text }] },
});

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

async function instance(t: TestContext) {
  const dir = scratch("export-");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const member = store.accounts.createMember("Bob");
  const alice = store.registerDevice("Alice Mac");
  const paired = store.accounts.redeemPairingCode(store.accounts.createPairingCode(member.id), "Bob Mac");
  assert.ok(paired.ok);
  const chat = (id: string, kind: "main" | "assistant" | "session", title: string, userId = TEST_USER, project?: string) =>
    store.upsertConversation({ id, kind, cwd: dir, title, userId, ownerConversation: mainOf(userId), project });
  chat(TEST_MAIN, "main", "Gooko");
  const server = createServer((req, res) => handleFilesHttpRequest({ store, db: store.files.db, homeRoot: home.root }, req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/export`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const get = (token: string, query = "", method = "GET") => fetch(url + query, { method, headers: { authorization: `Bearer ${token}` } });
  const exported = async (token: string, query = "") => {
    const response = await get(token, query);
    assert.equal(response.status, 200);
    return unzip(Buffer.from(await response.arrayBuffer()));
  };
  /** A file in a message, or waiting to be sent when the entry is `__staged__`. */
  const attach = (entryId: string, raw: Buffer, name: string, mediaType: string) => {
    const { id } = writeBlobBufferSync(home, raw);
    upsertFile(store.files.db, { id, size: raw.length, sniffedType: mediaType });
    insertFileRef(store.files.db, { fileId: id, conversationId: TEST_MAIN, entryId, role: "upload", name, mediaType });
    if (!entryId.startsWith("__")) store.appendEntries(TEST_MAIN, [message(entryId, "user", "2026-11-02T12:00:00Z", "Look")]);
    return id;
  };
  return { dir, home, store, attach, member, alice, bobToken: paired.token, chat, url, get, exported };
}

test("an export holds the person's own things, and nothing of anyone else or that gives access", async (t) => {
  const { dir, home, store, member, alice, bobToken, chat, exported } = await instance(t);
  const repo = repoWithUpstream(dir);
  const secret = `ghp_${"a1".repeat(18)}`;
  const project = await saveProject(home, {
    userId: TEST_USER,
    title: "Web shop",
    folders: [{ path: repo }],
    env: { API_KEY: secret },
    setupScript: `login ${secret}`,
    instructions: "Use pnpm",
  });
  write(projectNotesPath(home, project), "Deploys on Fridays");
  const { assistant } = saveAssistant(home, { userId: TEST_USER, name: "Rosa", description: "Reads the news" });
  const own = personGookoDir(home, TEST_USER);
  write(join(own, "memory", "people.md"), "Dana likes tea");
  write(join(own, "memory", ".env"), secret);
  write(join(own, "notes.txt"), secret);
  write(join(assistantDir(home, TEST_USER, assistant.id), "memory", "feeds.md"), "Three feeds");
  write(userFile(home, TEST_USER), "Lives by the sea");
  write(join(home.root, "users", TEST_USER, "secrets.vault.json"), secret);
  write(join(home.root, "users", TEST_USER, "mcp.json"), secret);
  write(join(personPiDir(home, TEST_USER), "auth.json"), secret);
  symlinkSync(join(personPiDir(home, TEST_USER), "auth.json"), join(own, "memory", "link.md"));
  write(join(personGookoDir(home, member.id), "memory", "people.md"), "Bob's own memory");
  // A folder that is itself a link, to where another person's things are.
  symlinkSync(join(personGookoDir(home, member.id), "memory"), join(assistantDir(home, TEST_USER, assistant.id), "skills"));

  chat(assistantConversationId(TEST_USER, assistant.id), "assistant", "Rosa");
  chat("s-cart", "session", "Fix: the cart / checkout", TEST_USER, project);
  chat("s-empty", "session", "Never started");
  chat(mainOf(member.id), "main", "Gooko", member.id);
  store.appendEntries(TEST_MAIN, [
    message("m1", "user", "2026-10-31T12:00:00Z", "October question"),
    message("m2", "assistant", "2026-11-02T12:00:00Z", "November answer"),
  ]);
  store.appendEntries(assistantConversationId(TEST_USER, assistant.id), [message("r1", "user", "2026-11-02T12:00:00Z", "Any news?")]);
  store.appendEntries("s-cart", [message("c1", "user", "2026-11-02T12:00:00Z", "The cart is empty")]);
  store.appendEntries(mainOf(member.id), [message("b1", "user", "2026-11-02T12:00:00Z", "Bob's own question")]);

  const files = await exported(alice.token);
  const everything = [...files].map(([name, content]) => `${name}\n${content}`).join("\n");
  assert.ok(!everything.includes(secret));
  assert.ok(!everything.includes("Bob's own"));

  const text = (name: string) => files.get(name)?.toString() ?? assert.fail(`${name} is missing from ${[...files.keys()].join(", ")}`);
  assert.match(text("assistants/Gooko/memory/people.md"), /Dana likes tea/);
  assert.match(text("assistants/Rosa/memory/feeds.md"), /Three feeds/);
  assert.match(text("about-you.md"), /Lives by the sea/);
  assert.match(text("projects/Web shop/notes.md"), /Fridays/);
  assert.equal(JSON.parse(text("projects/Web shop/project.json")).instructions, "Use pnpm");
  assert.match(text("chats/Rosa/2026-11.md"), /Any news\?/);

  // A long chat is a file a month, each with its own days only.
  assert.match(text("chats/Gooko/2026-10.md"), /October question/);
  assert.doesNotMatch(text("chats/Gooko/2026-10.md"), /November/);
  assert.match(text("chats/Gooko/2026-11.md"), /November answer/);

  // Every conversation with something in it is in the index, and the files it names are there.
  const index = JSON.parse(text("data/conversations.json")) as { id: string; transcripts: string[]; messages: string; project?: string }[];
  assert.deepEqual(index.map((c) => c.id).sort(), [TEST_MAIN, assistantConversationId(TEST_USER, assistant.id), "s-cart"].sort());
  for (const conversation of index) for (const path of [...conversation.transcripts, conversation.messages]) text(path);
  assert.equal(index.find((c) => c.id === "s-cart")!.project, "Web shop");
  const entries = text(`data/conversations/${TEST_MAIN}.jsonl`).trim().split("\n");
  assert.deepEqual(
    entries.map((line) => JSON.parse(line).kind),
    ["user", "assistant"],
  );

  assert.match([...(await exported(bobToken)).values()].join("\n"), /Bob's own question/);
});

test("pictures and files come along once, where the messages link to them, and can be left out", async (t) => {
  const { home, attach, alice, get, exported } = await instance(t);
  attach("e1", PNG, "plan: [a].png", "image/png");
  attach("e2", PNG, "plan: [a].png", "image/png");
  rmSync(blobPath(home, attach("e3", Buffer.from("no longer on the disk"), "gone.txt", "text/plain")));
  attach("__staged__", Buffer.from("still being written"), "draft.txt", "text/plain");

  const files = await exported(alice.token);
  const kept = [...files.keys()].filter((name) => name.startsWith("files/"));
  assert.equal(kept.length, 1);
  assert.deepEqual(files.get(kept[0]!), PNG);
  const transcript = files.get("chats/Gooko/2026-11.md")!.toString();
  const link = /!\[[^\n]*\]\(<([^>]+)>\)/.exec(transcript)?.[1];
  assert.equal(posix.join("chats/Gooko", link ?? ""), kept[0]);
  assert.equal((JSON.parse(files.get("data/files.json")!.toString()) as unknown[]).length, 1);

  const size = Number((await get(alice.token, "", "HEAD")).headers.get("x-gooko-files-bytes"));
  assert.ok(size >= PNG.length);
  const without = await exported(alice.token, "?files=0");
  assert.ok(![...without.keys()].some((name) => name.startsWith("files/")));
  assert.match(without.get("chats/Gooko/2026-11.md")!.toString(), /plan/);
});

test("an export is one at a time, ends when the app closes it, and is cut when the device is removed", async (t) => {
  const { store, attach, alice, url, get } = await instance(t);
  // Far more than the connection holds, so it is still being written while the test looks.
  attach("e1", randomBytes(64 * 1024 * 1024), "a.mp4", "video/mp4");
  const start = () =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const request = httpRequest(url, { headers: { authorization: `Bearer ${alice.token}` } }, resolve);
      request.on("error", reject);
      request.end();
    });

  const first = await start();
  assert.equal(first.statusCode, 200);
  assert.equal((await get(alice.token)).status, 429);
  first.on("error", () => undefined);
  first.destroy();
  const again = async () => {
    for (;;) {
      const next = await start();
      if (next.statusCode === 200) return next;
      next.resume();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const second = await within(again(), 5_000, "the export to end after the app closed it");

  store.revokeDevice(alice.device.id);
  const outcome = new Promise<string>((resolve) => {
    second.on("error", () => resolve("cut"));
    second.on("end", () => resolve("whole"));
    second.resume();
  });
  assert.equal(await within(outcome, 10_000, "the export to be cut"), "cut");
  assert.equal((await get(alice.token)).status, 401);
});

test("files that fail while being read fail the archive, and names in any script survive", async () => {
  const collect = async (files: ZipFile[]) => {
    const list = async function* () {
      yield* files;
    };
    const chunks: Buffer[] = [];
    for await (const chunk of zip(list())) chunks.push(chunk);
    return Buffer.concat(chunks);
  };
  const large = "Gooko ".repeat(100_000);
  const files = unzip(
    await collect([
      { name: "对话/你好.md", content: "你好" },
      { name: "empty", content: "" },
      { name: "large", content: large, compress: false },
    ]),
  );
  assert.deepEqual([...files.keys()], ["对话/你好.md", "empty", "large"]);
  assert.equal(files.get("对话/你好.md")!.toString(), "你好");
  assert.equal(files.get("large")!.toString(), large);
  const broken = async function* () {
    yield "half";
    throw new Error("disk went away");
  };
  await assert.rejects(collect([{ name: "broken", content: broken() }]), /disk went away/);
});
