// Property-based tests for unified files SHA-256 content addressing, header parsing, and Markdown AST target extraction.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { blobPath, writeBlobBufferSync } from "../src/files/blobs.ts";
import { externalizeEntryImages } from "../src/files/ingest.ts";
import { extractEntryFileTargets } from "../src/files/scan-queue.ts";
import { FILE_SCAN_MAX_ATTEMPTS, FILE_SCAN_RETRY_WINDOW_MS, FILE_SCANNER_VERSION, fileScanAction, imageSize } from "../src/files/types.ts";
import { gookoHome } from "../src/home.ts";
import { isLocalTarget, unwrapTarget } from "../src/shared/local-target.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

/** Builds a minimal valid PNG header with the given width and height plus arbitrary payload bytes. */
function makePngBytes(width: number, height: number, tail: Uint8Array): Buffer {
  const header = Buffer.alloc(24);
  header.writeUInt32BE(0x89504e47, 0);
  header.writeUInt32BE(0x0d0a1a0a, 4);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return Buffer.concat([header, Buffer.from(tail)]);
}

propTest(
  "writeBlobBufferSync is content-addressed by SHA-256 and idempotent on repeated writes",
  property(gen.int(1, 2048), gen.int(1, 2048), gen.bytes({ minLength: 0, maxLength: 64 }), (w, h, tail) => {
    const root = mkdtempSync(join(tmpdir(), "gooko-pbt-files-"));
    try {
      const home = gookoHome({ GOOKO_HOME: root });
      const raw = makePngBytes(w, h, tail);
      const expectedSha = createHash("sha256").update(raw).digest("hex");

      const first = writeBlobBufferSync(home, raw);
      const second = writeBlobBufferSync(home, raw);

      assert.equal(first.id, expectedSha);
      assert.equal(first.created, true);
      assert.equal(second.id, expectedSha);
      assert.equal(second.created, false);
      assert.deepEqual(readFileSync(blobPath(home, expectedSha)), raw);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }),
);

propTest(
  "externalizeEntryImages is idempotent and preserves exact dimensions on valid PNGs",
  property(gen.int(1, 1024), gen.int(1, 1024), gen.bytes({ minLength: 0, maxLength: 32 }), (w, h, tail) => {
    const root = mkdtempSync(join(tmpdir(), "gooko-pbt-ext-"));
    try {
      const home = gookoHome({ GOOKO_HOME: root });
      const store = testStore(join(root, "app.sqlite"));
      store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
      const raw = makePngBytes(w, h, tail);
      const entry = {
        type: "message",
        message: {
          role: "user",
          content: [{ type: "image", mimeType: "image/png", data: raw.toString("base64") }],
        },
      };
      const first = externalizeEntryImages(home, entry);
      assert.equal(first.changed, true);
      assert.equal(first.images.length, 1);
      assert.equal(first.images[0]!.file.width, w);
      assert.equal(first.images[0]!.file.height, h);

      const second = externalizeEntryImages(home, first.entry);
      assert.equal(second.changed, false);
      assert.equal(second.images.length, 0);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }),
);

propTest(
  "imageSize never throws on arbitrary bytes and always returns positive dimensions when defined",
  property(gen.bytes({ minLength: 0, maxLength: 128 }), (bytes) => {
    const dims = imageSize(Buffer.from(bytes));
    if (dims !== undefined) {
      assert.ok(Number.isInteger(dims.width) && dims.width > 0);
      assert.ok(Number.isInteger(dims.height) && dims.height > 0);
    }
  }),
);

propTest(
  "fileScanAction enforces version upgrade, done skip, retry cap, and retry window invariants",
  property(
    gen.option(
      gen.record({
        state: gen.constantFrom("done", "pending"),
        attempts: gen.int(0, 10),
        scanner: gen.int(0, FILE_SCANNER_VERSION + 2),
        ageMs: gen.option(gen.int(0, FILE_SCAN_RETRY_WINDOW_MS * 2)),
      }),
    ),
    (rec) => {
      const now = 1_770_000_000_000;
      if (rec === null) {
        assert.equal(fileScanAction(undefined, now), "first");
        return;
      }
      const action = fileScanAction(
        {
          state: rec.state,
          attempts: rec.attempts,
          scanner: rec.scanner,
          scannedAt: rec.ageMs === null ? null : now - rec.ageMs,
        },
        now,
      );
      if (rec.scanner < FILE_SCANNER_VERSION) {
        assert.equal(action, "rescan");
      } else if (rec.state === "done" || rec.attempts >= FILE_SCAN_MAX_ATTEMPTS || (rec.ageMs !== null && rec.ageMs >= FILE_SCAN_RETRY_WINDOW_MS)) {
        assert.equal(action, "skip");
      } else {
        assert.equal(action, "rescan");
      }
    },
  ),
);

const safeFileNameGen = gen.string({ minLength: 1, maxLength: 16, charset: "alphanumeric" }).map((s) => `/tmp/pbt-${s}.png`);

propTest(
  "extractEntryFileTargets ignores fenced and inline code, deduplicates targets, caps at 64, and prioritizes images over links",
  property(
    gen.array(safeFileNameGen, { minLength: 0, maxLength: 40 }),
    gen.array(safeFileNameGen, { minLength: 0, maxLength: 40 }),
    gen.array(safeFileNameGen, { minLength: 0, maxLength: 10 }),
    (images, links, codeOnly) => {
      const uniqueImages = [...new Set(images)];
      const uniqueCodeOnly = [...new Set(codeOnly)].filter((p) => !uniqueImages.includes(p) && !links.includes(p));
      const lines = [
        ...uniqueCodeOnly.map((p) => `\`\`\`md\n![code](${p})\n[code-link](${p})\n\`\`\``),
        ...uniqueCodeOnly.map((p) => `Inline \`![in](${p})\` and \`[in](${p})\``),
        ...images.map((p) => `![img](${p})`),
        ...links.map((p) => `[doc](${p})`),
      ];
      const entry = { type: "message", message: { role: "assistant", content: lines.join("\n") } };
      const targets = extractEntryFileTargets(entry);

      assert.ok(targets.length <= 64);
      assert.equal(new Set(targets.map((t) => `${t.role}\0${t.target}`)).size, targets.length);
      for (const forbidden of uniqueCodeOnly) {
        assert.ok(!targets.some((t) => t.target === forbidden), `code-only path leaked: ${forbidden}`);
      }
      const expectedImages = uniqueImages.slice(0, 64);
      for (const img of expectedImages) {
        assert.ok(
          targets.some((t) => t.target === img && t.role === "markdown_media"),
          `image ${img} missing or downgraded`,
        );
      }
    },
  ),
);

propTest(
  "isLocalTarget rejects external/opaque schemes and anchors under arbitrary angle/quote wrapping; unwrapTarget is idempotent",
  property(
    gen.constantFrom("https://", "http://", "mailto:", "javascript:", "data:", "tel:", "blob:", "#", "//"),
    gen.string({ minLength: 1, maxLength: 40, charset: "alphanumeric" }),
    gen.constantFrom("none", "angle", "double", "single"),
    (prefix, rest, wrap) => {
      const raw = `${prefix}${rest}`;
      const wrapped = wrap === "angle" ? `<${raw}>` : wrap === "double" ? `"${raw}"` : wrap === "single" ? `'${raw}'` : raw;
      assert.equal(isLocalTarget(wrapped), false, `non-local target misclassified: ${wrapped}`);
      assert.equal(unwrapTarget(unwrapTarget(wrapped)), unwrapTarget(wrapped));
    },
  ),
);
