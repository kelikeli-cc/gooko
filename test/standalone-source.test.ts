// The standalone server's releases (src/update/standalone-source.ts) and the feed a release publishes for them
// (scripts/server-feed.mjs): read by the one as the other writes it. Real archives; curl and the boot are faked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { LATEST_FEED, standaloneSource } from "../src/update/standalone-source.ts";
import { scratch } from "./helpers.ts";

interface Feed {
  version: string;
  build: number;
  files: Record<string, { url: string; size: number; sha256: string }>;
}
const {
  serverFeed,
  serverPackageName,
}: {
  serverFeed(options: { dir: string; version: string; build: number; asset(name: string): string }): { feed: Feed; publish: string[] };
  serverPackageName(platform: string): string;
} = await import(new URL("../scripts/server-feed.mjs", import.meta.url).href);

const RELEASES = "https://github.com/acme/app/releases/download/v0.4.0";

function serverCopy(path: string, build: number, version = "0.4.0") {
  mkdirSync(join(path, "server"), { recursive: true });
  writeFileSync(join(path, "server", "release.json"), JSON.stringify({ version, build, kind: "standalone" }));
  writeFileSync(join(path, "node"), "");
}
const buildAt = (path: string) => (JSON.parse(readFileSync(join(path, "server", "release.json"), "utf8")) as { build: number }).build;

/** The server's copy in `from` as a published package, with its SHA-256 file. */
function pack(archive: string, from: string) {
  execFileSync("tar", ["-C", from, "-czf", archive, "gooko-server"]);
  writeFileSync(`${archive}.sha256`, `${createHash("sha256").update(readFileSync(archive)).digest("hex")}  ${basename(archive)}\n`);
}

/** A published release 0.4.0+301 and a machine that runs 0.4.0+300. */
function setup(name: string, platform = "linux-x64") {
  const root = scratch(name);
  const published = join(root, "published");
  mkdirSync(published, { recursive: true });
  serverCopy(join(root, "build", "gooko-server"), 301);
  for (const target of ["linux-x64", "linux-arm64"]) {
    pack(join(published, serverPackageName(target)), join(root, "build"));
  }
  const release = () => serverFeed({ dir: published, version: "0.4.0", build: 301, asset: (file) => `${RELEASES}/${file}` });
  const { feed } = release();
  const installed = join(root, "release");
  serverCopy(installed, 300);
  const asked: string[] = [];
  const smoked: string[] = [];
  const source = standaloneSource({
    installed,
    platform,
    run: async (command, args) => {
      if (command !== "curl") return execFileSync(command, [...args], { encoding: "utf8" });
      const url = args.at(-1)!;
      asked.push(url);
      if (url.endsWith("server.json")) return JSON.stringify(feed);
      copyFileSync(join(published, basename(url)), args[args.indexOf("--output") + 1]!);
      return "";
    },
    smoke: async (_node, _dir, id) => void smoked.push(id),
  });
  return { root, published, release, feed, installed, source, asked, smoked };
}

test("a standalone server updates to what a release publishes for its machine, and can go back", async () => {
  const { source, installed, asked, smoked } = setup("standalone-update", "linux-arm64");
  const planned = await source.plan({}, "0.4.0+300");
  assert.ok(planned.ok);
  assert.deepEqual([planned.plan.from, planned.plan.to], ["0.4.0+300", "0.4.0+301"]);
  for (const step of source.prepare(planned.plan)) await step.run();
  assert.deepEqual(asked, [LATEST_FEED, `${RELEASES}/gooko-server-linux-arm64.tar.gz`]);
  assert.deepEqual(smoked, ["0.4.0+301"]);
  assert.equal(buildAt(installed), 300, "nothing of the running copy moves before the switch");
  await source.unchanged(planned.plan);
  await source.switchTo(planned.plan);
  assert.equal(buildAt(installed), 301);
  await source.switchBack(planned.plan);
  assert.equal(buildAt(installed), 300);
});

test("a package other than the one the feed names is never unpacked", async () => {
  const { source, installed, published } = setup("standalone-tampered");
  const planned = await source.plan({}, "0.4.0+300");
  assert.ok(planned.ok);
  const file = join(published, serverPackageName("linux-x64"));
  const bytes = readFileSync(file);
  bytes[bytes.length - 1]! ^= 1;
  writeFileSync(file, bytes);
  await assert.rejects(async () => {
    for (const step of source.prepare(planned.plan)) await step.run();
  }, /SHA-256/);
  assert.ok(!existsSync(`${installed}.next`));
  assert.equal(buildAt(installed), 300);
});

test("an update the owner confirmed is not swapped for a release published since, nor for one without this machine's package", async () => {
  const { source, feed } = setup("standalone-pinned");
  const moved = await source.plan({ ref: "0.4.0+299" }, "0.4.0+300");
  assert.match(moved.ok ? "" : moved.reason, /now 0\.4\.0\+301, not 0\.4\.0\+299/);
  delete feed.files["linux-x64"];
  const none = await source.plan({}, "0.4.0+300");
  assert.match(none.ok ? "" : none.reason, /no package for linux-x64/);
});

test("a feed that would download without https, or without a checksum to hold the package to, is refused", async () => {
  for (const [field, value] of [
    ["url", "http://example.com/gooko-server-linux-x64.tar.gz"],
    ["sha256", ""],
    ["size", undefined],
  ] as const) {
    const { source, feed } = setup(`standalone-feed-${field}`);
    Object.assign(feed.files["linux-x64"]!, { [field]: value });
    await assert.rejects(source.plan({}, "0.4.0+300"), /linux-x64 has no usable address, size and SHA-256/, field);
  }
});

test("a release is not published with a machine's package missing or swapped", () => {
  const { root, release, published } = setup("standalone-publish");
  const arm = join(published, serverPackageName("linux-arm64"));
  copyFileSync(join(published, serverPackageName("linux-x64")), arm);
  writeFileSync(`${arm}.sha256`, `${"0".repeat(64)}  ${basename(arm)}\n`);
  assert.throws(release, /linux-arm64\.tar\.gz is not the package/);
  // Left over from another build, and whole.
  serverCopy(join(root, "older", "gooko-server"), 300);
  pack(arm, join(root, "older"));
  assert.throws(release, /linux-arm64\.tar\.gz holds 0\.4\.0\+300, not 0\.4\.0\+301/);
  execFileSync("rm", [arm, `${arm}.sha256`]);
  assert.throws(release, /linux-arm64\.tar\.gz and its \.sha256 are missing/);
});
