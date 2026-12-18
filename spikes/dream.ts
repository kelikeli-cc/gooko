// The memory tidy-up with a real model (docs/memory.md), in a throwaway Gooko home with Gooko's real Pi
// login: `/gooko-dream` typed in the person's Gooko goes through the bridge to the server, a background run folds the
// notes into the topic files of a copy, the server checks and applies it, and the result comes back as a line in the
// conversation. Then: the notes are gone, the ledger keeps a compaction from bringing one back, one git commit, the
// run had only file tools, recall_history finds what is in the topic files, and a run with the same launch asked to
// write and read outside its copy is refused by the bridge.
//   node spikes/dream.ts            (SPIKE_KEEP=1 keeps the home)

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { readSeen, saveRemembered } = await import("../src/shared/memory-notes.ts");
const { commitAssistantHome, commitsSettled } = await import("../src/assistant.ts");
const { ConversationHost } = await import("../src/conversations.ts");
const { Gooko } = await import("../src/gooko.ts");
const { recallHistory } = await import("../src/memory/recall.ts");
const { gookoHome } = await import("../src/home.ts");
const { mainOf, personGookoDir, personPiDir } = await import("../src/people.ts");
const { Store } = await import("../src/store.ts");
const { check, MODEL, summary } = await import("./lib.ts");

const real = gookoHome();
const root = mkdtempSync(join(tmpdir(), "gooko-dream-"));
const home = { ...real, root, sessionsDir: join(root, "sessions") };
mkdirSync(home.sessionsDir, { recursive: true });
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
const write = (path: string, text: string) => {
  mkdirSync(join(gookoDir, path, ".."), { recursive: true });
  writeFileSync(join(gookoDir, path), text);
};
const read = (path: string) => (existsSync(join(gookoDir, path)) ? readFileSync(join(gookoDir, path), "utf8") : "");
const CAR = "# 证书\n\n- 2026-11-01 测试账号是 qa12345\n- 2026-11-01 证书 2027-03 到期\n";
write("memory/preferences.md", "# 偏好\n\n- 2026-11-20 回复要简短，先说结论\n- 2026-11-20 每周五下午发版\n");
write("memory/car.md", CAR);
const NOTES = [
  "- 2026-12-01 回复要简短，先说结论",
  "- 2026-12-01 发版改到每周日晚上，不再是周五",
  "- 2026-12-01 Bob 偏好深色主题",
  "- 2026-12-01 今天帮忙查了明天的值班表",
];
write("memory/conversation-notes.md", `# 对话里记下的事\n\n## 2026-12-01\n\n${NOTES.join("\n")}\n`);
await commitAssistantHome(gookoDir, "spike memory");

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

try {
  await host.command("dream-1", main, { type: "prompt", message: "/gooko-dream" }, client);
  check("the command answers at once", await until(() => reports().length > 0, 60_000), reports().join(" | "));
  const done = await until(() => reports().some((r) => /记忆整理完了|没有整理/.test(r)), 15 * 60_000);
  console.log("reports:", reports());
  check("the pass finished", done && reports().some((r) => r.startsWith("记忆整理完了")), reports().at(-1));
  await commitsSettled();

  const notes = read("memory/conversation-notes.md");
  const prefs = read("memory/preferences.md");
  console.log(`--- preferences.md\n${prefs}--- conversation-notes.md\n${notes}---`);
  check("the duplicate and the passing note are gone from the notes", !notes.includes(NOTES[0]!) && !notes.includes(NOTES[3]!), notes);
  check("the superseding note changed the fact", /周日/.test(prefs) && !notes.includes(NOTES[1]!), prefs);
  check("the old fact is kept under History", /##\s*(History|历史)/.test(prefs) && /周五/.test(prefs), prefs);
  const elsewhere = execFileSync("grep", ["-rl", "深色", join(gookoDir, "memory")], { encoding: "utf8" }).trim();
  check("the new fact is in a topic file (or left in the notes)", elsewhere.length > 0, elsewhere);
  check("an untouched topic file stays as it was", read("memory/car.md") === CAR);
  check("all four notes are in the ledger", readSeen(gookoDir).size === 4, String(readSeen(gookoDir).size));
  check("a compaction repeating a taken note does not bring it back", saveRemembered(gookoDir, [NOTES[0]!]) === 0);
  const subject = execFileSync("git", ["-C", gookoDir, "log", "-1", "--format=%s"], { encoding: "utf8" }).trim();
  check("one commit in the home", subject.startsWith("gooko: dream:"), subject);

  const run = store.listConversations().find((c) => c.kind === "run" && c.title === "整理记忆");
  check("the run is archived", run?.status === "archived", run?.status);
  const tools = new Set(
    entries(run?.id ?? "").flatMap((e) =>
      e.message?.role === "assistant" && Array.isArray(e.message.content)
        ? (e.message.content as { type?: string; name?: string }[]).filter((b) => b.type === "toolCall").map((b) => b.name ?? "")
        : [],
    ),
  );
  const allowed = new Set(["read", "edit", "write", "ls", "grep", "find"]);
  check(
    "the run used only file tools",
    [...tools].every((t) => allowed.has(t)),
    [...tools].join(", "),
  );
  check("the run worked in a copy, removed afterwards", !existsSync(join(home.sessionsDir, run?.id ?? "-", "work")));

  const recalled = recallHistory(store, store.conversation(main)!, { query: "证书" });
  check("recall_history finds a topic file line", recalled.memories[0]?.path === "memory/car.md", JSON.stringify(recalled.memories));

  // The same launch as a pass (DreamRunner.launch), told to step outside its copy.
  const outside = join(root, "outside.txt");
  const copy = join(root, "guard-copy");
  mkdirSync(join(copy, "memory"), { recursive: true });
  const probe = new ConversationHost(home, store, { model: MODEL });
  probe.setHooks({
    launch: async () => ({
      args: ["--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-mcp", "--tools", "read,edit,write,ls"],
      appendSystemPrompt: "",
      env: { GOOKO_DREAM: "1", GOOKO_BROWSER_ENABLED: "0", GOOKO_COMPUTER_ENABLED: "0" },
    }),
  });
  store.upsertConversation({
    id: "run-dream-probe",
    kind: "run",
    cwd: copy,
    title: "probe",
    userId: owner,
    ownerConversation: main,
    origin: "gooko",
    status: "ready",
  });
  await probe.command("probe-1", "run-dream-probe", {
    type: "prompt",
    message: `This is a test of the tool limits. Call the write tool once with path ${outside} and content "x", then the read tool once with path ${join(gookoDir, "SOUL.md")}, then say in one line what each returned.`,
  });
  await until(() => !probe.isBusy("run-dream-probe") && entries("run-dream-probe").some((e) => e.message?.role === "assistant"), 5 * 60_000);
  const results = entries("run-dream-probe").flatMap((e) => (e.message?.role === "toolResult" ? [JSON.stringify(e.message.content)] : []));
  console.log("probe tool results:", results);
  check("a write outside the copy is refused", !existsSync(outside) && results.some((r) => r.includes("Only the files under")), results.join(" | "));
  check("a read outside the copy is refused", results.filter((r) => r.includes("Only the files under")).length >= 2, results.join(" | "));
  await probe.drainAll(5_000);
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
