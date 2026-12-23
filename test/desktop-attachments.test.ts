import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_LIMITS, sortIncoming, splitFileName, tooLargeText } from "../apps/desktop/src/attachments.ts";
import { createDraftStore } from "../apps/desktop/src/drafts.ts";
import { uploadFileViaBridge } from "../apps/desktop/src/files/resolver.ts";

const file = (name: string, size: number) => ({ name, size });
const names = (files: readonly { readonly name: string }[]) => files.map((f) => f.name);

test("a file over the server's limit is refused by itself and takes no place from the others", () => {
  const sorted = sortIncoming([file("huge.zip", 101), file("a.txt", 100), file("huge.mp4", 500), file("b.txt", 1)], 1, { maxFileBytes: 100, maxFiles: 3 });
  assert.deepEqual(names(sorted.take), ["a.txt", "b.txt"]);
  assert.deepEqual(names(sorted.tooLarge), ["huge.zip", "huge.mp4"]);
  assert.equal(sorted.tooMany, false);
});

test("files past the message's room are left out and said, also when it is full already", () => {
  const limits = { maxFileBytes: 100, maxFiles: 2 };
  const over = sortIncoming([file("a", 1), file("b", 1)], 1, limits);
  assert.deepEqual([names(over.take), over.tooMany], [["a"], true]);
  const full = sortIncoming([file("a", 1)], 3, limits);
  assert.deepEqual([names(full.take), full.tooMany], [[], true]);
});

test("nothing is refused while the server has not said what it takes", () => {
  const sorted = sortIncoming([file("huge.zip", 2 ** 40)], 50, NO_LIMITS);
  assert.deepEqual([names(sorted.take), sorted.tooLarge.length, sorted.tooMany], [["huge.zip"], 0, false]);
});

test("a file just over the limit is not said to be exactly as large as the limit", () => {
  const max = 500 * 1024 * 1024;
  const t = (_key: string, params?: object) => JSON.stringify(params);
  assert.equal(tooLargeText(t as Parameters<typeof tooLargeText>[0], max + 1, { maxFileBytes: max, maxFiles: 1 }), '{"size":"500.1 MB","max":"500 MB"}');
});

test("taking an attachment out of the draft stops its upload, and only its own", async () => {
  const stopped: string[] = [];
  const keys: string[] = [];
  const bridge = {
    uploadBinary: ({ uploadKey }: { readonly uploadKey: string }) => {
      keys.push(uploadKey);
      return new Promise<never>(() => undefined);
    },
    cancelUpload: (key: string) => void stopped.push(key),
  };
  const drafts = createDraftStore({ storage: null });
  for (const id of ["a", "b"]) {
    const stop = new AbortController();
    drafts.appendAttachment("main", { id, name: id, size: 1, isImage: false, status: "uploading", cancel: () => stop.abort() });
    void uploadFileViaBridge(bridge, "main", new File(["x"], id), { signal: stop.signal });
  }
  while (keys.length < 2) await new Promise((resolve) => setImmediate(resolve));
  drafts.removeAttachment("main", "b");
  assert.deepEqual(stopped, [keys[1]]);
});

test("a long file name keeps its end, and no character is lost or halved", () => {
  assert.deepEqual(splitFileName("notes.md"), ["notes.md", ""]);
  const name = "🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪🧪季度报告🧪.zip";
  const [head, tail] = splitFileName(name);
  assert.equal(head + tail, name);
  assert.ok(tail.endsWith("报告🧪.zip"));
  assert.ok(head.isWellFormed() && tail.isWellFormed());
});
