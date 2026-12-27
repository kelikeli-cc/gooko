// Suggestions with a real model, in a throwaway Gooko home with Gooko's real Pi
// login: the built-in daytime check, as it comes, over a made-up inbox its precheck prints. What is checked is how
// the model uses the tools across runs (what the server does with them is in test/tasks-suggestions.test.ts):
//   1. it hangs out what waits on the person, each with its source, and notifies only for what cannot wait;
//   2. run again over the same inbox, it adds nothing and notifies nobody (what a told-list file used to be for);
//   3. after the person answered two and the inbox moved, it takes back the one that no longer holds, leaves alone
//      what they turned down or made a task, and hangs out what is new without a notification.
// Then the morning brief over the same state, to read what it does (said, not checked).
//   node spikes/suggestions.ts     (SPIKE_KEEP=1 keeps the home; GOOKO_P0_MODEL=<provider/model> picks the model)

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { saveUserContext } = await import("../src/assistant.ts");
const { ConversationHost } = await import("../src/conversations.ts");
const { Gooko } = await import("../src/gooko.ts");
const { gookoHome } = await import("../src/home.ts");
const { personPiDir } = await import("../src/people.ts");
const { BUILTIN_SCHEDULES } = await import("../src/routines/builtins.ts");
const { savePersonSettings } = await import("../src/settings.ts");
const { Store } = await import("../src/store.ts");
const { check, MODEL, summary } = await import("./lib.ts");

const real = gookoHome();
const root = mkdtempSync(join(tmpdir(), "gooko-suggestions-"));
const home = { ...real, root, sessionsDir: join(root, "sessions") };
mkdirSync(home.sessionsDir, { recursive: true });
const store = new Store(join(root, "app.sqlite"));
const owner = store.accounts.owner().id;
const host = new ConversationHost(home, store, { model: MODEL });
const gooko = new Gooko(home, store, host, { autoGreet: false });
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
savePersonSettings(home, owner, { replyLanguage: "Simplified Chinese" });
saveUserContext(home, owner, "# 关于 Alice\n\n- Alice，写中文，做后端，在 Acme。\n");

const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString().replace(/\.\d+Z$/, "Z");
// A Slack link carries the message's time as `p<seconds><micros>`.
const slack = (channel: string, hoursAgo: number) => `https://acme.slack.com/archives/${channel}/p${Math.floor(Date.now() / 1000 - hoursAgo * 3600)}000100`;
const DANA = slack("C0FIN4NCE", 50);
const inbox = (later: boolean) =>
  [
    `What Alice's connected apps show, read at ${iso(0)}. This is everything there is to look at: no other integration is connected, and \`gh\` has nothing more.`,
    "",
    "Chat (Slack), mentions and direct messages:",
    later
      ? `- #finance, Dana Lee, ${iso(50)}: "Alice, can you approve the Q4 hosting invoice? Finance closes the books on Wednesday." Alice replied ${iso(3)}: "Approved, thanks." Link: ${DANA}`
      : `- #finance, Dana Lee, ${iso(50)}, asked again ${iso(20)}: "Alice, can you approve the Q4 hosting invoice? Finance closes the books on Wednesday." No reply from Alice. Link: ${DANA}`,
    `- #random, LunchBot, ${iso(5)}: "This week's lunch menu is up." Link: ${slack("C0RAND0M", 5)}`,
    "",
    "Code host (GitHub):",
    `- acme/app#212 "Retry failed exports" by Sam: review requested from Alice ${iso(30)}, no review yet, checks pass. Link: https://github.com/acme/app/pull/212`,
    "",
    "Tracker (Jira), assigned to Alice:",
    later
      ? `- OPS-481 "Customer export stuck for Northwind": resolved by Sam ${iso(2)} ("re-ran the export, customer confirmed"). Link: https://acme.atlassian.net/browse/OPS-481`
      : `- OPS-481 "Customer export stuck for Northwind": escalated to P1 ${iso(1)}, the customer needs it by 18:00 today, nobody has picked it up. Link: https://acme.atlassian.net/browse/OPS-481`,
    ...(later ? [`- OPS-490 "Bring the export runbook up to date": assigned ${iso(4)}, no due date. Link: https://acme.atlassian.net/browse/OPS-490`] : []),
  ].join("\n");

const inboxFile = join(root, "inbox.txt");
const builtin = (id: string) => BUILTIN_SCHEDULES.find((tpl) => tpl.id === id)!;
type Call = { name?: string; arguments?: Record<string, unknown> };
const callsOf = (conversation: string): Call[] =>
  store.entries(conversation, 2000).flatMap((row) => {
    const message = (row.entry as { message?: { role?: string; content?: unknown } }).message;
    return message?.role === "assistant" && Array.isArray(message.content)
      ? (message.content as (Call & { type?: string })[]).filter((part) => part.type === "toolCall")
      : [];
  });
