#!/usr/bin/env node
// What a change has to pass, worked out from the paths it touches. The one table behind "Done means" in AGENTS.md,
// the path filter of CI's Mac jobs (.github/actions/mac-plan) and .agents/skills/gooko-verify.
//
//   pnpm verify:changed                  run what the changes since origin's default branch call for (commits, working tree, untracked)
//   pnpm verify:changed --list           only say what would run
//   pnpm verify:changed --base <ref>     compare with another base
//   node scripts/verify-changed.mjs --base <sha> --github-output    CI: write the path-filtered jobs to $GITHUB_OUTPUT
//                                       --pull-request              the fewer of them a pull request runs
//
// Every check that applies runs, also after one failed; the exit code is 1 when any did. A check this machine cannot
// run (the iOS tests off a Mac) is listed as not verified and does not fail the run: nobody here could fix that.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// A path ending in "/" matches everything under it, one ending in "*" every path it begins; any other that file only.

/** The protocol, push routing, the message queue, runs and attention: the modules test/e2e and test/models are written for. */
const STATEFUL = [
  "src/protocol.ts",
  "src/conversations.ts",
  "src/conversation-queue.ts",
  "src/conversation-runs.ts",
  "src/conversation-asks.ts",
  "src/push/",
  "src/attention/",
  "src/background/",
  "src/gooko/wake-gate.ts",
  "src/agent/",
  "apps/desktop/src/client.ts",
];

/** What a conversation's model is sent and how its agent is started: test/e2e/prompt-wire.test.ts reads both off the wire. */
const PROMPT = ["extensions/", "src/gooko/launch.ts", "src/project.ts", "src/prompt.ts", "src/scratch.ts", "src/mcp/", "src/memory/capture.ts"];

/** The iOS app, and what its tests read from the rest of the repository. */
const IOS = [
  "apps/ios/",
  "scripts/ios-format.sh",
  "scripts/ios-test.sh",
  "src/protocol.ts",
  "src/shared/file-icons.json",
  "src/shared/file-preview.json",
  "src/shared/link-icons.json",
  "test/fixtures/protocol-samples.json",
  "test/fixtures/protocol-samples-p*",
  "test/fixtures/turn-assembly.json",
  "test/fixtures/file-kinds.json",
  "test/fixtures/link-icons.json",
  "test/fixtures/gooko-uris.json",
  "test/fixtures/tool-steps.json",
  "test/fixtures/tool-words.json",
  "test/fixtures/step-words.json",
  "test/fixtures/trigger-words.json",
  "test/fixtures/markdown-streaming-tail.json",
  "test/fixtures/cpace.json",
  "scripts/i18n.mjs",
];

/** Stands among the changed paths for another version of Pi in package.json: what runs on it has every check it can have. */
const PI = "@earendil-works/";

/**
 * The behaviour scenarios (test/parity/<area>.test.ts) and what each is about. All of them take about ten minutes, so a
 * change to the engine runs the areas of the parts it touches, and always the everyday ones. A part no area names runs all.
 */
export const PARITY = {
  turns: ["cache-warmer", "channel", "compile-cache", "core", "read", "run", "session"].map((part) => `src/agent/${part}.ts`),
  queue: ["src/agent/message-queue.ts"],
  stop: ["src/agent/run.ts"],
  ask: ["src/agent/rests.ts"],
  background: ["src/agent/tool-calls.ts"],
  compaction: ["src/agent/compaction.ts", "src/agent/compactor.ts"],
  delegation: ["src/agent/announce.ts", "src/agent/notes.ts"],
  files: ["src/agent/images.ts"],
  isolation: ["src/agent/process.ts", "src/agent/start.ts"],
  mcp: ["src/agent/coming-tools.ts", "src/agent/durable-tools.ts", "src/agent/loadout.ts", "src/agent/output-schema.ts", "src/agent/toolbox.ts"],
  memory: ["src/agent/compaction.ts", "src/agent/notes.ts"],
  model: ["src/agent/model-choice.ts", "src/agent/start-model.ts"],
  "old-session": ["src/agent/import.ts", "src/agent/opened-store.ts", "src/agent/transcript.ts", "test/parity/old/"],
  prompt: ["src/agent/instructions.ts", "src/agent/prompt.ts", "src/agent/requests.ts"],
  proxy: ["src/agent/process.ts", "src/agent/start.ts"],
  recovery: ["cut-off", "lock", "process", "rests", "worker"].map((part) => `src/agent/${part}.ts`).concat("test/parity/again.ts"),
  retry: ["src/agent/answers.ts", "src/agent/retries.ts"],
  settle: ["src/agent/bind-extensions.ts", "src/agent/boundaries.ts", "src/agent/run.ts"],
  subagent: ["src/agent/nested-calls.ts"],
};
const PARITY_PATHS = ["src/agent/", "test/parity/", PI];
const EVERYDAY = ["turns", "queue", "stop"];

