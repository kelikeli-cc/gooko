// A long-term conversation keeps what it learned through compaction (docs/memory.md), with a real model in a throwaway
// Gooko home (Gooko's real Pi login): Gooko's own preamble, the one-hour prompt cache, `/gooko-tidy` compacting into
// Gooko's checkpoint, its `## To remember` lines saved to memory/, and recall_history finding words compacted out.
//   node spikes/memory.ts

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { PREAMBLES } = await import("../extensions/preamble.ts");
const { ConversationHost } = await import("../src/conversations.ts");
const { Gooko } = await import("../src/gooko.ts");
const { gookoHome } = await import("../src/home.ts");
const { mainOf, personGookoDir, personPiDir } = await import("../src/people.ts");
const { Store } = await import("../src/store.ts");
type ServerMessage = import("../src/protocol.ts").ServerMessage;
const { check, MODEL, summary } = await import("./lib.ts");

const real = gookoHome();
const root = mkdtempSync(join(tmpdir(), "gooko-memory-"));
const home = { ...real, root, sessionsDir: join(root, "sessions") };
mkdirSync(home.sessionsDir, { recursive: true });
const store = new Store(join(root, "app.sqlite"));
const owner = store.accounts.owner().id;
// A real context cannot be filled here: `/gooko-tidy` compacts any size (read by the bridge in the Pi children).
const host = new ConversationHost(home, store, { model: MODEL, env: { GOOKO_TIDY_MIN_TOKENS: "1" } });
const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
const main = mainOf(owner);
/** As the person's app sends it: what they type sets the language they are answered in. */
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
// A short conversation is all recent by Pi's default (20k tokens kept): keep less, so there is something to compact.
writeFileSync(join(personPiDir(home, owner), "settings.json"), JSON.stringify({ quietStartup: true, compaction: { keepRecentTokens: 500 } }));

