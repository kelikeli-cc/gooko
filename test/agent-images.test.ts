// Pictures on their way to the model (src/agent/images.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ImageContent } from "@earendil-works/pi-ai";
import { fitPrompt, fitResult } from "../src/agent/images.ts";
import { imageSize } from "../src/files/types.ts";
import { projectUserText } from "../src/files/user-entry.ts";

const picture = (mimeType: string, bytes: Buffer): ImageContent => ({ type: "image", mimeType, data: bytes.toString("base64") });
const to = (resize: boolean) => ({ model: undefined, settings: { getImageAutoResize: () => resize } });
const text = (text: string) => ({ type: "text" as const, text });

/** A plain 24-bit BMP. */
function bmp(width: number, height: number): Buffer {
  const row = Math.ceil((width * 3) / 4) * 4;
  const file = Buffer.alloc(54 + row * height, 0x7f);
  file.fill(0, 0, 54);
  file.write("BM");
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  file.writeUInt32LE(row * height, 34);
  return file;
}

// The provider would refuse it, and every later request with it.
test("a picture nothing can read does not reach the conversation with a tool's result", async () => {
  const content = [text("before"), picture("image/png", Buffer.from("words, not a picture")), text("after")];
  const fitted = await fitResult(content, to(true));
  assert.deepEqual(fitted.slice(0, 2), [text("before"), text("after")]);
  assert.equal(fitted.length, 3, "the model is told");
});

test("a picture keeps its size when the settings say so, in a format the model reads", async () => {
  const [, image] = (await fitPrompt("look", [picture("image/bmp", bmp(2400, 10))], to(false))) as [unknown, ImageContent];
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(imageSize(Buffer.from(image.data, "base64")), { width: 2400, height: 10 });
});

test("what the model is told of a picture is no part of the person's words", async () => {
  const [said] = await fitPrompt("look", [picture("image/bmp", bmp(2400, 10))], to(true));
  assert.ok(said?.type === "text");
  assert.match(said.text, /2400x10/);
  assert.equal(projectUserText(said.text, undefined, { hasFiles: true }), "look");
});