/** The areas of `PARITY` that `files` call for. */
export function parityAreas(files) {
  const every = Object.keys(PARITY);
  const wanted = new Set();
  for (const file of files.filter((path) => anyTouches([path], PARITY_PATHS))) {
    const own = every.filter((area) => anyTouches([file], [...PARITY[area], `test/parity/${area}.test.ts`, `test/parity/golden/${area}.*`]));
    if (own.length === 0) return every;
    for (const area of file.startsWith("src/agent/") ? [...EVERYDAY, ...own] : own) wanted.add(area);
  }
  return every.filter((area) => wanted.has(area));
}

/** `pnpm test:parity`, or its command for some of the areas. */
function parityCommand(files) {
  const areas = parityAreas(files);
  if (areas.length === Object.keys(PARITY).length) return "pnpm test:parity";
  const { scripts } = JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf8"));
  return scripts["test:parity"].replace("test/parity/*.test.ts", areas.map((area) => `test/parity/${area}.test.ts`).join(" "));
}

/** Dependencies and the toolchain: mise.toml pins the Node that runs everything and that the desktop app ships. */
const ROOT_MANIFESTS = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "mise.toml"];

/**
 * What builds the Mac app, starts it or replaces it. Only these run its job on a pull request, the macOS-only tests
 * included: most changes touch src/, and Macs are scarce (docs/testing.md, "CI layout"). The rest of its paths are checked on main.
 */
const MAC_NATIVE = [
  "apps/desktop/electron/",
  "apps/desktop/scripts/",
  "apps/desktop/build/",
  "apps/desktop/package.json",
  "src/update/",
  "scripts/launchd.sh",
  "pnpm-lock.yaml",
  "mise.toml",
];

/** Changing a Mac job's workflow, what it sets up through or this table runs that job. */
const MAC_PLAN = [".github/actions/mac-plan/", "scripts/verify-changed.mjs"];
const IOS_CI = [".github/workflows/ios.yml", ...MAC_PLAN];
const MAC_APP_CI = [".github/workflows/mac-app.yml", ".github/actions/setup/", ...MAC_PLAN];

/**
 * `paths`: what makes the check apply (none: always). `command`: what `pnpm verify:changed` runs for it (none: CI
 * only), given what `changesSince` answers. `needs`: what the machine must have. `within`: on a machine that has it,
 * another check already runs it. `ci`: the output of CI's Mac plan that turns its job on, with the paths that count
 * only there and, when a pull request runs it for fewer, `pullRequest`.
 */
