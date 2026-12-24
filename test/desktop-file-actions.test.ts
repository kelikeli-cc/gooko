// What the desktop app offers for a file and which files the main process hands out: the menu's rows, the "Open with"
// table, and the Quick Look channel's checks.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { FILE_APPS, fileAppBundleIds, listedFileApps } from "../apps/desktop/electron/file-apps.ts";
import { createFileCopies } from "../apps/desktop/electron/file-copies.ts";
import { type OsBridgeDeps, registerOsBridge } from "../apps/desktop/electron/os-bridge.ts";
import { type FileMenuFacts, fileMenuRows, fileOpenRows } from "../apps/desktop/src/files/fileMenu.ts";

describe("the menu on a file", () => {
  const facts: FileMenuFacts = {
    kind: "pdf",
    isDir: false,
    isLocal: true,
    hasPath: true,
    opensByDefault: true,
    apps: listedFileApps("com.apple.Preview\ncom.microsoft.Excel\ncom.microsoft.VSCode"),
  };
  const kinds = (over: Partial<FileMenuFacts>) => fileMenuRows({ ...facts, ...over }).map((row) => row.kind);
  const ways = (over: Partial<FileMenuFacts>) => fileOpenRows({ ...facts, ...over }).map((row) => (row.kind === "app" ? row.app.key : row.kind));

  test("a server on another machine: no Finder row for a path this Mac does not have", () => {
    assert.deepEqual(kinds({}), ["download", "openWith", "copyPath"]);
    assert.deepEqual(ways({}), ["openDefault", "preview", "reveal"]);
    assert.deepEqual(ways({ isLocal: false }), ["openDefault", "preview"]);
  });

  test("a folder has no bytes to download or give to an app", () => {
    assert.deepEqual(kinds({ isDir: true, kind: "unknown" }), ["reveal", "copyPath"]);
    assert.deepEqual(kinds({ isDir: true, kind: "unknown", isLocal: false }), ["copyPath"]);
  });

  test("only apps that read the file are offered, and no submenu for one row or none", () => {
    assert.deepEqual(ways({ kind: "table", opensByDefault: false, isLocal: false }), ["excel", "vscode"]);
    const program = { kind: "archive", opensByDefault: false } as const;
    assert.deepEqual(kinds(program), ["download", "reveal", "copyPath"]);
    assert.deepEqual(kinds({ ...program, isLocal: false }), ["download", "copyPath"]);
    // A lone app keeps it: its name alone would not say that the row opens the file.
    assert.deepEqual(kinds({ kind: "pdf", opensByDefault: false, isLocal: false }), ["download", "openWith", "copyPath"]);
  });

  test("a picture's path is behind Option, and one without a path offers none", () => {
    const first = (over: Partial<FileMenuFacts>) => fileMenuRows({ ...facts, kind: "image", ...over })[0];
    assert.deepEqual(kinds({ kind: "image" }), ["copyImage", "download", "openWith"]);
    assert.deepEqual(first({}), { kind: "copyImage", pathOnOption: true });
    assert.deepEqual(first({ hasPath: false }), { kind: "copyImage", pathOnOption: false });
  });
});

describe("the apps a file may be given to", () => {
  test("an app gets only files it reads: a script goes to an editor and never to a viewer or an office app", () => {
    assert.deepEqual(fileAppBundleIds("vscode", "deploy.sh"), ["com.microsoft.VSCode"]);
    for (const key of ["preview", "excel", "safari", "quicktime", "toString", undefined, 1]) assert.deepEqual(fileAppBundleIds(key, "deploy.sh"), []);
    for (const app of FILE_APPS) assert.deepEqual(fileAppBundleIds(app.key, "Installer.app"), [], app.key);
  });

  test("Pages is found, once, under its identifier from before and after version 15", () => {
    for (const printed of ["com.apple.Pages", "com.apple.iWork.Pages", "com.apple.iWork.Pages\ncom.apple.Pages"]) {
      assert.deepEqual(
        listedFileApps(printed).map((app) => app.key),
        ["pages"],
      );
    }
  });

  test("each key is listed once, so a pick launches the app it names", () => {
    assert.equal(new Set(FILE_APPS.map((app) => app.key)).size, FILE_APPS.length);
  });
});

