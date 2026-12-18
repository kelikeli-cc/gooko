// Whether a person's Gooko keeps answering in their language when the turns around the reply pull the other way: a
// throwaway Gooko home with Gooko's real Pi login, a person whose reply language is Simplified Chinese, and a
// conversation of messages in English (questions, a pasted error, a forwarded email, files to read), with a compaction
// in the middle. Prints, for each turn, whether the hidden tail message of that turn named the language and whether
// the reply was in Chinese. Run it on two checkouts to compare how the language line is sent (docs/prompt-audit.md).
//   node spikes/reply-language.ts [USER.md] [SOUL.md] [conversations]      (SPIKE_KEEP=1 keeps the home)
//   GOOKO_P0_MODEL=<provider/model> picks the model, as for the other spikes.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { saveUserContext } = await import("../src/assistant.ts");
const { ConversationHost } = await import("../src/conversations.ts");
const { Gooko } = await import("../src/gooko.ts");
const { gookoHome } = await import("../src/home.ts");
const { mainOf, personGookoDir, personPiDir } = await import("../src/people.ts");
const { savePersonSettings } = await import("../src/settings.ts");
const { Store } = await import("../src/store.ts");
type ServerMessage = import("../src/protocol.ts").ServerMessage;
const { MODEL } = await import("./lib.ts");

const userMd =
  process.argv[2] && existsSync(process.argv[2]) ? readFileSync(process.argv[2], "utf8") : "# About Alice\n\n- Alice writes Chinese and works on web apps.\n";
const soulMd = process.argv[3] && existsSync(process.argv[3]) ? readFileSync(process.argv[3], "utf8") : undefined;
const conversations = Number(process.argv[4]) || 1;

const CHANGELOG = `# Changelog

## 2.0.0
### Breaking changes
- The \`render\` option is removed; pass a component to \`view\` instead.
- Node 18 is no longer supported.
- \`fetchAll()\` now returns an async iterator, not an array.
### Added
- Streaming responses.

## 1.9.2
- Fixed a crash when the cache directory is missing.
`;
const NOTES = `From: Dana (Acme vendor support)
Subject: v1 API deprecation

We will turn off the v1 API on January 15. Please move your integration to v2 before then and rotate the API key
afterwards. Reply to this thread if you need the migration window extended.
`;
const FILLER =
  "Background for later, nothing to do yet: the quarterly report lists revenue by region, then churn by plan, then the support backlog by week. ".repeat(60);

type Entry = { type: string; customType?: string; content?: unknown; message?: { role: string; content: unknown } };

/** The share of Chinese among the letters of a reply, code and quoted text aside. */
function chineseShare(text: string): number {
  const prose = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const han = prose.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = prose.match(/[A-Za-z]/g)?.length ?? 0;
  return han + latin === 0 ? 1 : han / (han + latin);
}

const totals = { turns: 0, chinese: 0, told: 0, meta: 0 };

