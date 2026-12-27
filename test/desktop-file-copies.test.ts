// Copies and downloads of the server's files on the desktop: written to the disk as they arrive, and never half kept.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { createFileCopies } from "../apps/desktop/electron/file-copies.ts";
import type { FileProgress } from "../apps/desktop/electron/ipc-contract.ts";

const KB = 1024;
const GB = 1024 ** 3;
const tmpdir = process.env.TMPDIR;
let root = "";
let target = "";
let marked: string[] = [];
const copiesDir = () => path.join(root, "gooko-preview");
const listed = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

before(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gooko-file-copies-")));
  process.env.TMPDIR = root;
});
after(() => {
  if (tmpdir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = tmpdir;
  fs.rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(copiesDir(), { recursive: true, force: true });
  fs.rmSync(path.join(root, "saved"), { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "saved"));
  target = path.join(root, "saved", "clip.mov");
  marked = [];
});

/** A body of `chunks` pieces of 64 KB that says it is `declared` bytes long; `pulled` counts what was read of it. */
function body(chunks: number, declared = chunks * 64 * KB) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled === chunks) return controller.close();
      state.pulled += 1;
      controller.enqueue(new Uint8Array(64 * KB));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { state, response: () => new Response(stream, { headers: { "content-length": String(declared), "content-type": "video/quicktime" } }) };
}

function copies(answer: (request: Request) => Response) {
  return createFileCopies({
    fetchFile: async (request) => (request.method === "HEAD" ? new Response(null, { headers: { "content-type": "video/quicktime" } }) : answer(request)),
    chooseTarget: async () => target,
    markDownloaded: async (file) => void marked.push(path.basename(file)),
    onDownloaded: () => undefined,
  });
}
const file = { name: "clip.mov", urls: ["gooko-file://files/clip"], job: "j" };
const ignore = () => undefined;

test("a download arrives whole, marked as downloaded before it has its name", async () => {
  const progress: FileProgress[] = [];
  assert.equal(await copies(body(40).response).download(file, (step) => progress.push(step)), "clip.mov");
  assert.equal(fs.statSync(target).size, 40 * 64 * KB);
  assert.equal(marked.length, 1);
  assert.notEqual(marked[0], "clip.mov");
  assert.deepEqual(progress[0], { job: "j", received: 64 * KB, total: 40 * 64 * KB });
});

test("a stopped download reads no further and leaves nothing behind", async () => {
  const endless = body(Number.POSITIVE_INFINITY, 100 * GB);
  // As much as 100 GB would not fit: the size is left out so that it starts.
  const run = copies(() => new Response(endless.response().body));
  let seen = 0;
  const answer = await run.download(file, () => {
    seen += 1;
    if (seen === 2) run.stop("j");
  });
  assert.equal(answer, undefined);
  assert.equal(endless.state.cancelled, true);
  assert.deepEqual(listed(path.dirname(target)), []);
});

test("a connection lost halfway is an error, and the file it was to replace is untouched", async () => {
  fs.writeFileSync(target, "before");
  await assert.rejects(copies(body(3, 10 * 64 * KB).response).download(file, ignore));
  assert.equal(fs.readFileSync(target, "utf8"), "before");
  assert.deepEqual(listed(path.dirname(target)), ["clip.mov"]);
});

test("a file too large to copy, or for the disk, is refused before its bytes are read", async () => {
  const huge = body(Number.POSITIVE_INFINITY, 3 * GB);
  assert.equal(await copies(huge.response).copy(file, () => true, ignore), undefined);
  const endless = body(Number.POSITIVE_INFINITY, 1e18);
  await assert.rejects(copies(endless.response).download(file, ignore));
  // A stream reads one piece ahead by itself.
  assert.ok(huge.state.pulled <= 2 && endless.state.pulled <= 2);
  assert.deepEqual([...listed(copiesDir()), ...listed(path.dirname(target))], []);
});

test("a live file that is gone is taken from its kept copy, and only the server's own addresses are asked", async () => {
  const asked: string[] = [];
  const run = copies((request) => {
    asked.push(request.url);
    return request.url.startsWith("gooko-file://fs") ? new Response('{"error":{"code":"not_found","message":"gone"}}', { status: 404 }) : new Response("kept");
  });
  const urls = ["blob:null/1", "https://example.com/x", "gooko-file://fs/?path=%2Fx", "gooko-file://files/kept"];
  const copy = await run.copy({ ...file, urls }, () => true, ignore);
  assert.equal(fs.readFileSync(copy?.file ?? "", "utf8"), "kept");
  assert.deepEqual(asked, urls.slice(2));
  await assert.rejects(
    run.copy({ ...file, urls: urls.slice(0, 3) }, () => true, ignore),
    /^Error: gone$/,
  );
});

test("kept copies do not fill the disk: the oldest go once they pass the limit", async () => {
  fs.mkdirSync(copiesDir());
  for (const [i, name] of ["old.mov", "new.mov"].entries()) {
    const full = path.join(copiesDir(), name);
    // Sparse: the size counts, no blocks are written.
    fs.writeFileSync(full, "");
    fs.truncateSync(full, 1.5 * GB);
    fs.utimesSync(full, new Date(), new Date(Date.now() - (2 - i) * 60_000));
  }
  await copies(body(1).response).copy(file, () => true, ignore);
  const left = listed(copiesDir());
  assert.equal(left.length, 2);
  assert.ok(left.includes("new.mov") && !left.includes("old.mov"));
});

test("unpairing leaves no copy of the server's files, not even one still being written", async () => {
  const run = copies(() => body(1).response());
  const kept = await run.copy(file, () => true, ignore);
  assert.ok(fs.existsSync(kept?.file ?? ""));
  let started = () => {};
  const writing = new Promise<void>((resolve) => (started = resolve));
  const slow = copies(() => {
    const first = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new Uint8Array(KB)) });
    return new Response(first, { headers: { "content-type": "video/quicktime" } });
  });
  const cut = slow.copy(
    file,
    () => true,
    () => started(),
  );
  await writing;
  slow.clear();
  assert.equal(await cut, undefined);
  assert.deepEqual(listed(copiesDir()), []);
});
