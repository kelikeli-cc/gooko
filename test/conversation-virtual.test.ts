import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { clearExpandStore, getConversationExpandStore } from "../apps/desktop/src/views/conversation/expandStore.ts";
import {
  extractGalleryCatalog,
  type GalleryItemLike,
  type GalleryMergeLiveItem,
  type GalleryToolResultEntry,
  mergeGalleryItems,
} from "../apps/desktop/src/views/conversation/galleryCatalog.ts";
import { toolStepOf } from "../src/shared/tool-step.ts";

describe("Conversation gallery catalog and expand store", () => {
  it("extracts gallery catalog in tool-call and Markdown appearance order, skipping videos and deduplicating by fileId", () => {
    const toolShotId = "0".repeat(64);
    const beforeId = "1".repeat(64);
    const afterId = "2".repeat(64);
    const videoId = "3".repeat(64);
    const fileUriId = "4".repeat(64);
    const userSvgId = "5".repeat(64);

    const toolResults = new Map<string, GalleryToolResultEntry>([
      [
        "call_1",
        {
          seq: 10,
          id: "tr1",
          kind: "tool_result",
          callId: "call_1",
          isError: false,
          files: [
            {
              source: "path",
              file: {
                id: toolShotId,
                name: "tool-shot.png",
                mediaType: "image/png",
                size: 1200,
                width: 1440,
                height: 900,
                sourcePath: "/tmp/tool-shot.png",
              },
            },
          ],
        },
      ],
    ]);

    const items: GalleryItemLike[] = [
      {
        kind: "user",
        id: "u1",
        entry: {
          seq: 9,
          id: "u1",
          kind: "user",
          text: "check svg",
          files: [{ id: userSvgId, name: "icon.svg", mediaType: "image/svg+xml", size: 200 }],
        },
      },
      {
        kind: "assistant",
        id: "a1",
        entries: [
          {
            seq: 11,
            id: "a1",
            kind: "assistant",
            parts: [
              { type: "tool_call", callId: "call_1", name: "browser_screenshot", args: {}, step: toolStepOf("browser_screenshot", {}) },
              {
                type: "text",
                text: `Before: ![before](gooko://files/${beforeId})\nAfter: ![after](gooko://files/${afterId})\nFile: ![f](gooko://files/${fileUriId})`,
              },
            ],
            embeddedFileIds: [beforeId, afterId, videoId, toolShotId, fileUriId],
            files: {
              [afterId]: { id: afterId, name: "a_after.png", mediaType: "image/png", size: 800, width: 800, height: 600, sourcePath: "/tmp/a_after.png" },
              [videoId]: { id: videoId, name: "clip.mp4", mediaType: "video/mp4", size: 9000, width: 1920, height: 1080, sourcePath: "/tmp/clip.mp4" },
              [toolShotId]: {
                id: toolShotId,
                name: "reused-shot.png",
                mediaType: "image/png",
                size: 1200,
                width: 1440,
                height: 900,
                sourcePath: "/tmp/reused-shot.png",
              },
              [beforeId]: { id: beforeId, name: "z_before.png", mediaType: "image/png", size: 1000, width: 1200, height: 800, sourcePath: "/tmp/z_before.png" },
              [fileUriId]: { id: fileUriId, name: "c_file.png", mediaType: "image/png", size: 400, sourcePath: "/tmp/c_file.png" },
            },
          },
        ],
      },
    ];

    const catalog = extractGalleryCatalog(
      items,
      (id, opts) => (opts?.variant === "thumb" ? `gooko-file://files/${id}?variant=thumb` : `gooko-file://files/${id}`),
      toolResults,
    );

    assert.deepEqual(
      catalog.map((c) => c.id),
      [`file:${toolShotId}`, `file:${beforeId}`, `file:${afterId}`, `file:${fileUriId}`],
    );
    assert.equal(catalog[0]?.name, "tool-shot.png");
    assert.equal(catalog[0]?.meta, "1440 × 900");
    assert.equal(catalog[1]?.name, "z_before.png");
    assert.equal(catalog[2]?.name, "a_after.png");
    assert.equal(catalog[3]?.hostPath, "/tmp/c_file.png");
  });

  it("has every picture a run card's report shows, also those its closed line only counts", () => {
    const ids = ["1", "2", "3", "4", "5", "6"].map((n) => n.repeat(64));
    const files = Object.fromEntries(ids.map((id) => [id, { id, name: `${id[0]}.png`, mediaType: "image/png", size: 1 }]));
    const card = { kind: "session", conversationId: "s-1", title: "Fix login", state: "done", at: 1, reply: "Done.", files, embeddedFileIds: ids } as const;
    const entry = { seq: 1, id: "n1", kind: "notice", notice: { kind: "notes", body: "", preview: "", count: 1, cards: [card] } } as const;
    const catalog = extractGalleryCatalog([{ kind: "notice", id: "n1", entry }], (id) => `gooko-file://files/${id}`);
    assert.deepEqual(
      catalog.map((picture) => picture.id),
      ids.map((id) => `file:${id}`),
    );
  });

  it("merges catalog and live mounted images: interleaves non-catalog extras, preserves catalog metadata, and retains active snapshots", () => {
    const catalog = [
      {
        id: "file:c1",
        url: "gooko-file://files/c1",
        thumbUrl: "gooko-file://files/c1?variant=thumb",
        name: "c1.png",
        meta: "1000 × 500",
        hostPath: "/tmp/c1.png",
      },
      {
        id: "file:c2",
        url: "gooko-file://files/c2",
        thumbUrl: "gooko-file://files/c2?variant=thumb",
        name: "c2.png",
        meta: "800 × 600",
        hostPath: "/tmp/c2.png",
      },
    ];
    // Simulate DOM order: user-1 (pos 10) -> file:c1 (pos 20) -> user-2 (pos 30) -> file:c2 (pos 40) -> user-3 (pos 50)
    const liveById = new Map<string, GalleryMergeLiveItem>([
      ["user-1", { id: "user-1", url: "blob:u1", name: "u1.png", sortKey: 10 }],
      // Live c1 omits `meta` and `hostPath` (`undefined`): catalog metadata must be preserved!
      ["file:c1", { id: "file:c1", url: "gooko-file://files/c1", name: "c1.png", alt: "First shot", sortKey: 20 }],
      ["user-2", { id: "user-2", url: "blob:u2", name: "u2.png", sortKey: 30 }],
      ["file:c2", { id: "file:c2", url: "gooko-file://files/c2", name: "c2.png", sortKey: 40 }],
      ["user-3", { id: "user-3", url: "blob:u3", name: "u3.png", sortKey: 50 }],
    ]);
    const cmp = (a: unknown, b: unknown) => Number(a) - Number(b);

    const merged = mergeGalleryItems(catalog, liveById, cmp);
    assert.deepEqual(
      merged.map((m) => m.id),
      ["user-1", "file:c1", "user-2", "file:c2", "user-3"],
    );
    const c1 = merged.find((m) => m.id === "file:c1")!;
    assert.equal(c1.meta, "1000 × 500");
    assert.equal(c1.hostPath, "/tmp/c1.png");
    assert.equal(c1.thumbUrl, "gooko-file://files/c1?variant=thumb");
    assert.equal(c1.alt, "First shot");

    // Non-catalog active image unmounts mid-view: activeSnapshot keeps it visible in Lightbox.
    const unmountedActive = { id: "user-unmounted", url: "blob:active", name: "active.png" };
    const withSnapshot = mergeGalleryItems(catalog, liveById, cmp, unmountedActive);
    assert.equal(withSnapshot.at(-1)?.id, "user-unmounted");
  });

  it("isolates expand stores per conversation, refreshes LRU on access, notifies subscribers, and clears on unpair", () => {
    clearExpandStore();
    const a = getConversationExpandStore("conv-a");
    const b = getConversationExpandStore("conv-b");
    let notifications = 0;
    const unsub = a.subscribe(() => {
      notifications += 1;
    });
    a.set("tool:1", true);
    a.set("tool:1", true); // no-op: should not re-notify
    assert.equal(notifications, 1);
    assert.equal(a.get("tool:1"), true);
    assert.equal(b.get("tool:1"), undefined);
    unsub();

    // Fill past 32 conversations; touch conv-a first so conv-b is evicted instead of conv-a.
    getConversationExpandStore("conv-a");
    for (let i = 0; i < 31; i++) {
      getConversationExpandStore(`extra-${i}`).set("k", true);
    }
    assert.equal(getConversationExpandStore("conv-a").get("tool:1"), true);
    assert.equal(getConversationExpandStore("conv-b").get("tool:1"), undefined);

    clearExpandStore();
    assert.equal(getConversationExpandStore("conv-a").get("tool:1"), undefined);
  });
});
