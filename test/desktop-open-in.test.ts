// The conversation header's "Open in" menu lists the apps this Mac has: the table shared by lookup and launch, what
// the Launch Services script prints, the kept answer, and the rows the menu shows.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  createOpenInAppsLookup,
  INSTALLED_APPS_SCRIPT,
  installedAppsArgs,
  listedOpenInApps,
  OPEN_IN_APPS,
  openInAppBundleId,
} from "../apps/desktop/electron/open-in-apps.ts";
import { openInRows, sameOpenInApps } from "../apps/desktop/src/views/conversation/openInMenu.ts";

const keys = (apps: readonly { key: string }[]) => apps.map((app) => app.key);

describe("which apps are listed", () => {
  test("the script's lines pick the editors; Terminal is always there", () => {
    assert.deepEqual(keys(listedOpenInApps("com.microsoft.VSCode\n")), ["vscode", "terminal"]);
    assert.deepEqual(keys(listedOpenInApps("dev.zed.Zed\ncom.todesktop.230313mzl4w4u92\n")), ["cursor", "zed", "terminal"]);
    assert.deepEqual(keys(listedOpenInApps("  com.microsoft.VSCode \r\n")), ["vscode", "terminal"]);
  });

  test("no editor, an unknown line or a failed lookup leave Terminal only", () => {
    assert.deepEqual(keys(listedOpenInApps("\n")), ["terminal"]);
    assert.deepEqual(keys(listedOpenInApps("com.example.Other\nTerminal\n")), ["terminal"]);
    assert.deepEqual(keys(listedOpenInApps(undefined)), ["terminal"]);
  });

  test("the window gets a key, a name and a kind, not the bundle identifier", () => {
    assert.deepEqual(listedOpenInApps("com.microsoft.VSCode"), [
      { key: "vscode", name: "VS Code", kind: "editor" },
      { key: "terminal", name: "Terminal", kind: "terminal" },
    ]);
  });

  test("editors first, then terminals, Terminal last; other terminals are terminals too", () => {
    const all = listedOpenInApps(OPEN_IN_APPS.map((app) => app.bundleId).join("\n"));
    assert.equal(all.length, OPEN_IN_APPS.length);
    const firstTerminal = all.findIndex((app) => app.kind === "terminal");
    assert.ok(firstTerminal > 0);
    assert.ok(all.slice(0, firstTerminal).every((app) => app.kind === "editor"));
    assert.ok(all.slice(firstTerminal).every((app) => app.kind === "terminal"));
    assert.equal(all.at(-1)?.key, "terminal");
    assert.deepEqual(keys(listedOpenInApps("com.googlecode.iterm2\ncom.jetbrains.intellij\ncom.mitchellh.ghostty\n")), [
      "intellij-idea",
      "iterm2",
      "ghostty",
      "terminal",
    ]);
    assert.equal(openInAppBundleId("vscode-insiders"), "com.microsoft.VSCodeInsiders");
    assert.equal(openInAppBundleId("warp"), "dev.warp.Warp-Stable");
  });

  test("each key and each bundle identifier is listed once", () => {
    assert.equal(new Set(OPEN_IN_APPS.map((app) => app.key)).size, OPEN_IN_APPS.length);
    assert.equal(new Set(OPEN_IN_APPS.map((app) => app.bundleId)).size, OPEN_IN_APPS.length);
  });

  test("lookup and launch use the same identifiers, from one table", () => {
    const args = installedAppsArgs();
    assert.deepEqual(args.slice(0, 4), ["-l", "JavaScript", "-e", INSTALLED_APPS_SCRIPT]);
    assert.deepEqual(
      args.slice(4),
      OPEN_IN_APPS.filter((app) => !app.system).map((app) => app.bundleId),
    );
    for (const app of OPEN_IN_APPS) assert.equal(openInAppBundleId(app.key), app.bundleId);
    for (const key of ["finder", "toString", "__proto__", "", undefined, 1]) assert.equal(openInAppBundleId(key), undefined);
  });

  test("the script only asks Launch Services: it opens and activates nothing", () => {
    assert.match(INSTALLED_APPS_SCRIPT, /URLForApplicationWithBundleIdentifier/);
    assert.doesNotMatch(INSTALLED_APPS_SCRIPT, /Application\(|launch|activate|openApplication|mdfind/i);
  });
});

describe("the kept answer", () => {
  test("one lookup serves every ask within the time kept; a later ask looks again", async () => {
    let clock = 0;
    let runs = 0;
    let printed = "";
    const lookup = createOpenInAppsLookup({
      run: async () => {
        runs++;
        return printed;
      },
      now: () => clock,
      ttlMs: 1000,
    });
    assert.deepEqual(keys(await lookup()), ["terminal"]);
    printed = "dev.zed.Zed\n";
    clock = 999;
    assert.deepEqual(keys(await lookup()), ["terminal"]);
    assert.equal(runs, 1);
    clock = 2000;
    assert.deepEqual(keys(await lookup()), ["zed", "terminal"]);
    assert.equal(runs, 2);
  });

  test("asks while a lookup runs share it; a failing run lists Terminal", async () => {
    let runs = 0;
    const lookup = createOpenInAppsLookup({
      run: async () => {
        runs++;
        throw new Error("osascript failed");
      },
    });
    const [a, b] = await Promise.all([lookup(), lookup()]);
    assert.equal(runs, 1);
    assert.deepEqual(keys(a), ["terminal"]);
    assert.equal(a, b);
  });
});

describe("the menu's rows", () => {
  const cursor = { key: "cursor", name: "Cursor", kind: "editor" } as const;
  const terminal = { key: "terminal", name: "Terminal", kind: "terminal" } as const;

  test("on this Mac: the apps it has, then Reveal under a line, then the copies", () => {
    assert.deepEqual(openInRows({ isLocal: true, apps: [cursor, terminal], ssh: true, branch: true }), [
      { kind: "app", app: cursor },
      { kind: "app", app: terminal },
      { kind: "reveal", divider: true },
      { kind: "copyPath" },
      { kind: "copyBranch" },
    ]);
  });

  test("an editor this Mac lacks is not offered", () => {
    const rows = openInRows({ isLocal: true, apps: [terminal], ssh: false, branch: false });
    assert.deepEqual(
      rows.filter((row) => row.kind === "app").map((row) => row.kind === "app" && row.app.key),
      ["terminal"],
    );
  });

  test("with no app known yet, Reveal leads and has no line above it", () => {
    assert.deepEqual(openInRows({ isLocal: true, apps: [], ssh: false, branch: false }), [{ kind: "reveal", divider: false }, { kind: "copyPath" }]);
  });

  test("a server on another machine: no app and no Reveal, only the copies", () => {
    assert.deepEqual(openInRows({ isLocal: false, apps: [cursor, terminal], ssh: true, branch: true }), [
      { kind: "copySsh" },
      { kind: "copyPath" },
      { kind: "copyBranch" },
    ]);
    assert.deepEqual(openInRows({ isLocal: false, apps: [], ssh: false, branch: false }), [{ kind: "copyPath" }]);
  });

  test("the same apps in the same order are no news", () => {
    assert.equal(sameOpenInApps([cursor, terminal], [{ ...cursor }, { ...terminal }]), true);
    assert.equal(sameOpenInApps([cursor, terminal], [terminal]), false);
    assert.equal(sameOpenInApps([terminal, cursor], [cursor, terminal]), false);
  });
});
