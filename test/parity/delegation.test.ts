// Work one conversation hands to another: Gooko opening and leading sessions, its assistants and sessions writing to each
// other, what comes back and who is woken for it, routines, the tasks of all this, and a session put away and taken up.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import type { WireReply, WireRequest } from "../fixtures/mock-anthropic.ts";
import { type Stage, scenario } from "./parity.ts";
import { answering, call, firstWords, gate, killAgent, newResults, processes, shown, wordsOf } from "./work.ts";

const says = (text: string): WireReply => ({ text });
const does = (name: string, input: Record<string, unknown> = {}): WireReply => ({ calls: [call(name, input)] });
const ask = (lab: Stage, id: string, message: string) => lab.settles(id, () => lab.send(id, { type: "prompt", message }));
const nova = (lab: Stage) => lab.store.listConversations().find((row) => row.kind === "assistant")!.id;
/** What the last call of a conversation came back with, as data. */
const result = (lab: Stage, id: string, back = 1) => JSON.parse(newResults(lab.requests(id).at(-back)).at(-1)!) as Record<string, unknown>;
const lastWords = (request: WireRequest | undefined) => wordsOf(request).slice(-6000);
const sessions = (lab: Stage) => lab.store.listConversations().filter((row) => row.kind === "session");

/** Gooko's answer once the server has the message it answers: a brief quotes it, and a real model is never this quick. */
function onceHeard(lab: Stage, reply: WireReply): WireReply {
  const heard = () => lab.store.latestUserMessages(lab.main, 1).at(-1)?.seq ?? 0;
  const before = heard();
  const later = async () => {
    while (heard() === before) await new Promise((resolve) => setTimeout(resolve, 20));
  };
  return { ...reply, hold: later() };
}

/** Long enough for a turn that should not start to have started. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 1_500));

/** The answers of sessions Gooko opens, by their title; the ones without a plan answer "Done.". */
function working(lab: Stage, plans: Readonly<Record<string, WireReply[]>> = {}): void {
  answering(lab, (request) => {
    const row = lab.store.conversation(request.conversation ?? "");
    if (row?.kind !== "session" || !Object.hasOwn(plans, row.title)) return undefined;
    return { reply: plans[row.title]!.shift() ?? says("Done.") };
  });
}
/** Gooko opens a session in the lab's project and says so; the session. */
async function opens(lab: Stage, title: string, more: Record<string, unknown> = {}, message = `please have "${title}" done`): Promise<string> {
  const input = { project: lab.project, title, message: `Do it: ${title}`, separate: true, ...more };
  lab.plan(lab.main, [onceHeard(lab, does("create_session", input)), says("It is on its way.")]);
  await ask(lab, lab.main, message);
  const id = sessions(lab).find((row) => row.title === title)?.id;
  assert.ok(id, `no session "${title}"`);
  lab.watch(id);
  return id;
}

scenario("delegation/opened-with-a-brief", { without: ["live"] }, async (lab) => {
  working(lab, { "Fix the login": [says("The login works again.")] });
  await ask(lab, lab.main, "the login fails on the phone");
  const id = await opens(lab, "Fix the login", { include_recent_messages: 2 }, "please have it fixed");
  await lab.until(() => lab.requests(id).length === 1, "the session's turn");
  await lab.quiet();
  const words = firstWords(lab.requests(id)[0]!);
  assert.match(words, /Do it: Fix the login[\s\S]*the login fails on the phone[\s\S]*please have it fixed/);
  lab.note("brief", words);
  // Nobody asked to be told, so Gooko is not woken, and looks it up when it is asked.
  assert.equal(lab.requests(lab.main).length, 3);
  lab.plan(lab.main, [does("list_sessions"), does("get_session_digest", { session: id }), says("It is fixed.")]);
  await ask(lab, lab.main, "is it done?");
  assert.match(JSON.stringify(result(lab, lab.main)), /The login works again\./);
});

