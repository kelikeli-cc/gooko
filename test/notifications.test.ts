import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";

const require = createRequire(import.meta.url);
const { countDockBadge, createAvatarStore, createNotificationController, describeAssistant, fnv1aHex } =
  require("../apps/desktop/electron/notifications.ts") as {
    fnv1aHex: (input: string) => string;
    describeAssistant: (
      conversation: Record<string, unknown>,
      assistants: readonly Record<string, unknown>[],
    ) => { title: string; avatar: { preset?: string; cacheKey?: string } };
    countDockBadge: (conversations: unknown, tasks: unknown, opts?: { focused?: boolean; subscribedIds?: ReadonlySet<string> }) => number;
    createNotificationController: (deps: Record<string, unknown>) => {
      restore: (saved: { notifications?: boolean }) => void;
      enabled: () => boolean;
      setEnabled: (on: boolean) => void;
      show: (
        notification: { conversationId: string; title: string; body: string; quiet?: boolean; timeSensitive?: boolean },
        lists?: { conversations?: readonly Record<string, unknown>[]; assistants?: readonly Record<string, unknown>[] },
      ) => void;
    };
    createAvatarStore: (opts: {
      presetDir: string;
      cacheDir: string;
      nativeImage: { createFromBuffer: (buf: Buffer) => { size: number; isEmpty: () => boolean } };
    }) => {
      saveDataUrl: (key: string, dataUrl: string) => boolean;
      resolve: (descriptor: { preset?: string; cacheKey?: string } | undefined) => { size: number; isEmpty: () => boolean } | undefined;
    };
  };