export const CHECKS = [
  { id: "verify", command: () => ["pnpm verify"] },
  {
    id: "guard-tests",
    paths: ["test/", "apps/ios/GookoTests/"],
    // The working tree against HEAD, and the branch's own commits against where it left the base.
    command: ({ mergeBase, ahead }) => ["node scripts/guard-tests.mjs", ...(ahead ? [`node scripts/guard-tests.mjs --base ${mergeBase}`] : [])],
  },
  {
    id: "e2e",
    // evals/: the behaviour benchmark's runner, whose live path test/e2e/evals-session.test.ts runs on the scripted model.
    paths: [...STATEFUL, ...PROMPT, PI, "test/e2e/", "test/fixtures/mock-anthropic.ts", "test/fixtures/lab-mcp.mjs", "evals/"],
    command: () => ["pnpm test:e2e"],
  },
  // What a person and the model see, against what the engine before pi-durable did. Up to ten minutes, so CI leaves it to Nightly.
  { id: "parity", paths: PARITY_PATHS, command: ({ files }) => [parityCommand(files)] },
  { id: "tear", paths: [...STATEFUL, "test/models/"], command: () => ["pnpm test:tear"], needs: "bun" },
  {
    id: "scroll",
    paths: [
      "apps/desktop/src/views/Conversation.tsx",
      "apps/desktop/src/views/conversation/",
      "apps/desktop/src/scrollLab/",
      "apps/desktop/scripts/scroll-lab.mjs",
      "apps/desktop/scripts/scroll-lab-runner.cjs",
      "apps/desktop/scroll-lab.html",
    ],
    command: () => ["pnpm test:scroll"],
    needs: "display",
  },
  { id: "ios", paths: IOS, command: () => ["pnpm verify:ios"], needs: "xcode", ci: { output: "ios", paths: IOS_CI } },
  {
    id: "macos",
    paths: ["src/", "extensions/", "scripts/", "test/", "apps/desktop/scripts/", "apps/desktop/electron/", "apps/desktop/package.json", ...ROOT_MANIFESTS],
    command: () => ["pnpm test:macos"],
    needs: "macos",
    within: "verify",
    ci: { output: "macos_tests", paths: MAC_APP_CI, pullRequest: MAC_NATIVE },
  },
  {
    id: "app",
    paths: ["apps/desktop/", "src/", "extensions/", "skills/", "templates/", "LICENSE", "NOTICE", ...ROOT_MANIFESTS],
    ci: { output: "desktop_app", paths: MAC_APP_CI, pullRequest: MAC_NATIVE },
  },
];

/** A pattern ending in `/` is a folder, one ending in `*` a prefix, any other a file. */
const touches = (file, pattern) =>
  pattern.endsWith("/") ? file.startsWith(pattern) : pattern.endsWith("*") ? file.startsWith(pattern.slice(0, -1)) : file === pattern;
const anyTouches = (files, patterns) => files.some((file) => patterns.some((pattern) => touches(file, pattern)));

/**
 * The checks `files` call for: `local`, the ids `pnpm verify:changed` deals with; `ci`, the outputs of CI's Mac plan,
 * on a branch or (`pullRequest`) on a pull request.
 */
export function checksFor(files, { pullRequest = false } = {}) {
  const local = [];
  const ci = {};
  for (const check of CHECKS) {
    const applies = !check.paths || anyTouches(files, check.paths);
    if (check.command && applies) local.push(check.id);
    if (check.ci) {
      const wanted = pullRequest && check.ci.pullRequest ? anyTouches(files, check.ci.pullRequest) : applies;
      ci[check.ci.output] = wanted || anyTouches(files, check.ci.paths);
    }
  }
  return { local, ci };
}