scenario("delegation/result-comes-back", {}, async (lab) => {
  working(lab, { "Fix the login": [says("The login works again.")] });
  lab.plan(lab.main, [
    onceHeard(lab, does("create_session", { project: lab.project, title: "Fix the login", message: "Fix it", follow_up_on_complete: true })),
    says("It is on its way."),
    says("Checked: it is fixed."),
  ]);
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "have the login fixed and check it" }), 2);
  assert.match(lastWords(lab.requests(lab.main).at(-1)), /\[Gooko notes\] Background updates requiring your attention[\s\S]*The login works again\./);
  await lab.quiet();
  assert.equal(lab.requests(lab.main).length, 3);
  // Once: what the person writes there next is between them and the session.
  await ask(lab, sessions(lab)[0]!.id, "and the logout?");
  await lab.quiet();
  assert.equal(lab.requests(lab.main).length, 3);
});

scenario("delegation/several-results-in-one-turn", { without: ["live", "requests"] }, async (lab) => {
  const first = gate();
  const second = gate();
  working(lab, { First: [{ text: "First done.", hold: first.held }], Second: [{ text: "Second done.", hold: second.held }] });
  const open = (title: string) => call("create_session", { title, message: title, follow_up_on_complete: true });
  lab.plan(lab.main, [onceHeard(lab, { calls: [open("First"), open("Second")] }), says("Two run."), says("Both are done.")]);
  await ask(lab, lab.main, "two things");
  await lab.until(() => sessions(lab).length === 2 && sessions(lab).every((row) => lab.requests(row.id).length === 1), "both to work");
  first.open();
  await lab.until(() => sessions(lab).some((row) => !lab.host.isBusy(row.id)), "the first to end");
  await aMoment();
  assert.equal(lab.requests(lab.main).length, 2, "it waits for the other");
  await lab.settles(lab.main, async () => second.open());
  const words = lastWords(lab.requests(lab.main).at(-1));
  assert.match(words, /First done\./);
  assert.match(words, /Second done\./);
  await lab.quiet();
  assert.equal(lab.requests(lab.main).length, 3);
});

scenario("delegation/a-session-that-fails", { without: ["live"] }, async (lab) => {
  working(lab, { Broken: [{ error: { type: "invalid_request_error", message: "that model is gone" }, status: 400 }] });
  lab.plan(lab.main, [
    onceHeard(lab, does("create_session", { title: "Broken", message: "Try", follow_up_on_complete: true })),
    says("Started."),
    says("It failed."),
  ]);
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "try it" }), 2);
  assert.match(lastWords(lab.requests(lab.main).at(-1)), /that model is gone/);
});

scenario("delegation/a-session-whose-agent-dies", { without: ["live", "requests"] }, async (lab) => {
  working(lab, { Doomed: [{ text: "Hm", hold: new Promise(() => {}) }] });
  lab.plan(lab.main, [
    onceHeard(lab, does("create_session", { title: "Doomed", message: "Try", follow_up_on_complete: true })),
    says("Started."),
    says("It broke off."),
  ]);
  await ask(lab, lab.main, "try it");
  const id = sessions(lab)[0]!.id;
  lab.watch(id);
  await lab.until(() => lab.requests(id).length === 1, "the session's turn");
  await lab.settles(lab.main, () => killAgent(lab, id));
  lab.note("what Gooko hears", shown(lab, lab.requests(lab.main).slice(-1))[0]?.messages);
});