type Entry = {
  type: string;
  summary?: string;
  fromHook?: boolean;
  details?: { remember?: unknown; size?: unknown; readFiles?: unknown };
  message?: { role: string; content: unknown; sections?: Record<string, string | null>; usage?: { cacheWrite?: number; cacheWrite1h?: number } };
};
const entries = () => store.entries(main, 400).map((row) => row.entry as Entry);
const until = async (test: () => boolean, timeoutMs: number) => {
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    if (test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return test();
};
const waiters: (() => void)[] = [];
const events: string[] = [];
host.subscribe(main, (message: ServerMessage) => {
  if (message.t !== "live") return;
  const event = message.event as { type: string; message?: string };
  if (!/update|delta/.test(event.type)) events.push(event.type + (event.message ? ` ${event.message}` : ""));
  if (event.type === "agent_settled") for (const resolve of waiters.splice(0)) resolve();
});
const settled = () => new Promise<void>((resolve) => waiters.push(resolve));
let n = 0;
const ask = async (message: string) => {
  const done = settled();
  await host.command(`mem-${n++}`, main, { type: "prompt", message }, client);
  await Promise.race([done, new Promise((resolve) => setTimeout(resolve, 300_000).unref())]);
  // The settled turn's entries are stored just after the event.
  await new Promise((resolve) => setTimeout(resolve, 1500));
};
const lastReply = () =>
  JSON.stringify(
    entries()
      .filter((e) => e.message?.role === "assistant")
      .at(-1)?.message?.content ?? "",
  );

try {
  await ask("记住三件事：我的测试账号是 qa12345；每周五下午提醒我发版；Bob 偏好深色主题。只回复“好”。");
  // The prompt the model has: every system message replayed in order.
  const first: Record<string, string> = {};
  for (const e of entries())
    if (e.message?.role === "system")
      for (const [k, v] of Object.entries(e.message.sections ?? {})) {
        if (v === null) delete first[k];
        else first[k] = v;
      }
  check("Gooko's preamble, not Pi's", first.preamble === PREAMBLES.main, String(first.preamble).slice(0, 80));
  check("Pi's tool list and rules kept, its docs pointers gone", Boolean(first.tools && first.rules) && !("docs" in first));
  const usage = entries().find((e) => e.message?.role === "assistant")?.message?.usage;
  check("a long-term conversation writes the one-hour cache", (usage?.cacheWrite1h ?? 0) > 0, JSON.stringify(usage));

  // Something older than the recent part, for the compaction to summarize.
  const filler = "旧日志要整理：先按服务分，再按日期排，出错的单独放一份，归档的记在清单上。".repeat(40);
  await ask(`背景资料，读完只回复“收到”：${filler}`);
  await ask(`再一段背景，读完只回复“收到”：${filler}`);
  events.length = 0;
  await host.internal(main, "/gooko-tidy");
  await new Promise((resolve) => setTimeout(resolve, 20_000));
  console.log("events after /gooko-tidy:", events.join(" | "));
  console.log(
    "after /gooko-tidy:",
    JSON.stringify(
      entries()
        .slice(-4)
        .map((e) => [e.type, e.message?.role, (e as { customType?: string }).customType]),
    ),
  );
  check("/gooko-tidy compacted it", await until(() => entries().some((e) => e.type === "compaction"), 300_000));
  const compaction = entries().find((e) => e.type === "compaction");
  // Gooko's checkpoint (extensions/long-term-summary.ts), not Pi's summary: asked for through Pi's model runtime.
  check("the summary is Gooko's checkpoint", compaction?.fromHook === true && /^## Open\n/.test(compaction.summary ?? ""), compaction?.summary?.slice(0, 300));
  check(
    "it carries no file lists and no lines to remember",
    !/<read-files>|<modified-files>|^##\s+To remember/m.test(compaction?.summary ?? "") && compaction?.details?.readFiles === undefined,
    compaction?.summary?.slice(-400),
  );
  check(
    "what to remember rides beside it",
    Array.isArray(compaction?.details?.remember) && compaction.details.remember.length > 0 && typeof compaction.details.size === "number",
    JSON.stringify(compaction?.details),
  );
  check("the summary points to recall_history", (compaction?.summary ?? "").includes("recall_history"));
  // Written in the person's language (headings kept), so it does not pull the next replies into English.
  const prose = (compaction?.summary ?? "").replace(/^#.*$/gm, "").replace(/`[^`]*`/g, "");
  const han = prose.match(/\p{Script=Han}/gu)?.length ?? 0;
  const latin = prose.match(/\p{Script=Latin}+/gu)?.length ?? 0;
  check("the summary is in the person's language", han > latin * 2, `${han} Han characters, ${latin} Latin words`);
  const notes = join(personGookoDir(home, owner), "memory", "conversation-notes.md");
  check(
    "what to remember went to memory/",
    existsSync(notes) && /qa12345|发版|深色/.test(readFileSync(notes, "utf8")),
    existsSync(notes) ? readFileSync(notes, "utf8") : "missing",
  );

  // A wake-up (a session's note) after the compaction: the person's language closes it like the turns they start.
  const wakeDone = settled();
  store.addNote(main, "Session「spike」(spike-session) 停下了。最后的回复：Build passed, PR #1 opened, not merged.", "spike-session", "action");
  await host.internal(main, "/gooko-wake");
  await Promise.race([wakeDone, new Promise((resolve) => setTimeout(resolve, 300_000).unref())]);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const all = entries();
  const wakeAt = all.findLastIndex((e) => (e as { customType?: string }).customType === "gooko-notes");
  const tail = all[wakeAt + 1] as { customType?: string; content?: unknown } | undefined;
  check(
    "the wake-up ends with the person's reply language",
    tail?.customType === "gooko-reply-language" && String(tail.content).includes("Simplified Chinese"),
    JSON.stringify(tail).slice(0, 300),
  );
  const userLines = all.filter((e) =>
    /Reply language \(what you write to your person\): Simplified Chinese/.test(String((e as { content?: unknown }).content ?? "")),
  );
  check("every turn the person started carries it too", userLines.length >= 4, `${userLines.length} lines`);
  check("the reply to the English note is in Chinese", /\p{Script=Han}{4}/u.test(lastReply()), lastReply().slice(0, 200));

  await ask("我的测试账号具体是多少？先用 recall_history 查我当时的原话，再回答。");
  const used = entries().some((e) => e.message?.role === "assistant" && JSON.stringify(e.message.content).includes('"recall_history"'));
  check("recall_history was used", used);
  check("the account came back word for word", lastReply().includes("qa12345"), lastReply().slice(0, 200));
} finally {
  for (const e of entries()) if ((e as { customType?: string }).customType?.includes("error")) console.log("extension error:", JSON.stringify(e).slice(0, 400));
  await host.drainAll(5_000);
  await gooko.stop();
  await gooko.dispose();
  store.close();
  if (process.env.SPIKE_KEEP) console.log("kept", root);
  else rmSync(root, { recursive: true, force: true });
}
summary();
