// A desktop release the person skipped stays skipped after a restart, until a newer one is published
// (apps/desktop/electron/updater.ts, kept in window-state.json by apps/desktop/electron/window-state.ts).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { createDesktopUpdater } = require("../apps/desktop/electron/updater.ts");
const { loadWindowState, parseWindowState, saveWindowState } = require("../apps/desktop/electron/window-state.ts");

const SHA = "b".repeat(64);
const release = (build: number) => ({
  version: "0.2.0",
  build,
  arch: process.arch === "x64" ? "x64" : "arm64",
  platform: "darwin",
  sha256: SHA,
  size: 1000,
  publishedAt: "2026-12-12T00:00:00Z",
  zipPath: `https://github.com/acme/app/releases/download/v0.2.0-${build}/Gooko-darwin-arm64.zip`,
});

type State = { phase: string; dismissed: boolean; release?: { build: number } };

test("the skipped release is kept in window-state.json, and anything else there is dropped", () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-dismissed-"));
  try {
    const file = join(dir, "window-state.json");
    saveWindowState(file, { theme: "dark", dismissedUpdate: "0.2.0-7" });
    assert.deepEqual(loadWindowState(file), { theme: "dark", dismissedUpdate: "0.2.0-7" });
    assert.deepEqual(parseWindowState({ dismissedUpdate: "1.0.0-beta.1-12" }), { dismissedUpdate: "1.0.0-beta.1-12" });
    // The Beta channel is kept; Stable is no entry, and nothing else is read as a channel.
    assert.deepEqual(parseWindowState({ updateChannel: "beta" }), { updateChannel: "beta" });
    assert.deepEqual(parseWindowState({ updateChannel: "stable" }), {});
    assert.deepEqual(parseWindowState({ updateChannel: "nightly" }), {});
    for (const dismissedUpdate of [7, "", "0.2.0", "../x-1", "0.2.0-7\n", "a b-1"]) assert.deepEqual(parseWindowState({ dismissedUpdate }), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a skipped release stays skipped after a restart, until a newer one appears", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-dismiss-restart-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.2.0", gookoBuild: 5, gookoReleaseFeed: "https://example.com/latest.json" }));
  const savedFeed = process.env.GOOKO_RELEASE_FEED;
  delete process.env.GOOKO_RELEASE_FEED;
  // The updater offers only a build for the Mac it runs on.
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  try {
    let kept: string | undefined;
    let published = release(7);
    const start = () => {
      const handlers = new Map<string, () => Promise<State> | State>();
      createDesktopUpdater({
        app: { getAppPath: () => dir, isPackaged: false },
        ipcMain: { handle: (name: string, fn: never) => handlers.set(name, fn) },
        net: { fetch: async () => new Response(JSON.stringify(published)) },
        shell: { openExternal: async () => undefined },
        trusted: () => true,
        refreshProxy: async () => undefined,
        onStateChange: () => undefined,
        dismissedRelease: () => kept,
        rememberDismissedRelease: (key: string) => {
          kept = key;
        },
      });
      return {
        check: async () => (await handlers.get("gooko:checkForUpdate")!()) as State,
        dismiss: async () => (await handlers.get("gooko:dismissUpdate")!()) as State,
      };
    };

    const first = start();
    assert.deepEqual(await first.check().then((s) => [s.phase, s.release?.build, s.dismissed]), ["available", 7, false]);
    assert.equal((await first.dismiss()).dismissed, true);
    assert.equal(kept, "0.2.0-7");

    // The next start reads the feed again: the same release is still skipped.
    const second = start();
    assert.deepEqual(await second.check().then((s) => [s.phase, s.release?.build, s.dismissed]), ["available", 7, true]);

    // A newer one is offered.
    published = release(8);
    assert.deepEqual(await second.check().then((s) => [s.release?.build, s.dismissed]), [8, false]);
  } finally {
    Object.defineProperty(process, "platform", platform);
    if (savedFeed !== undefined) process.env.GOOKO_RELEASE_FEED = savedFeed;
    rmSync(dir, { recursive: true, force: true });
  }
});