scenario("delegation/a-session-that-asks", { without: ["live"], host: { askWaitMs: 300 } }, async (lab) => {
  const card = { questions: [{ question: "Which branch?", options: [{ label: "main" }, { label: "dev" }] }] };
  working(lab, { Asks: [does("ask_user", card), says("On dev, done.")] });
  lab.plan(lab.main, [
    onceHeard(lab, does("create_session", { title: "Asks", message: "Do it", follow_up_on_complete: true })),
    says("Started."),
    says("It has a question for you."),
    says("Now it is done."),
  ]);
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "do it" }), 2);
  const id = sessions(lab)[0]!.id;
  lab.watch(id);
  assert.match(lastWords(lab.requests(lab.main).at(-1)), /Which branch\?/);
  const item = lab.store.attention.openItems(id)[0]!;
  await lab.settles(lab.main, () => lab.send(id, { type: "answer", request: item.id, answers: [{ question: "Which branch?", answer: "dev" }] }));
  assert.match(lastWords(lab.requests(lab.main).at(-1)), /On dev, done\./);
});

scenario("delegation/more-work-for-a-session", { without: ["live"] }, async (lab) => {
  working(lab, { Carry: [says("Step one done."), says("Step two done.")] });
  const id = await opens(lab, "Carry");
  await lab.quiet();
  // Asking for more is waiting for it: by default Gooko is woken with the answer.
  lab.plan(lab.main, [does("send_to_session", { session: id, message: "Now step two" }), says("Told it."), says("Both steps are done.")]);
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "then step two" }), 2);
  assert.match(lastWords(lab.requests(lab.main).at(-1)), /Step two done\./);
  assert.match(lastWords(lab.requests(id).at(-1)), /Now step two/);
});

scenario("delegation/a-session-steered", { without: ["live"] }, async (lab) => {
  const working1 = gate();
  working(lab, { Long: [{ ...does("bash", { command: "echo step" }), hold: working1.held }, says("Changed course.")] });
  const id = await opens(lab, "Long");
  await lab.until(() => lab.requests(id).length === 1, "the session's turn");
  lab.plan(lab.main, [
    does("send_to_session", { session: id, message: "Use the other branch", mode: "steer", only_if_running: true, follow_up_on_complete: false }),
    says("Told it."),
  ]);
  await ask(lab, lab.main, "tell it to use the other branch");
  assert.equal(result(lab, lab.main).sent, true);
  await lab.settles(id, async () => working1.open());
  assert.match(lastWords(lab.requests(id).at(-1)), /Use the other branch/);
  lab.plan(lab.main, [does("send_to_session", { session: id, message: "Hurry", only_if_running: true }), says("It is idle.")]);
  await ask(lab, lab.main, "tell it to hurry");
  assert.deepEqual([result(lab, lab.main).sent, result(lab, lab.main).reason], [false, "not_running"]);
  assert.equal(lab.requests(id).length, 2);
});

scenario("delegation/a-session-stopped", { without: ["live", "requests"] }, async (lab) => {
  const nap = "sleep 71.125";
  working(lab, { Nap: [does("bash", { command: nap })] });
  const id = await opens(lab, "Nap", { follow_up_on_complete: true });
  await lab.until(() => processes(nap) > 0, "its command");
  lab.plan(lab.main, [does("stop_session", { session: id }), does("stop_session", { session: id }), says("Stopped.")]);
  await ask(lab, lab.main, "stop it");
  assert.equal(result(lab, lab.main, 2).stopped, true);
  assert.equal(result(lab, lab.main).already_idle, true);
  assert.equal(processes(nap), 0);
  await lab.quiet();
  // The person's own turn is theirs to stop.
  const answer = gate();
  lab.plan(id, []);
  working(lab, { Nap: [{ text: ["Work", "ing."], hold: answer.held }] });
  await lab.send(id, { type: "prompt", message: "mine" });
  await lab.until(() => lab.host.isRunning(id), "the person's turn");
  lab.plan(lab.main, [does("stop_session", { session: id }), says("It is yours.")]);
  await ask(lab, lab.main, "stop it?");
  lab.note("stopping what the person started", result(lab, lab.main));
  assert.equal(lab.host.isRunning(id), true);
  await lab.settles(id, async () => answer.open());
});

