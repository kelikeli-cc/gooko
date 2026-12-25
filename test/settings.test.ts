import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  commitsSettled,
  ensureAssistantHome,
  MAX_USER_CONTEXT_CHARS,
  memoryIndex,
  ownerPromptBlock,
  readUserContext,
  saveUserContext,
  userContextSoftWarning,
} from "../src/assistant.ts";
import { envFileValue, gookoHome, piEnv, proxyFor } from "../src/home.ts";
import { personDir, personGookoDir } from "../src/people.ts";
import {
  assistantDefaults,
  expandPath,
  loadSettings,
  pinFolderDefaults,
  proxyUrl,
  savePersonSettings,
  saveSettings,
  supportedThinkingLevels,
} from "../src/settings.ts";
import { nearestThinkingLevel, THINKING_LEVELS } from "../src/shared/thinking.ts";
import { scratch, TEST_USER, zhError } from "./helpers.ts";

test("the project folders are chosen once from what the Mac has; set ones and an unreadable file are left alone", () => {
  const raw = (root: string) => JSON.parse(readFileSync(join(root, "settings.json"), "utf8"));
  const only = (...folders: string[]) => {
    const paths = new Set(folders.map(expandPath));
    return (path: string) => paths.has(path) || (path.endsWith("settings.json") && existsSync(path));
  };

  const fresh = gookoHome({ GOOKO_HOME: scratch("pin-fresh") });
  pinFolderDefaults(fresh, only("~/Developer", "~/GitHub"));
  assert.equal(raw(fresh.root).worktreeRoot, "~/Developer/gooko-worktrees");
  assert.deepEqual(raw(fresh.root).browseRoots, ["~/Developer", "~/GitHub"]);
  assert.equal(loadSettings(fresh).worktreeRoot, join(homedir(), "Developer", "gooko-worktrees"));
  // Pinned: a ~/Code made later moves nothing.
  pinFolderDefaults(fresh, only("~/Code", "~/Developer"));
  assert.equal(raw(fresh.root).worktreeRoot, "~/Developer/gooko-worktrees");

  const bare = gookoHome({ GOOKO_HOME: scratch("pin-bare") });
  pinFolderDefaults(bare, only());
  assert.deepEqual(raw(bare.root).browseRoots, ["~"]);
  assert.deepEqual(loadSettings(bare).browseRoots, [homedir()]);

  const set = gookoHome({ GOOKO_HOME: scratch("pin-set") });
  writeFileSync(join(set.root, "settings.json"), JSON.stringify({ worktreeRoot: "/tmp/wt", model: "x/y" }));
  pinFolderDefaults(set, only("~/Code"));
  assert.deepEqual(raw(set.root), { worktreeRoot: "/tmp/wt", model: "x/y", browseRoots: ["~/Code"] });

  const broken = gookoHome({ GOOKO_HOME: scratch("pin-broken") });
  writeFileSync(join(broken.root, "settings.json"), "{ not json");
  pinFolderDefaults(broken, only("~/Code"));
  assert.equal(readFileSync(join(broken.root, "settings.json"), "utf8"), "{ not json");
});

test("a change to settings that do not parse keeps what was written in them", () => {
  const home = gookoHome({ GOOKO_HOME: scratch("settings-broken") });
  const byHand = '{ "branchPrefix": "me/", "worktreeRoot": "/tmp/wt", }';
  for (const [dir, change] of [
    [home.root, () => saveSettings(home, { model: "x/y" })],
    [personDir(home, TEST_USER), () => savePersonSettings(home, TEST_USER, { autoFollowPrs: true })],
  ] as const) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "settings.json"), byHand);
    change();
    change();
    const kept = readdirSync(dir).filter((name) => name.startsWith("settings.json."));
    assert.deepEqual(
      kept.map((name) => readFileSync(join(dir, name), "utf8")),
      [byHand],
    );
    assert.equal(statSync(join(dir, kept[0]!)).mode & 0o777, 0o600, "it may hold a proxy password");
  }
  assert.equal(loadSettings(home).model, "x/y");
});

test("the levels a model takes, and the one a level it does not take becomes, are those of the pinned Pi", async () => {
  // pi-ai is Pi's dependency, not Gooko's (the app bundle leaves it out): found beside the pinned Pi.
  const piDir = dirname(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))));
  const piAi = join(dirname(realpathSync(piDir)), "pi-ai", "dist", "models.js");
  const { getSupportedThinkingLevels, clampThinkingLevel } = (await import(pathToFileURL(piAi).href)) as {
    getSupportedThinkingLevels: (model: Parameters<typeof supportedThinkingLevels>[0]) => string[];
    clampThinkingLevel: (model: Parameters<typeof supportedThinkingLevels>[0], level: string) => string;
  };
  const models: Parameters<typeof supportedThinkingLevels>[0][] = [
    { reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" } },
    { reasoning: true, thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: null, xhigh: "xhigh", max: null } },
    { reasoning: true, thinkingLevelMap: { minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" } },
    { reasoning: true, thinkingLevelMap: { off: null, xhigh: "xhigh", max: "max" } },
    { reasoning: true },
    { reasoning: false },
  ];
  for (const model of models) {
    const levels = supportedThinkingLevels(model);
    assert.deepEqual(levels, getSupportedThinkingLevels(model));
    for (const level of THINKING_LEVELS) assert.equal(nearestThinkingLevel(levels, level), clampThinkingLevel(model, level));
  }
});