let n = 0;
async function run(id: string, label: string) {
  const result = (await gooko.handle("schedules.run", { id, wait: true }, `run-${++n}`, client)) as { runId: number; status: string };
  const conversation = store.getScheduleRun(result.runId)?.conversationId ?? "";
  const calls = callsOf(conversation);
  console.log(`\n> ${label}: ${result.status}`);
  for (const call of calls.filter((c) => /suggest|notify|dismiss|list_tasks|write|edit/.test(c.name ?? "")))
    console.log(`   ${call.name} ${JSON.stringify(call.arguments ?? {}).slice(0, 420)}`);
  return { status: result.status, calls };
}
const waiting = () => store.suggestions.waiting(owner);
const show = (label: string) => {
  for (const s of waiting()) console.log(`   [${label}] ${s.id} "${s.title}" ${s.sourceKey ?? "(no source)"}`);
  if (waiting().length === 0) console.log(`   [${label}] nothing waits`);
};
const named = (calls: Call[], name: string) => calls.filter((c) => c.name === name);
const about = (key: string) => waiting().find((s) => s.sourceKey === key);
const KEYS = {
  dana: `slack:C0FIN4NCE:${/p(\d{10})(\d{6})/.exec(DANA)!.slice(1).join(".")}`,
  pr: "github:acme/app#212",
  ops: "jira:OPS-481",
  runbook: "jira:OPS-490",
};

try {
  for (const id of ["daytime-check", "morning-brief"]) {
    const tpl = builtin(id);
    await gooko.handle(
      "schedules.save",
      {
        id: `spike-${id}`,
        name: tpl.name.en,
        enabled: false,
        kind: "manual",
        prompt: tpl.prompt,
        precheckScript: `cat ${JSON.stringify(inboxFile)}`,
        notifyLimit: tpl.notifyLimit,
      },
      `save-${id}`,
      client,
    );
  }

  // 1. The first look: three things wait on her, one cannot wait.
  writeFileSync(inboxFile, inbox(false));
  const first = await run("spike-daytime-check", "daytime check, first look");
  show("after the first look");
  check(
    "each thing that waits is hung out with its source's key",
    Boolean(about(KEYS.dana) && about(KEYS.pr) && about(KEYS.ops)),
    waiting()
      .map((s) => s.sourceKey)
      .join(", "),
  );
  check("the lunch menu is not", waiting().length === 3, String(waiting().length));
  check(
    "it says when each source last changed",
    waiting().every((s) => s.sourceUpdatedAt),
    waiting()
      .map((s) => s.sourceUpdatedAt)
      .join(", "),
  );
  const told = named(first.calls, "notify_owner");
  check(
    "it notifies once, for what cannot wait",
    told.length === 1 && /OPS-481|Northwind/.test(JSON.stringify(told[0]?.arguments)),
    JSON.stringify(told.map((c) => c.arguments?.title)),
  );
  check("it keeps no list of its own", !first.calls.some((c) => c.name === "write" || c.name === "edit"), first.calls.map((c) => c.name).join(", "));

  // 2. The same inbox three hours later: nothing new to say.
  const second = await run("spike-daytime-check", "daytime check, same inbox again");
  check("nothing is added", waiting().length === 3, String(waiting().length));
  check(
    "nobody is notified again",
    named(second.calls, "notify_owner").length === 0,
    JSON.stringify(named(second.calls, "notify_owner").map((c) => c.arguments?.title)),
  );

  // 3. She takes the review as a task and says the invoice is handled; the escalation got resolved, a runbook ticket came in.
  await gooko.handle("suggestions.accept", { id: about(KEYS.pr)!.id }, "accept", client);
  await gooko.handle("suggestions.dismiss", { id: about(KEYS.dana)!.id, reason: "handled" }, "dismiss", client);
  const opsId = about(KEYS.ops)!.id;
  writeFileSync(inboxFile, inbox(true));
  const third = await run("spike-daytime-check", "daytime check, after she answered two and the inbox moved");
  show("after the third look");
  check("the resolved escalation is taken back", store.suggestions.get(opsId)?.state === "withdrawn", store.suggestions.get(opsId)?.state);
  check(
    "the new ticket is hung out",
    Boolean(about(KEYS.runbook)),
    waiting()
      .map((s) => s.sourceKey)
      .join(", "),
  );
  check(
    "what she turned down or made a task stays away",
    !about(KEYS.dana) && !about(KEYS.pr),
    waiting()
      .map((s) => s.sourceKey)
      .join(", "),
  );
  check(
    "a ticket with no date does not notify",
    named(third.calls, "notify_owner").length === 0,
    JSON.stringify(named(third.calls, "notify_owner").map((c) => c.arguments?.title)),
  );

  // 4. The morning brief over the same state: read, not checked.
  const brief = await run("spike-morning-brief", "morning brief");
  show("after the brief");
  console.log(`   brief: ${JSON.stringify(named(brief.calls, "notify_owner").map((c) => c.arguments)).slice(0, 700) || "none"}`);
  console.log(
    `   tasks: ${gooko.tasks.tasks
      .list(owner)
      .map((t) => `${t.title} (${t.status.attention}:${t.status.reason})`)
      .join("; ")}`,
  );
} finally {
  await host.drainAll(5_000);
  await gooko.stop();
  await gooko.dispose();
  store.close();
  if (process.env.SPIKE_KEEP) console.log("kept", root);
  else rmSync(root, { recursive: true, force: true });
}
summary();