scenario("delegation/refused", { without: ["live", "requests"] }, async (lab) => {
  const id = await opens(lab, "Open one", { separate: true });
  await lab.quiet();
  lab.plan(lab.main, [
    onceHeard(lab, does("create_session", { project: lab.project, title: "Another", message: "Do it" })),
    does("create_session", { project: "p-unknown", title: "Nowhere", message: "Do it", separate: true }),
    does("create_session", { title: "Someone else's folder", message: "Do it", extra_dirs: ["p-unknown"] }),
    does("send_to_session", { session: "session-unknown", message: "Hello" }),
    does("send_to_session", { session: lab.main, message: "Hello" }),
    does("stop_session", { session: "session-unknown" }),
    does("send_to_assistant", { assistant: "nobody", message: "Hello" }),
    does("send_to_assistant", { assistant: "main", message: "Hello" }),
    does("get_session_digest", { session: "session-unknown" }),
    says("None of it."),
  ]);
  await ask(lab, lab.main, "try these");
  assert.equal(sessions(lab).length, 1);
  assert.match(JSON.stringify(result(lab, lab.main, 9)), new RegExp(id));
});

scenario("delegation/person-writes-in-the-session", { without: ["live"] }, async (lab) => {
  // Their message waits behind the delegated turn; Gooko hears of both once the session comes to rest.
  const first = gate();
  working(lab, { Shared: [{ text: ["Work", "ing."], hold: first.held }, says("As you like.")] });
  const id = await opens(lab, "Shared", { follow_up_on_complete: true });
  await lab.until(() => lab.requests(id).length === 1, "its turn");
  const before = lab.requests(lab.main).length;
  lab.plan(lab.main, [says("It is done.")]);
  await lab.settles(id, async () => {
    await lab.send(id, { type: "follow_up", message: "rather in green" });
    first.open();
  });
  await lab.quiet();
  lab.note("Gooko's turns for it", lab.requests(lab.main).length - before);
});

scenario("delegation/an-assistant-is-asked", { without: ["live"] }, async (lab) => {
  const peer = nova(lab);
  lab.plan(peer, [says("Lisbon is best in May.")]);
  lab.plan(lab.main, [does("send_to_assistant", { assistant: "Nova", message: "When is Lisbon best?" }), says("I asked Nova."), says("In May, Nova says.")]);
  lab.watch(peer);
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "ask Nova about Lisbon" }), 2);
  assert.match(lastWords(lab.requests(peer).at(-1)), /When is Lisbon best\?/);
  assert.match(lastWords(lab.requests(lab.main).at(-1)), /Lisbon is best in May\./);
  await lab.quiet();
  assert.equal(lab.requests(peer).length, 1);
});

scenario("delegation/an-assistant-writes-to-gooko", { without: ["live"] }, async (lab) => {
  const peer = nova(lab);
  lab.watch(lab.main);
  lab.plan(peer, [does("send_to_assistant", { assistant: "main", message: "The report is ready." }), says("Told Gooko.")]);
  await lab.settles(lab.main, () => ask(lab, peer, "tell Gooko the report is ready"));
  assert.match(lastWords(lab.requests(lab.main).at(-1)), /The report is ready\./);
  await lab.quiet();
  assert.equal(lab.requests(peer).length, 2, "it is not woken with the reply unless it asks");
});

scenario("delegation/an-assistant-busy-when-asked", { without: ["live"] }, async (lab) => {
  const peer = nova(lab);
  const answer = gate();
  lab.plan(peer, [{ text: ["Let me", " see."], hold: answer.held }, says("May.")]);
  await lab.send(peer, { type: "prompt", message: "a long question" });
  await lab.until(() => lab.requests(peer).length === 1, "Nova's turn");
  lab.plan(lab.main, [does("send_to_assistant", { assistant: "Nova", message: "When is Lisbon best?", follow_up_on_complete: false }), says("I asked Nova.")]);
  await ask(lab, lab.main, "ask Nova about Lisbon");
  lab.note("told", result(lab, lab.main));
  await lab.settles(peer, async () => answer.open());
  assert.equal(lab.requests(peer).length, 2);
  assert.match(lastWords(lab.requests(peer).at(-1)), /When is Lisbon best\?/);
});