describe("long-term assistant desktop notifications", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "gooko-notifications-"));
  after(() => rmSync(tempRoot, { recursive: true, force: true }));

  const assistants = [
    { id: "biscuit", name: "Biscuit", conversationId: "assistant_u1_biscuit", avatar: { kind: "preset", id: "starlight" } },
    { id: "pip", name: "皮皮", conversationId: "assistant_u1_pip" },
    { id: "star", name: "Starlight", conversationId: "assistant_u1_star", avatar: { kind: "image", fileId: "a".repeat(64) } },
  ];

  it("resolves preset, drawn, chosen and specialist monogram descriptors", () => {
    const art = { v: 1, bg: "#192532", mirror: false, shapes: [] };
    const mainArt = describeAssistant({ id: "main_u1", kind: "main", title: "My Gooko", avatar: { kind: "art", art } }, assistants);
    assert.equal(mainArt.title, "My Gooko");
    assert.equal(mainArt.avatar.preset, "gooko");
    assert.equal(mainArt.avatar.cacheKey, `art:${fnv1aHex(JSON.stringify(art))}`);

    const mainPreset = describeAssistant({ id: "main_u1", kind: "main", title: "Star", avatar: { kind: "preset", id: "starlight" } }, assistants);
    assert.deepEqual(mainPreset.avatar, { preset: "starlight" });
    // A chosen picture is the PNG the renderer drew of it, looked up by its key.
    const chosen = describeAssistant({ id: "assistant_u1_star", kind: "assistant", title: "Starlight" }, assistants);
    assert.deepEqual(chosen.avatar, { cacheKey: `img:${fnv1aHex("a".repeat(64))}` });

    const mono = describeAssistant({ id: "assistant_u1_pip", kind: "assistant", title: "Fallback" }, assistants);
    assert.equal(mono.title, "皮皮");
    assert.equal(mono.avatar.cacheKey, `mono:${fnv1aHex("pip\n皮皮")}`);

    // A preset this app no longer ships shows the default: Gooko's picture for a person's own Gooko, the initials for an assistant.
    const mainRetired = describeAssistant({ id: "main_u1", kind: "main", title: "Gooko", avatar: { kind: "preset", id: "retired" } }, assistants);
    assert.deepEqual(mainRetired.avatar, { preset: "gooko" });
    const retired = [{ id: "pip", name: "皮皮", conversationId: "assistant_u1_pip", avatar: { kind: "preset", id: "retired" } }];
    const assistantRetired = describeAssistant({ id: "assistant_u1_pip", kind: "assistant", title: "Fallback" }, retired);
    assert.deepEqual(assistantRetired.avatar, { cacheKey: `mono:${fnv1aHex("pip\n皮皮")}` });
  });

  it("counts the assistants' unread conversations plus the tasks stuck on the person for the Dock badge, as the iPhone's app badge does", () => {
    const convs = [
      { id: "main_u1", kind: "main", unread: true },
      { id: "assistant_u1_biscuit", kind: "assistant", unread: true },
      { id: "assistant_u1_pip", kind: "assistant", unread: false },
      { id: "assistant_u1_gone", kind: "assistant", unread: true, setup: "archived" },
      { id: "session-1", kind: "session", unread: true },
      { id: "run-1", kind: "run", unread: true },
    ];
    const tasks = [
      { id: "t1", attention: "blocked", reason: "question" },
      { id: "t2", attention: "blocked", reason: "failed" },
      { id: "t3", attention: "yours", reason: "todo" },
      { id: "t4", attention: "news", reason: "reply" },
      { id: "t5", attention: "running", reason: "running" },
      { id: "t6", attention: "parked", reason: "parked" },
      { id: "t7", attention: "quiet", reason: "idle" },
      { id: "t8", attention: "done", reason: "done" },
    ];
    // Assistants only: an unread session (its task's news), an archived assistant and a run are not counted.
    assert.equal(countDockBadge(convs, [], { focused: false, subscribedIds: new Set(["main_u1"]) }), 2);
    // The assistant on screen is not counted while the window is focused; unfocused it is.
    assert.equal(countDockBadge(convs, [], { focused: true, subscribedIds: new Set(["main_u1"]) }), 1);
    assert.equal(countDockBadge(convs, [], { focused: false, subscribedIds: new Set(["main_u1", "assistant_u1_biscuit"]) }), 2);
    // Tasks: only the ones stuck on the person, added to the assistants'.
    assert.equal(countDockBadge([], tasks), 2);
    assert.equal(countDockBadge(convs, tasks, { focused: true, subscribedIds: new Set(["main_u1"]) }), 3);
    assert.equal(
      countDockBadge(
        [],
        tasks.filter((task) => task.attention !== "blocked"),
      ),
      0,
    );
    // What arrives is not assumed well-formed: a non-array, or null entries, count nothing.
    assert.equal(countDockBadge(undefined, undefined), 0);
    assert.equal(countDockBadge([null, undefined, {}], [null, undefined, {}, ...tasks.slice(0, 1)]), 1);
  });

  it("loads bundled preset PNGs and validates/persists dynamic avatar PNG cache entries", () => {
    const presetDir = resolve("apps/desktop/electron/avatars");
    const cacheDir = join(tempRoot, "avatar-cache");
    const fakeNativeImage = {
      createFromBuffer: (buf: Buffer) => ({ size: buf.length, isEmpty: () => buf.length === 0 }),
    };
    const store = createAvatarStore({ presetDir, cacheDir, nativeImage: fakeNativeImage });

    // Bundled preset PNGs load cleanly.
    for (const preset of ["gooko", "starlight"]) {
      const img = store.resolve({ preset });
      assert.ok(img && img.size > 100, `preset ${preset}.png should load`);
    }
    // A preset with no PNG here resolves to nothing rather than a broken image.
    assert.equal(store.resolve({ preset: "retired" }), undefined);

    // Rejects invalid keys, non-PNG data URLs, and forged headers.
    assert.equal(store.saveDataUrl("../evil", "data:image/png;base64,iVBORw0KGgo="), false);
    assert.equal(store.saveDataUrl("art:12345678", "data:image/svg+xml;base64,PHN2Zz4="), false);
    assert.equal(store.saveDataUrl("art:12345678", `data:image/png;base64,${Buffer.from("not-a-png-at-all-1234567890").toString("base64")}`), false);

    // Valid PNG persists to disk and survives creating a fresh store instance.
    const realPng = readFileSync(join(presetDir, "gooko.png"));
    const key = "art:deadbeef";
    assert.equal(store.saveDataUrl(key, `data:image/png;base64,${realPng.toString("base64")}`), true);

    const reloadedStore = createAvatarStore({ presetDir, cacheDir, nativeImage: fakeNativeImage });
    const resolved = reloadedStore.resolve({ preset: "gooko", cacheKey: key });
    assert.equal(resolved?.size, realPng.length);
  });

  it("draws the notification the server sent: its words, the conversation's avatar; nothing while off or in front", () => {
    const shown: { title: string; body: string; groupId: string; silent: boolean }[] = [];
    let opened: string | undefined;
    let click: (() => void) | undefined;
    class FakeNotification {
      static isSupported = () => true;
      readonly options: { title: string; body: string; groupId: string; silent: boolean };
      constructor(options: { title: string; body: string; groupId: string; silent: boolean }) {
        this.options = options;
      }
      on(event: string, listener: () => void) {
        if (event === "click") click = listener;
      }
      show() {
        shown.push(this.options);
      }
    }
    let focused = false;
    const controller = createNotificationController({
      app: { getPath: () => tempRoot },
      Notification: FakeNotification,
      nativeImage: { createFromBuffer: () => undefined },
      presetDir: tempRoot,
      isFocused: () => focused,
      viewing: () => "main_u1",
      onOpenConversation: (id: string) => {
        opened = id;
      },
    });
    const lists = { conversations: [{ id: "main_u1", kind: "main", title: "Gooko" }], assistants };
    const reply = { conversationId: "main_u1", title: "Gooko", body: "Done" };
    controller.show(reply, lists);
    assert.deepEqual(shown, [{ title: "Gooko", body: "Done", groupId: "main_u1", silent: false }]);
    click?.();
    assert.equal(opened, "main_u1");
    // A session's question, which the lists have no avatar for, is drawn too.
    controller.show({ conversationId: "s1", title: "Fix login", body: "Which branch?" });
    assert.equal(shown.length, 2);

    // The window came forward since the server decided: nothing.
    focused = true;
    controller.show(reply, lists);
    assert.equal(shown.length, 2);
    focused = false;

    controller.setEnabled(false);
    assert.equal(controller.enabled(), false);
    controller.show(reply, lists);
    assert.equal(shown.length, 2);
    controller.restore({ notifications: true });
    controller.show(reply, lists);
    assert.equal(shown.length, 3);

    // In the person's quiet hours: shown all the same, without a sound.
    controller.show({ ...reply, quiet: true }, lists);
    assert.equal(shown.length, 4);
    assert.equal(shown[3]!.silent, true);

    // An emergency sounds in quiet hours too, and shows with the window in front unless that conversation is on screen.
    controller.show({ ...reply, quiet: true, timeSensitive: true }, lists);
    assert.equal(shown[4]!.silent, false);
    focused = true;
    controller.show({ conversationId: "s1", title: "Deploy", body: "Down", timeSensitive: true });
    assert.equal(shown.length, 6);
    controller.show({ ...reply, timeSensitive: true }, lists);
    assert.equal(shown.length, 6);
  });
});