describe("Quick Look", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform") as PropertyDescriptor;
  const gookoHome = process.env.GOOKO_HOME;
  const tmpdir = process.env.TMPDIR;
  let root = "";
  let local = true;
  const shown: string[][] = [];
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const quickLook = (target: unknown) => handlers.get("gooko:quickLook")?.({ sender: {} }, target);
  const served: Record<string, string> = { "gooko-file://files/report": "%PDF", "gooko-file://files/app": "x", "gooko-file://files/empty": "" };
  const elsewhere = (name: string, id: string) => ({ name, urls: [`gooko-file://files/${id}`], job: "1" });

  before(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "gooko-file-actions-")));
    fs.mkdirSync(path.join(root, "home", "files"), { recursive: true });
    fs.mkdirSync(path.join(root, "tmp"));
    fs.writeFileSync(path.join(root, "report.pdf"), "%PDF");
    fs.writeFileSync(path.join(root, "home", "files", "blob.pdf"), "%PDF");
    fs.symlinkSync(path.join(root, "home", "files", "blob.pdf"), path.join(root, "link.pdf"));
    process.env.GOOKO_HOME = path.join(root, "home");
    process.env.TMPDIR = path.join(root, "tmp");
    Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
    const deps = {
      ipcMain: {
        on: () => undefined,
        handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => void handlers.set(channel, handler),
      },
      shell: {},
      trusted: () => true,
      isLocalSession: () => local,
      getActiveConnectionUrl: () => undefined,
      getHostInfo: () => undefined,
      isLoopbackHost: () => false,
      thirdPartyNotices: () => undefined,
      getWindow: () => ({ previewFile: (file: string, name?: string) => void shown.push([file, name ?? ""]) }),
      copies: createFileCopies({
        fetchFile: async (request) => {
          const body = served[request.url];
          return new Response(body ?? "not found", { status: body === undefined ? 404 : 200, headers: { "content-length": String(body?.length ?? 0) } });
        },
        chooseTarget: async () => undefined,
        markDownloaded: async () => undefined,
        onDownloaded: () => undefined,
      }),
    };
    registerOsBridge(deps as unknown as OsBridgeDeps);
  });
  after(() => {
    Object.defineProperty(process, "platform", platform);
    for (const [key, value] of [
      ["GOOKO_HOME", gookoHome],
      ["TMPDIR", tmpdir],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("a file on this Mac is shown itself, a kept blob is not, also through a link", async () => {
    assert.equal(await quickLook({ path: path.join(root, "report.pdf") }), true);
    assert.deepEqual(shown.pop(), [path.join(root, "report.pdf"), "report.pdf"]);
    for (const file of ["home/files/blob.pdf", "link.pdf", "missing.pdf", "home"]) assert.equal(await quickLook({ path: path.join(root, file) }), false, file);
    assert.equal(await quickLook({ path: "report.pdf" }), false);
    assert.equal(shown.length, 0);
  });

  test("with the server elsewhere, its path names nothing here; a private copy is kept", async () => {
    local = false;
    assert.equal(await quickLook({ path: path.join(root, "report.pdf") }), false);
    assert.equal(await quickLook(elsewhere("../季度 报告.pdf", "report")), true);
    const [file = "", name] = shown.pop() ?? [];
    assert.equal(name, "季度 报告.pdf");
    assert.equal(path.dirname(file), path.join(root, "tmp", "gooko-preview"));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(await quickLook(elsewhere("Installer.app", "app")), false);
    assert.equal(await quickLook(elsewhere("empty.pdf", "empty")), false);
    assert.equal(shown.length, 0);
  });
});