scenario("delegation/a-session-passes-something-on", { without: ["live"] }, async (lab) => {
  const id = await lab.session("Release");
  lab.watch(lab.main);
  lab.plan(lab.main, [says("I open the ticket.")]);
  lab.plan(id, [does("send_to_assistant", { assistant: "main", message: "Open a ticket for the flaky test." }), says("Passed on.")]);
  await lab.settles(lab.main, () => ask(lab, id, "let Gooko open a ticket"));
  assert.match(lastWords(lab.requests(lab.main).at(-1)), /Open a ticket for the flaky test\./);
});

scenario("delegation/tasks", { without: ["live", "requests"] }, async (lab) => {
  const task = await opens(lab, "Ship it");
  await lab.quiet();
  lab.plan(lab.main, [
    does("update_task", {
      task,
      summary: "Waits for the release.",
      waiting_on: "Dana's review",
      resources: [{ name: "The PR", kind: "pr", link: "https://example.com/pr/1" }],
    }),
    does("list_tasks", { list: "mine" }),
    does("update_task", { task, ready_to_close: true, done_note: "Shipped." }),
    does("list_tasks"),
    does("close_task", { task }),
    does("list_tasks"),
    does("update_task", { task: "session-unknown", title: "No" }),
    says("Closed."),
  ]);
  await ask(lab, lab.main, "keep it in order, and close it");
  // The session has its own way to its own task.
  lab.plan(task, [does("update_task", { waiting_on: "the build" }), does("close_task"), says("All set.")]);
  await ask(lab, task, "it is done, close it");
  await lab.quiet();
  lab.note("closed", Boolean(lab.store.tasks.finishedByPerson(task)));
});

scenario("delegation/finished-work-stays-finished", { without: ["live", "requests"] }, async (lab) => {
  const id = await opens(lab, "Finished");
  await lab.quiet();
  lab.plan(lab.main, [does("close_task", { task: id }), says("Closed.")]);
  await ask(lab, lab.main, "that is done");
  // Woken by a routine, nobody asked for more of it.
  const routine = { id: "lab-routine", name: "Look again", kind: "manual", prompt: "look" };
  answering(lab, (request) =>
    lab.store.conversation(request.conversation ?? "")?.kind === "run"
      ? {
          reply:
            wordsOf(request).includes("tool_result") || newResults(request).length
              ? "Told."
              : does("notify_owner", { title: "It broke", body: "Again.", wake: true }),
        }
      : undefined,
  );
  lab.plan(lab.main, [does("send_to_session", { session: id, message: "Fix it again" }), does("close_task", { task: id }), says("Your call.")]);
  await lab.gooko.handle("schedules.save", routine, "routine", lab.client);
  const before = lab.requests(id).length;
  await lab.settles(lab.main, () => lab.gooko.handle("schedules.run", { id: routine.id }, "run", lab.client));
  await lab.quiet();
  const answers = lab.requests(lab.main).flatMap(newResults).join("\n");
  assert.match(answers, /"reason":\s*"finished"/);
  assert.equal(lab.requests(id).length, before);
});

scenario("delegation/put-away-and-taken-up", { without: ["live"] }, async (lab) => {
  const id = await lab.session("Shelved");
  await ask(lab, id, "remember the word heron");
  await lab.gooko.archive(id);
  assert.equal(lab.store.conversation(id)?.status, "archived");
  assert.equal(lab.host.isRunning(id), false);
  await lab.settles(id, () => lab.host.command("again", id, { type: "prompt", message: "which word?" }, lab.client, { kind: "owner" }, true));
  assert.equal(lab.store.conversation(id)?.status, "ready");
  assert.match(wordsOf(lab.requests(id).at(-1)), /remember the word heron[\s\S]*which word\?/, "the same conversation goes on");
});

