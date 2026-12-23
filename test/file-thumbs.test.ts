import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { thumbPath, writeBlobBufferSync } from "../src/files/blobs.ts";
import { resolveThumbOrOriginalAsync, thumbMaxDim } from "../src/files/thumbs.ts";
import { scratch } from "./helpers.ts";

/** A PNG header of this size (what the thumbnail code reads), padded to `bytes`. */
function png(width: number, height: number, bytes = 64): Buffer {
  const buf = Buffer.alloc(bytes);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(buf);
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 2;
  return buf;
}

const widthOf = (size: { width: number; height: number }) => Math.round((size.width / size.height) * thumbMaxDim(size));

test("a tall picture's thumbnail is wide enough for the box it is shown in", () => {
  assert.equal(widthOf({ width: 1080, height: 10_800 }), 720);
  assert.equal(widthOf({ width: 600, height: 6_000 }), 600, "never enlarged");
  const endless = { width: 1080, height: 108_000 };
  assert.ok(widthOf(endless) * thumbMaxDim(endless) <= 12_100_000, "a client can decode it");
  assert.equal(thumbMaxDim({ width: 1179, height: 2556 }), 960, "a phone screenshot is shown whole");
  assert.equal(thumbMaxDim({ width: 5000, height: 800 }), 960);
  assert.equal(thumbMaxDim(undefined), 960);
});

test("a tall picture's narrow thumbnail from an earlier version is made again, once", async () => {
  const home = { root: scratch("thumbs-") };
  const blob = writeBlobBufferSync(home, png(1080, 10_800, 200_000));
  const old = thumbPath(home, blob.id, ".jpg");
  mkdirSync(dirname(old), { recursive: true });
  writeFileSync(old, png(96, 960));

  const asked: number[] = [];
  const resize = async (_from: string, to: string, _format: "jpeg" | "png", maxDim: number) => {
    asked.push(maxDim);
    writeFileSync(to, png(Math.round(maxDim / 10), maxDim));
  };
  const size = { width: 1080, height: 10_800 };
  assert.equal((await resolveThumbOrOriginalAsync(home, blob.id, "image/png", size, resize))?.isThumb, true);
  // The size from the file's own header, when the database has none.
  await resolveThumbOrOriginalAsync(home, blob.id, "image/png", undefined, resize);
  assert.deepEqual(asked, [7200]);
});