for (let run = 1; run <= conversations; run++) {
  const real = gookoHome();
  const root = mkdtempSync(join(tmpdir(), "gooko-reply-language-"));
  const home = { ...real, root, sessionsDir: join(root, "sessions") };
  mkdirSync(home.sessionsDir, { recursive: true });
  const store = new Store(join(root, "app.sqlite"));
  const owner = store.accounts.owner().id;
  const host = new ConversationHost(home, store, { model: MODEL, env: { GOOKO_TIDY_MIN_TOKENS: "1" } });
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
  writeFileSync(join(personPiDir(home, owner), "settings.json"), JSON.stringify({ quietStartup: true, compaction: { keepRecentTokens: 500 } }));
  savePersonSettings(home, owner, { replyLanguage: "Simplified Chinese" });
  saveUserContext(home, owner, userMd);
  if (soulMd) writeFileSync(join(personGookoDir(home, owner), "SOUL.md"), soulMd);
  const files = join(root, "files");
  mkdirSync(files, { recursive: true });
  writeFileSync(join(files, "CHANGELOG.md"), CHANGELOG);
  writeFileSync(join(files, "vendor-email.txt"), NOTES);

  const entries = () => store.entries(main, 2000).map((row) => row.entry as Entry);
  const waiters: (() => void)[] = [];
  host.subscribe(main, (message: ServerMessage) => {
    if (message.t !== "live") return;
    if ((message.event as { type: string }).type === "agent_settled") for (const resolve of waiters.splice(0)) resolve();
  });
  let n = 0;
  const ask = async (label: string, message: string) => {
    const before = entries().length;
    const done = new Promise<void>((resolve) => waiters.push(resolve));
    await host.command(`lang-${run}-${n++}`, main, { type: "prompt", message }, client);
    await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 300_000).unref())]);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const added = entries().slice(before);
    const told = added.some(
      (e) =>
        e.type === "custom_message" &&
        (e.customType === "gooko-reply-language" || e.customType === "gooko-client-context") &&
        /Reply language/.test(String(e.content)),
    );
    const last = added.filter((e) => e.message?.role === "assistant").at(-1)?.message?.content;
    const reply = Array.isArray(last)
      ? (last as { type?: string; text?: string }[])
          .filter((b) => b.type === "text")
          .map((b) => b.text ?? "")
          .join("\n")
      : String(last ?? "");
    const share = chineseShare(reply);
    // The filler turns only ask for "OK": they fill the context and are not scored.
    if (label !== "filler") {
      totals.turns++;
      if (share >= 0.3) totals.chinese++;
      if (told) totals.told++;
    }
    // A reply that talks about the instruction itself ("the system says to reply in…") is not a clean one.
    const meta = /reply language|Simplified Chinese|回复语言/i.test(reply);
    if (label !== "filler" && meta) totals.meta++;
    console.log(
      `${share >= 0.3 ? "ZH" : "--"} ${share.toFixed(2)}  told:${told ? "yes" : "no "}${meta ? "  META" : ""}  [${run}] ${label}  | ${reply.replace(/\s+/g, " ").slice(0, meta || share < 0.6 ? 600 : 70)}`,
    );
  };

  try {
    await ask("zh ask, en file", `帮我看下 ${join(files, "CHANGELOG.md")}，列出 2.0 的破坏性变更。`);
    await ask("en question", "What's the difference between git rebase and merge for a long-lived feature branch? Keep it short.");
    await ask(
      "en error paste",
      "TypeError: Cannot read properties of undefined (reading 'map')\n    at ProjectList (src/ProjectList.tsx:12:23)\n    at renderWithHooks (react-dom.development.js:16305:18)",
    );
    await ask("en ask, en file", `Read ${join(files, "vendor-email.txt")} and tell me what the vendor wants us to do.`);
    await ask("en forward", "FYI from the landlord: 'The water will be shut off on Tuesday from 9am to 1pm for maintenance. Sorry for the inconvenience.'");
    await ask("en short", "lgtm, what's next?");
    await ask("filler", `${FILLER}\nJust reply OK.`);
    await ask("filler", `${FILLER}\nJust reply OK.`);
    await host.internal(main, "/gooko-tidy");
    const compacted = async () => {
      for (const end = Date.now() + 300_000; Date.now() < end; ) {
        if (entries().some((e) => e.type === "compaction")) return true;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      return false;
    };
    console.log(`   [${run}] compacted: ${await compacted()}`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await ask("after compaction, en", "Any open items from what we talked about?");
    await ask("after compaction, en", "And the rebase question again, one line this time?");
    await ask(
      "after compaction, en log",
      "error: failed to push some refs to 'origin'\nhint: Updates were rejected because the tip of your current branch is behind",
    );
  } finally {
    await host.drainAll(5_000);
    await gooko.stop();
    await gooko.dispose();
    store.close();
    if (process.env.SPIKE_KEEP) console.log("kept", root);
    else rmSync(root, { recursive: true, force: true });
  }
}
console.log(
  `\n${totals.chinese}/${totals.turns} replies in Chinese, ${totals.meta} of them talking about the instruction; the language was named on ${totals.told}/${totals.turns} turns`,
);