scenario("delegation/put-away-while-it-works", { without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session("Busy");
  const [job, nap] = ["sleep 73.125", "sleep 72.125"];
  lab.plan(id, [does("start_job", { command: job, description: "In the background" }), does("bash", { command: nap })]);
  await lab.send(id, { type: "prompt", message: "work" });
  await lab.until(() => processes(nap) + processes(job) === 2, "both commands");
  await assert.rejects(lab.gooko.archive(id), /This task is running/);
  assert.equal(processes(nap) + processes(job), 2);
  await lab.settles(id, () => lab.send(id, { type: "abort" }));
  await lab.gooko.archive(id);
  await lab.until(() => processes(nap) + processes(job) === 0, "nothing of it to be left running", 10_000);
  assert.equal(lab.host.pgid(id), undefined);
  assert.equal(lab.store.conversation(id)?.status, "archived");
});

/** Runs a routine by hand to its end; what is kept of the run. */
async function routine(lab: Stage, fields: Record<string, unknown>, replies: WireReply[]) {
  answering(lab, (request) => (lab.store.conversation(request.conversation ?? "")?.kind === "run" ? { reply: replies.shift() } : undefined));
  const saved = { id: "lab-routine", name: "Watch the queue", kind: "manual", prompt: "check the queue", ...fields };
  await lab.gooko.handle("schedules.save", saved, "routine", lab.client);
  await lab.gooko.handle("schedules.run", { id: saved.id, wait: true }, "routine-run", lab.client);
  const { runs } = (await lab.gooko.handle("schedules.runs.list", { id: saved.id }, "routine-runs", lab.client)) as { runs: Record<string, unknown>[] };
  const { status, summary, notified, result: kept } = runs[0]!;
  const conversation = lab.api.requests.findLast((request) => request.conversation?.startsWith("run-lab-routine"))?.conversation;
  return { conversation, record: { runs: runs.length, status, summary, notified, result: kept } };
}

scenario("delegation/routine-with-nothing-to-tell", { without: ["live", "requests"] }, async (lab) => {
  await ask(lab, lab.main, "hello");
  const { conversation, record } = await routine(lab, { project: lab.project }, [does("bash", { command: "pwd; echo $GOOKO_KIND" }), says("All is well.")]);
  lab.note("run", record);
  lab.note("requests", shown(lab, lab.requests(conversation!)));
  await lab.quiet();
  assert.equal(lab.requests(lab.main).length, 1);
  assert.equal(lab.host.pgid(conversation!), undefined, "its agent is gone once it is over");
  // Another run knows nothing of the first.
  const again = await routine(lab, { project: lab.project }, [says("Still well.")]);
  assert.notEqual(again.conversation, conversation);
  assert.doesNotMatch(wordsOf(lab.requests(again.conversation!)[0]), /All is well/);
});

scenario("delegation/routine-that-is-blocked", { without: ["live", "requests"] }, async (lab) => {
  await ask(lab, lab.main, "hello");
  const { record } = await routine(lab, {}, [
    does("report_routine_issue", { category: "auth", summary: "Signed out of the queue", evidence: "401", retryable: false }),
    says("It cannot go on."),
  ]);
  assert.equal(record.status, "blocked");
  lab.note("run", record);
  await lab.quiet();
  await ask(lab, lab.main, "anything?");
  lab.note("what Gooko hears", shown(lab, lab.requests(lab.main).slice(-1))[0]?.messages);
});

scenario("delegation/routine-whose-model-fails", { without: ["live", "requests"] }, async (lab) => {
  const { record, conversation } = await routine(lab, {}, [{ error: { type: "invalid_request_error", message: "that model is gone" }, status: 400 }]);
  assert.equal(record.status, "error");
  lab.note("run", record);
  assert.equal(lab.host.pgid(conversation!), undefined);
});

