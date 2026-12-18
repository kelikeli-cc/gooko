import assert from "node:assert/strict";
import { test } from "node:test";
import { collectCallImages, type ProjectedToolResultEntry, shownInAnswer, type ToolImage } from "../apps/desktop/src/views/conversation/toolImages.ts";

const ID_A = "a".repeat(64);
const ID_B = "b".repeat(64);
const ID_C = "c".repeat(64);

const png = (
  callId: string,
  name: string,
  args: unknown,
  text: string,
  fileId: string,
  source: "inline" | "path" = "inline",
  sourcePath?: string,
): { call: { callId: string; name: string; args: unknown }; result: ProjectedToolResultEntry } => ({
  call: { callId, name, args },
  result: {
    seq: 1,
    id: `tr-${callId}`,
    kind: "tool_result",
    callId,
    toolName: name,
    isError: false,
    output: text,
    files: [
      {
        file: {
          id: fileId,
          name: "shot.png",
          mediaType: "image/png",
          size: 512,
          width: 800,
          height: 600,
          ...(sourcePath ? { sourcePath } : {}),
        },
        source,
      },
    ],
  },
});

test("a picture `read` opened is not shown again under an answer that embeds the same file", () => {
  const path = "/Users/me/.gooko/sessions/s/tmp/entry2.png";
  const { call, result } = png("c1", "read", { path }, "Read image file [image/png]", ID_A);
  const out: ToolImage[] = [];
  collectCallImages(call, new Map([["c1", result]]), new Set(), out);
  assert.equal(out.length, 1);
  assert.equal(out[0]?.file.sourcePath, path);
  assert.equal(shownInAnswer(out[0]!, new Set(), new Set([path])), true);
  assert.equal(shownInAnswer(out[0]!, new Set(), new Set()), false);
});

test("distinct file IDs stay distinct while identical file IDs deduplicate; non-read calls do not inherit read args.path", () => {
  const path = "/tmp/shot.png";
  const first = png("c1", "read", { path }, "Read image file [image/png]", ID_A);
  const second = png("c2", "read", { path }, "Read image file [image/png]", ID_B);
  const other = png("c3", "browser_screenshot", { path }, "ok", ID_C);
  const out: ToolImage[] = [];
  const results = new Map([
    ["c1", first.result],
    ["c2", second.result],
    ["c3", other.result],
  ]);
  const seen = new Set<string>();
  for (const { call } of [first, second, other]) collectCallImages(call, results, seen, out);
  assert.equal(out.length, 3);
  assert.equal(out[2]!.file.sourcePath, undefined);
});

test("inline tool image still deduplicates by sourcePath when resized read copy differs from answer image id", () => {
  const path = "/Users/me/.gooko/sessions/s/tmp/shot.png";
  const { call, result } = png("c-ext", "read", { path }, "Read image file [image/png]", ID_A, "inline");
  const out: ToolImage[] = [];
  collectCallImages(call, new Map([["c-ext", result]]), new Set(), out);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.file.id, ID_A);
  assert.equal(out[0]!.file.width, 800);
  assert.equal(out[0]!.file.height, 600);
  // Answer embedded the full-res original (different sha256 ID_B) at the same path: must still be hidden.
  assert.equal(shownInAnswer(out[0]!, new Set([ID_B]), new Set([path])), true);
  assert.equal(shownInAnswer(out[0]!, new Set([ID_A]), new Set()), true);
  assert.equal(shownInAnswer(out[0]!, new Set([ID_B]), new Set()), false);
});

test("path-based tool image at a reused path is NOT hidden when answer only embeds a newer capture with a different fileId", () => {
  const path = "/tmp/shot.png";
  const { call, result } = png("c1", "browser_screenshot", {}, `{"screenshotPath":"${path}"}`, ID_A, "path", path);
  const out: ToolImage[] = [];
  collectCallImages(call, new Map([["c1", result]]), new Set(), out);
  assert.equal(out.length, 1);
  // Answer shows a newer capture (ID_B) at the same `/tmp/shot.png`: older ID_A must remain visible in the strip.
  assert.equal(shownInAnswer(out[0]!, new Set([ID_B]), new Set([path])), false);
  assert.equal(shownInAnswer(out[0]!, new Set([ID_A]), new Set([path])), true);
});
