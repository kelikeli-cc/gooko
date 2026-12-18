// The memory tidy-up replayed on a copy of a real home's memory/ (docs/memory.md), to see what a change to its brief
// or its budget does before it runs on anyone's memory: a throwaway Gooko home with Gooko's real Pi login gets the
// copy, `/gooko-dream` runs one pass on it (the same run, checks and commit as the real one), and what the pass did
// is printed: its report, its last line, the files it changed, and the lines it took out of the topic files.
// Nothing is written to the home it copies from.
//   node spikes/dream-replay.ts <home> [passes]      (<home> holds memory/; SPIKE_KEEP=1 keeps the throwaway home)
//   GOOKO_P0_MODEL=<provider/model> picks the model, as for the other spikes; DREAM_THINKING=<level> the thinking
//   level (settings.json `memoryDream.thinking`), instead of the pass's own choice.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { commitAssistantHome, commitsSettled } = await import("../src/assistant.ts");
const { ConversationHost } = await import("../src/conversations.ts");
const { Gooko } = await import("../src/gooko.ts");
const { gookoHome } = await import("../src/home.ts");
const { pendingNotes, pruneFocus, snapshotMemory } = await import("../src/memory/dream.ts");
const { mainOf, personGookoDir, personPiDir } = await import("../src/people.ts");
const { Store } = await import("../src/store.ts");
const { check, MODEL, summary } = await import("./lib.ts");

const source = process.argv[2] ? resolve(process.argv[2]) : "";
const passes = Number(process.argv[3]) || 1;
if (!source || !existsSync(join(source, "memory"))) {
  console.error("usage: node spikes/dream-replay.ts <home with a memory/ folder> [passes]");
  process.exit(2);
}

const real = gookoHome();
const root = mkdtempSync(join(tmpdir(), "gooko-dream-replay-"));
const home = { ...real, root, sessionsDir: join(root, "sessions") };
mkdirSync(home.sessionsDir, { recursive: true });
if (process.env.DREAM_THINKING) writeFileSync(join(root, "settings.json"), JSON.stringify({ memoryDream: { thinking: process.env.DREAM_THINKING } }));
const store = new Store(join(root, "app.sqlite"));
const owner = store.accounts.owner().id;
const host = new ConversationHost(home, store, { model: MODEL });
const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
const main = mainOf(owner);
const client = {
  deviceId: "spike",
  userId: owner,
  role: "owner" as const,
  deviceName: "spike",
  isLocal: true,
  platform: "macos" as const,
  remoteAddress: "127.0.0.1",
  connectedAt: 0,
  lastActiveAt: 0,
};
writeFileSync(join(personPiDir(home, owner), "settings.json"), JSON.stringify({ quietStartup: true }));

const gookoDir = personGookoDir(home, owner);
cpSync(join(source, "memory"), join(gookoDir, "memory"), { recursive: true });
await commitAssistantHome(gookoDir, "replay: memory as it was");
const git = (...args: string[]) => execFileSync("git", ["-C", gookoDir, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const size = () => {
  const topics = [...snapshotMemory(gookoDir)].filter(([path]) => !path.endsWith("conversation-notes.md"));
  return { files: topics.length, chars: topics.reduce((sum, [, text]) => sum + text.length, 0) };
};

type Entry = { type: string; customType?: string; content?: unknown; message?: { role: string; content: unknown } };
const entries = (id: string) => store.entries(id, 400).map((row) => row.entry as Entry);
const until = async (test: () => boolean, timeoutMs: number) => {
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    if (test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return test();
};
const reports = () => entries(main).flatMap((e) => (e.customType === "gooko-dream" ? [String(e.content)] : []));
const finished = (text: string) => /^(Memory organized|Couldn’t organize|No new notes|记忆整理完成|本次未能整理|没有需要整理)/.test(text);

try {
  for (let pass = 1; pass <= passes; pass++) {
    const before = size();
    const notes = pendingNotes(gookoDir);
    const ledger = JSON.parse(store.kvGet(`dream:pruned:${main}`) ?? "{}");
    const focus = pruneFocus(snapshotMemory(gookoDir), ledger);
    console.log(`\n=== pass ${pass}: ${before.files} topic files, ${before.chars} chars; ${notes.fresh.length} new notes of ${notes.all.length}`);
    console.log(`file to prune: ${focus ? `${focus.path} (${focus.chars} chars)` : "none"}`);
    const seen = reports().filter(finished).length;
    const head = git("rev-parse", "HEAD").trim();
    await host.command(`dream-${pass}`, main, { type: "prompt", message: "/gooko-dream" }, client);
    const done = await until(() => reports().filter(finished).length > seen, 35 * 60_000);
    await commitsSettled();
    const report = reports().filter(finished).at(-1) ?? "";
    check(`pass ${pass} finished and was applied`, done && /^(Memory organized|记忆整理完成)/.test(report), report);
    const after = size();
    console.log(`topic files: ${before.chars} -> ${after.chars} chars`);
    if (git("rev-parse", "HEAD").trim() === head) continue;
    console.log(git("log", "-1", "--format=%s").trim());
    console.log(git("show", "--stat", "--format=", "HEAD").trimEnd());
    const diff = git("show", "--format=", "--unified=0", "HEAD", "--", "memory", ":!memory/conversation-notes.md", ":!memory/.notes-seen");
    const changed = diff.split("\n").filter((line) => /^[+-](?![+-]{2} )/.test(line));
    console.log(`--- lines taken out of or changed in the topic files (-), and written (+): ${changed.length}`);
    for (const line of changed) console.log(line.length > 240 ? `${line.slice(0, 240)}…` : line);
  }
} finally {
  for (const e of entries(main)) if (e.customType?.includes("error")) console.log("extension error:", JSON.stringify(e).slice(0, 400));
  await host.drainAll(5_000);
  await gooko.stop();
  await gooko.dispose();
  store.close();
  if (process.env.SPIKE_KEEP) console.log("kept", root);
  else rmSync(root, { recursive: true, force: true });
}
summary();