function git(args) {
  return execFileSync("git", ["-C", REPO_ROOT, ...args], {
    encoding: "utf8",
    maxBuffer: 16 << 20,
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function tryGit(args) {
  try {
    return git(args);
  } catch {
    return undefined;
  }
}

/** What changed since the branch left `base`: its commits, the working tree and untracked files. */
function changesSince(base) {
  const ref = base ?? ["origin/HEAD", "origin/main", "main"].find((name) => tryGit(["rev-parse", "--verify", "--quiet", `${name}^{commit}`])) ?? "HEAD";
  const head = git(["rev-parse", "HEAD"]);
  // A base that was asked for has to resolve: falling back would say nothing changed (and turn CI's jobs off).
  const mergeBase = base ? git(["merge-base", ref, "HEAD"]) : (tryGit(["merge-base", ref, "HEAD"]) ?? head);
  // Without rename detection a moved file counts where it was and where it went. `-z`: paths as they are, one per
  // NUL, where git would otherwise quote one with a character outside ASCII, a quote or a backslash.
  const paths = (args) =>
    execFileSync("git", ["-C", REPO_ROOT, ...args], { encoding: "utf8", maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "ignore"] })
      .split("\0")
      .filter(Boolean);
  const files = new Set([...paths(["diff", "--name-only", "--no-renames", "-z", mergeBase]), ...paths(["ls-files", "--others", "--exclude-standard", "-z"])]);
  if (files.has("package.json") && git(["diff", "-U0", mergeBase, "--", "package.json"]).match(/^\+\s*"@earendil-works\//m)) files.add(PI);
  return { ref, mergeBase, ahead: mergeBase !== head, files: [...files].sort() };
}

const has = (bin, args) => spawnSync(bin, args, { stdio: "ignore" }).status === 0;

/** Why this machine cannot run a check that needs `need`; nothing when it can. */
function missing(need) {
  switch (need) {
    case "bun":
      // The models use node:sqlite, which a Bun before 1.4 does not have: that one cannot run them either.
      return has("bun", ["-e", "require('node:sqlite')"]) ? undefined : "needs Bun 1.4.5 or later on PATH";
    case "display":
      return process.platform === "darwin" || process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? undefined : "needs a display for its Electron window";
    case "macos":
      return process.platform === "darwin" ? undefined : "needs macOS";
    case "xcode":
      return process.platform === "darwin" && has("xcodebuild", ["-version"]) ? undefined : "needs macOS with Xcode";
    default:
      return undefined;
  }
}

/** The applying checks as what to run and what cannot be run here. */
function plan(changes) {
  const ids = new Set(checksFor(changes.files).local);
  const run = [];
  const notRun = [];
  for (const check of CHECKS) {
    if (!ids.has(check.id)) continue;
    const commands = check.command(changes);
    const why = missing(check.needs);
    if (why) notRun.push({ id: check.id, commands, why });
    else if (!check.within || !ids.has(check.within)) run.push({ id: check.id, commands });
  }
  return { run, notRun };
}

function main() {
  const { values } = parseArgs({
    options: {
      base: { type: "string" },
      list: { type: "boolean", default: false },
      "github-output": { type: "boolean", default: false },
      "pull-request": { type: "boolean", default: false },
    },
  });
  const base = values.base?.trim() || undefined;
  // CI names its base; an empty one must not fall back to "nothing changed".
  if (!base && (values.base !== undefined || values["github-output"])) {
    console.error("verify:changed: --base needs a commit or ref (and --github-output needs --base)");
    process.exit(2);
  }
  let changes;
  try {
    changes = changesSince(base);
  } catch {
    console.error(`verify:changed: cannot compare with ${base ?? "HEAD"}: not a commit of this repository, or not a git checkout`);
    process.exit(2);
  }

  if (values["github-output"]) {
    const lines = Object.entries(checksFor(changes.files, { pullRequest: values["pull-request"] }).ci).map(([name, on]) => `${name}=${on}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
    console.log(lines.join("\n"));
    return;
  }

  const { run, notRun } = plan(changes);
  console.log(`verify:changed: ${changes.files.length} changed file(s) since ${changes.ref} (${changes.mergeBase.slice(0, 8)})`);
  const notVerified = () => {
    if (notRun.length === 0) return;
    console.log("\nNot verified on this machine (say so when you report the work):");
    for (const item of notRun) console.log(`  - ${item.commands.join(" && ")}: ${item.why}`);
  };
  if (values.list) {
    for (const item of run) for (const command of item.commands) console.log(`  ${command}`);
    notVerified();
    return;
  }

  const results = [];
  for (const item of run) {
    for (const command of item.commands) {
      console.log(`\n==> ${command}`);
      const started = Date.now();
      const status = spawnSync(command, { cwd: REPO_ROOT, shell: true, stdio: "inherit" }).status ?? 1;
      results.push({ command, status, seconds: Math.round((Date.now() - started) / 1000) });
    }
  }
  console.log("\nverify:changed:");
  for (const result of results) {
    console.log(`  ${result.status === 0 ? "✓" : "✗"} ${result.command} (${result.status === 0 ? `${result.seconds}s` : `exit ${result.status}`})`);
  }
  notVerified();
  if (results.some((result) => result.status !== 0)) process.exit(1);
}

if (import.meta.main) main();