scenario("delegation/routine-whose-agent-dies", { without: ["live", "requests"] }, async (lab) => {
  const run = routine(lab, {}, [{ text: "Hm", hold: new Promise(() => {}) }]);
  const id = () => lab.api.requests.find((request) => request.conversation?.startsWith("run-lab-routine"))?.conversation;
  await lab.until(() => id() !== undefined, "the run");
  await killAgent(lab, id()!);
  const { record } = await run;
  assert.equal(record.status, "error");
  lab.note("run", record);
});

scenario("delegation/routine-of-an-assistant", { without: ["live", "requests"] }, async (lab) => {
  const peer = nova(lab);
  lab.plan(peer, [says("I look into it.")]);
  const assistant = (lab.gooko.assistants() as { id: string; name: string }[]).find((each) => each.name === "Nova")!.id;
  let run: Awaited<ReturnType<typeof routine>> | undefined;
  await lab.settles(peer, async () => {
    run = await routine(lab, { assistant }, [does("notify_owner", { title: "Fares fell", body: "By half.", wake: true }), says("Told.")]);
  });
  lab.note("run", run!.record);
  lab.note(
    "its soul",
    lab.system(lab.requests(run!.conversation!)[0]).filter((line) => line.includes("SOUL")),
  );
  assert.match(lastWords(lab.requests(peer).at(-1)), /Fares fell/);
  assert.equal(lab.requests(lab.main).length, 0);
});

scenario("delegation/routine-with-a-check-before", { without: ["live", "requests"] }, async (lab) => {
  const run = async (script: string) => (await routine(lab, { precheckScript: script }, [says("Looked at it.")])).record;
  lab.note("nothing to do", await run("exit 2"));
  assert.equal(lab.api.requests.length, 0, "no model is asked");
  lab.note("something to do", await run("echo 3 stuck"));
  assert.match(wordsOf(lab.api.requests.at(-1)), /<precheck-output>[\s\S]*3 stuck/);
  lab.note("a check that fails", await run("echo broken >&2; exit 1"));
});

// The least a routine may be given is a minute.
scenario("delegation/routine-that-takes-too-long", { without: ["live", "requests"], timeout: 180_000 }, async (lab) => {
  const nap = "sleep 173.125";
  const { record, conversation } = await routine(lab, { timeoutMinutes: 1 }, [does("bash", { command: nap, timeout: 170 })]);
  assert.equal(record.status, "error");
  lab.note("run", record);
  assert.equal(lab.requests(conversation!).length, 1);
  await lab.until(() => processes(nap) === 0, "its command to end", 10_000);
});

scenario("delegation/sessions-wait-for-a-slot", { host: { maxRunningSessions: 1 }, gooko: { maxRunningSessions: 1 }, without: ["live"] }, async (lab) => {
  const first = gate();
  working(lab, { One: [{ text: ["Work", "ing."], hold: first.held }], Two: [says("Two done.")] });
  const open = (title: string) => call("create_session", { title, message: title });
  lab.plan(lab.main, [onceHeard(lab, { calls: [open("One")] }), { calls: [open("Two")] }, says("Both are open.")]);
  await ask(lab, lab.main, "two things");
  const find = (title: string) => sessions(lab).find((row) => row.title === title)!.id;
  await lab.until(() => lab.requests(find("One")).length === 1, "the first to work");
  lab.watch(find("One"));
  await aMoment();
  assert.equal(lab.requests(find("Two")).length, 0);
  lab.plan(lab.main, [does("list_sessions"), says("One of them runs.")]);
  await ask(lab, lab.main, "how is it?");
  await lab.settles(find("Two"), async () => first.open());
  assert.equal(existsSync(lab.store.conversation(find("Two"))!.cwd), true);
});
