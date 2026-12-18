// Clean user-text projection of a message that carried files.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ATTACHMENT_ONLY_TEXT, projectUserText } from "../src/files/user-entry.ts";

test("Pi's resize note is stripped from the owner's words when files are attached", () => {
  assert.equal(
    projectUserText("你好你好\n\n[Image: original 1536x2048, displayed at 1500x2000. Multiply coordinates by 1.02 to map to original image.]", undefined, {
      hasFiles: true,
    }),
    "你好你好",
  );
});

test("the line the server writes for a message with only pictures is not shown either", () => {
  assert.equal(projectUserText(ATTACHMENT_ONLY_TEXT.images, undefined, { hasFiles: true }), "");
  // Without attachments the same words are the person's own.
  assert.equal(projectUserText(ATTACHMENT_ONLY_TEXT.images, undefined, { hasFiles: false }), ATTACHMENT_ONLY_TEXT.images);
});