test("saveSettings validates browseRoots and clears empty thinkingLevel", () => {
  const home = gookoHome({ GOOKO_HOME: scratch("settings") });
  const saved = saveSettings(home, {
    branchPrefix: "dev/",
    thinkingLevel: "high",
    browseRoots: ["~/Code", "/tmp"],
  });
  assert.equal(saved.branchPrefix, "dev/");
  assert.equal(saved.thinkingLevel, "high");
  assert.deepEqual(saved.browseRoots, [join(homedir(), "Code"), "/tmp"]);

  const withXhigh = saveSettings(home, { thinkingLevel: "xhigh" });
  assert.equal(withXhigh.thinkingLevel, "xhigh");
  const withMax = saveSettings(home, { thinkingLevel: "max" });
  assert.equal(withMax.thinkingLevel, "max");

  const cleared = saveSettings(home, { thinkingLevel: "" });
  assert.equal(cleared.thinkingLevel, undefined);
  assert.equal(loadSettings(home).thinkingLevel, undefined);

  const withMainModel = saveSettings(home, { mainModel: "openai/gpt-5" });
  assert.equal(withMainModel.mainModel, "openai/gpt-5");
  assert.equal(loadSettings(home).mainModel, "openai/gpt-5");
  const clearedMainModel = saveSettings(home, { mainModel: "" });
  assert.equal(clearedMainModel.mainModel, undefined);
  assert.equal(loadSettings(home).mainModel, undefined);

  assert.throws(() => saveSettings(home, { browseRoots: ["relative/path"] }), zhError(/完整路径/));

  const withUrls = saveSettings(home, { publicUrls: ["wss://100.64.0.3:4801", "wss://gooko.example.com:443/", "wss://100.64.0.3:4801"] });
  assert.deepEqual(withUrls.publicUrls, ["wss://100.64.0.3:4801", "wss://gooko.example.com"]);
  assert.throws(() => saveSettings(home, { publicUrls: ["http://100.64.0.3:4801"] }), zhError(/无效的远程地址/));
  assert.throws(() => saveSettings(home, { publicUrls: ["wss://100.64.0.3:4801/path"] }), zhError(/无效的远程地址/));
  assert.throws(() => saveSettings(home, { publicUrls: ["wss://u:p@100.64.0.3:4801"] }), zhError(/无效的远程地址/));
});

test("saveUserContext and ownerPromptBlock persist a person's USER.md and enforce the character limit", async () => {
  const home = gookoHome({ GOOKO_HOME: scratch("user-context") });
  assert.equal(readUserContext(home, TEST_USER), "");
  assert.equal(ownerPromptBlock(home, TEST_USER), undefined);

  saveUserContext(home, TEST_USER, "# Owner\n\nPrefers TypeScript.");
  await commitsSettled();
  assert.equal(readUserContext(home, TEST_USER), "# Owner\n\nPrefers TypeScript.");
  assert.equal(ownerPromptBlock(home, TEST_USER), "<person>\n# Owner\n\nPrefers TypeScript.\n</person>");

  saveUserContext(home, TEST_USER, "# Owner\n\nPrefers strict TypeScript.");
  await commitsSettled();
  saveUserContext(home, TEST_USER, "# Owner\n\nPrefers strict TypeScript & Biome.");
  await commitsSettled();

  saveUserContext(home, TEST_USER, "   \n");
  assert.equal(ownerPromptBlock(home, TEST_USER), undefined);

  assert.throws(() => saveUserContext(home, TEST_USER, "a".repeat(MAX_USER_CONTEXT_CHARS + 1)), /20000/);
});

test("a Gooko home starts from the templates; the curator skills are built in, not copied", async () => {
  const home = gookoHome({ GOOKO_HOME: scratch("assistant-skills") });
  const dir = ensureAssistantHome(home, personGookoDir(home, TEST_USER));
  await commitsSettled();
  assert.equal(existsSync(join(dir, "SOUL.md")), true);
  assert.equal(existsSync(join(dir, "skills", "profile-curator")), false);
  assert.ok(readFileSync(join(import.meta.dirname, "..", "skills", "profile-curator", "SKILL.md"), "utf8").includes("name: profile-curator"));

  // memoryIndex tolerates broken symlinks and symlink loops without throwing
  writeFileSync(join(dir, "memory", "real.md"), "# Real Memory\nBody\n");
  symlinkSync("/nonexistent/broken/target.md", join(dir, "memory", "broken.md"));
  symlinkSync(join(dir, "memory"), join(dir, "memory", "loop"));
  const index = memoryIndex(dir);
  assert.ok(index.includes("memory/real.md — Real Memory"));

  // Soft budget warning for USER.md
  assert.equal(userContextSoftWarning("# Owner\nShort."), undefined);
  assert.ok(userContextSoftWarning(Array.from({ length: 65 }, (_, i) => `- line ${i}`).join("\n"))?.includes("65 lines"));
});

