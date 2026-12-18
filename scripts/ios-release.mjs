#!/usr/bin/env node
// Guarded one-command iOS TestFlight release via GitHub Actions (`release-ios.yml`):
//   1. Verifies apps/ios/ is clean and HEAD matches origin/main (never deploys stale or unpushed code).
//   2. Runs `pnpm verify:ios` (lint + guard + i18n + guard-tests + simulator unit tests).
//   3. Resolves bundle ID from Local.xcconfig/Config.xcconfig and auto-increments the latest TestFlight build number.
//   4. Dispatches `release-ios.yml` (`mode=upload-testflight`) and prints the workflow run URL.
//
// Usage:
//   pnpm ios:release
//   pnpm ios:release --dry-run
//   pnpm ios:release --build 84 --skip-verify
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    "skip-verify": { type: "boolean", default: false },
    watch: { type: "boolean", default: false },
    build: { type: "string" },
    bundle: { type: "string" },
  },
});

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", ...opts }).trim();
const fail = (msg) => {
  console.error(`✗ ios:release: ${msg}`);
  process.exit(1);
};

function readXcconfigVar(file, key) {
  if (!existsSync(file)) return "";
  let value = "";
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    if (line.slice(0, eq).trim() === key) value = line.slice(eq + 1).trim();
  }
  return value;
}

// 1. Ensure iOS sources and shared protocol inputs are clean and main matches origin/main.
const dirtyIos = run("git", ["status", "--porcelain", "--", "apps/ios", "src/protocol.ts"]);
if (dirtyIos) {
  fail(`iOS inputs have uncommitted changes; commit them first:\n${dirtyIos}`);
}
const branch = run("git", ["branch", "--show-current"]);
if (branch !== "main") {
  fail(`current branch is "${branch}"; switch to main before releasing`);
}
execFileSync("git", ["fetch", "origin", "main", "--quiet"]);
const headSha = run("git", ["rev-parse", "HEAD"]);
const originSha = run("git", ["rev-parse", "origin/main"]);
if (headSha !== originSha) {
  const counts = run("git", ["rev-list", "--left-right", "--count", "origin/main...HEAD"]).split(/\s+/);
  const behind = Number(counts[0] ?? 0);
  const ahead = Number(counts[1] ?? 0);
  if (behind > 0 && ahead > 0) fail(`main diverged from origin/main (behind ${behind}, ahead ${ahead}); rebase and push first`);
  if (behind > 0) fail(`main is behind origin/main by ${behind} commit(s); run \`git pull --rebase\``);
  fail(`main is ahead of origin/main by ${ahead} commit(s); run \`git push origin main\` first`);
}

// 2. Run the full iOS verification gate unless explicitly skipped.
if (!values["skip-verify"]) {
  console.log("==> Running pnpm verify:ios");
  const res = spawnSync("pnpm", ["verify:ios"], { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

// 3. Resolve bundle ID & next monotonic build number.
const bundleId =
  values.bundle?.trim() ||
  process.env.GOOKO_BUNDLE_ID?.trim() ||
  readXcconfigVar("apps/ios/Local.xcconfig", "GOOKO_BUNDLE_ID") ||
  readXcconfigVar("apps/ios/Config.xcconfig", "GOOKO_BUNDLE_ID");
if (!bundleId) {
  fail("could not determine GOOKO_BUNDLE_ID; pass --bundle or set it in apps/ios/Local.xcconfig");
}

let buildNumber = values.build?.trim() || "";
if (!buildNumber) {
  const yml = readFileSync("apps/ios/project.yml", "utf8");
  let highest = Number(yml.match(/^\s*CURRENT_PROJECT_VERSION:\s*"?(\d+)"?\s*$/m)?.[1] ?? "0");
  let runs = [];
  try {
    runs = JSON.parse(run("gh", ["run", "list", "--workflow=release-ios.yml", "--limit", "20", "--json", "databaseId,status,conclusion,displayTitle"]));
  } catch (err) {
    fail(`could not query release-ios.yml history via gh (pass --build explicitly to bypass): ${err instanceof Error ? err.message : String(err)}`);
  }
  const activeUpload = runs.find((item) => (item.status === "in_progress" || item.status === "queued") && !item.displayTitle?.includes("verify-secrets"));
  if (activeUpload && !values["dry-run"]) {
    fail(`release-ios.yml run ${activeUpload.databaseId} is already ${activeUpload.status}; wait for it or pass --build explicitly`);
  }
  for (const item of runs) {
    if (item.conclusion !== "success" || item.displayTitle?.includes("verify-secrets")) continue;
    const titleMatch = item.displayTitle?.match(/#(\d+)\b/);
    if (titleMatch) {
      highest = Math.max(highest, Number(titleMatch[1]));
      break;
    }
    try {
      const log = run("gh", ["run", "view", String(item.databaseId), "--log"], { maxBuffer: 32 << 20 });
      const match = log.match(/CURRENT_PROJECT_VERSION=(\d+)/);
      if (match) {
        highest = Math.max(highest, Number(match[1]));
        break;
      }
    } catch {
      // Skip unreadable run logs.
    }
  }
  buildNumber = String(highest + 1);
}
if (!/^[1-9]\d*$/.test(buildNumber)) {
  fail(`invalid build number "${buildNumber}"`);
}

const dispatchArgs = [
  "workflow",
  "run",
  "release-ios.yml",
  "--ref",
  "main",
  "-f",
  "mode=upload-testflight",
  "-f",
  `bundle_id=${bundleId}`,
  "-f",
  `build_number=${buildNumber}`,
];

console.log(`==> Target: commit ${headSha.slice(0, 8)}, bundle=${bundleId}, build=${buildNumber}`);
if (values["dry-run"]) {
  console.log(`Dry run: gh ${dispatchArgs.join(" ")}`);
  process.exit(0);
}

const out = run("gh", dispatchArgs);
if (out) console.log(out);
let runId = out.match(/actions\/runs\/(\d+)/)?.[1];
if (values.watch && !runId) {
  try {
    const latest = JSON.parse(run("gh", ["run", "list", "--workflow=release-ios.yml", "--limit", "1", "--json", "databaseId"]));
    runId = latest[0]?.databaseId ? String(latest[0].databaseId) : undefined;
  } catch {
    // Fall through if lookup fails.
  }
}
if (values.watch && runId) {
  const watchRes = spawnSync("gh", ["run", "watch", runId], { stdio: "inherit" });
  process.exit(watchRes.status ?? 0);
}