test("assistants follow their own default, which falls back to the sessions' one", () => {
  const home = gookoHome({ GOOKO_HOME: scratch("settings-assistants") });
  const base = saveSettings(home, { model: "anthropic/claude-opus-5-5", thinkingLevel: "xhigh" });
  assert.deepEqual(assistantDefaults(base), { model: "anthropic/claude-opus-5-5", thinking: "xhigh" });
  const split = saveSettings(home, { assistantModel: "openai/gpt-6.2-sol", assistantThinkingLevel: "medium" });
  assert.deepEqual(assistantDefaults(split), { model: "openai/gpt-6.2-sol", thinking: "medium" });
  assert.equal(split.model, "anthropic/claude-opus-5-5");
  const cleared = saveSettings(home, { assistantModel: "", assistantThinkingLevel: "" });
  assert.equal(loadSettings(home).assistantModel, undefined);
  assert.deepEqual(assistantDefaults(cleared), { model: "anthropic/claude-opus-5-5", thinking: "xhigh" });
  // "default": the model's own thinking, not the sessions'.
  assert.deepEqual(assistantDefaults(saveSettings(home, { assistantThinkingLevel: "default" })), { model: "anthropic/claude-opus-5-5" });
});

test("the proxy: none unless asked, the owner's setting, GOOKO_HTTP_PROXY over both", () => {
  const root = scratch("proxy");
  const home = gookoHome({ GOOKO_HOME: root });
  assert.deepEqual(proxyFor(home), { source: "unset" });
  assert.equal(piEnv(home).HTTPS_PROXY, undefined);

  saveSettings(home, { httpProxy: "http://10.0.0.1:7890" });
  assert.deepEqual(proxyFor(home), { url: "http://10.0.0.1:7890", source: "settings" });
  assert.equal(piEnv(home).HTTPS_PROXY, "http://10.0.0.1:7890");
  assert.match(piEnv(home).NO_PROXY ?? "", /127\.0\.0\.1/);

  saveSettings(home, { httpProxy: null });
  assert.deepEqual(proxyFor(home), { source: "direct" });

  const fromEnv = gookoHome({ GOOKO_HOME: root, GOOKO_HTTP_PROXY: " http://10.0.0.2:1 " });
  assert.deepEqual(proxyFor(fromEnv), { url: "http://10.0.0.2:1", source: "env" });
  assert.equal(piEnv(fromEnv).http_proxy, "http://10.0.0.2:1");

  // A command typed in a terminal has no service environment: it reads server/gooko.env like launchd does.
  mkdirSync(join(root, "server"), { recursive: true });
  writeFileSync(join(root, "server", "gooko.env"), 'GOOKO_REQUIRE_MOUNT=/Volumes/x\nexport GOOKO_HTTP_PROXY="http://10.0.0.3:2"\n');
  assert.deepEqual(proxyFor(gookoHome({ GOOKO_HOME: root })), { url: "http://10.0.0.3:2", source: "env" });
  assert.equal(gookoHome({ GOOKO_HOME: root, GOOKO_HTTP_PROXY: "http://10.0.0.2:1" }).httpProxy, "http://10.0.0.2:1", "the environment wins");
  const envFile = join(root, "server", "gooko.env");
  writeFileSync(envFile, "GOOKO_HTTP_PROXY=http://10.0.0.4:3 # the router\n");
  assert.equal(envFileValue(envFile, "GOOKO_HTTP_PROXY"), "http://10.0.0.4:3", "a trailing comment is not part of it");
  writeFileSync(envFile, 'GOOKO_HTTP_PROXY="http://10.0.0.5:4" # the router\n');
  assert.equal(envFileValue(envFile, "GOOKO_HTTP_PROXY"), "http://10.0.0.5:4", "a comment after a quoted value is not part of it");
  writeFileSync(envFile, 'GOOKO_HTTP_PROXY="http://10.0.0.6:5\n');
  assert.equal(envFileValue(envFile, "GOOKO_HTTP_PROXY"), undefined, "an unclosed quote");
  writeFileSync(envFile, 'GOOKO_HTTP_PROXY="$PROXY"\n');
  assert.equal(envFileValue(envFile, "GOOKO_HTTP_PROXY"), undefined, "nothing the shell would expand");
});

test("proxyUrl keeps http(s)://host:port and refuses anything else", () => {
  assert.equal(proxyUrl(" http://10.0.0.1:7890/ "), "http://10.0.0.1:7890");
  assert.equal(proxyUrl("https://proxy.example.com"), "https://proxy.example.com");
  for (const bad of ["socks5://10.0.0.1:1080", "http://user:pass@10.0.0.1:1", "http://10.0.0.1:1/path", "10.0.0.1:7890", ""]) {
    assert.equal(proxyUrl(bad), undefined, bad);
  }
});
