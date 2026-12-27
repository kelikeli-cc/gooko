// Commands that go on in the background: a bash command that takes long, start_job / job_status / stop_job, and how the
// end of one is told: in the turn that runs, or as a message that starts one.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WireReply } from "../fixtures/mock-anthropic.ts";
import { lastSaid } from "./control.ts";
import { type Stage, scenario } from "./parity.ts";
import { call, killAgent, newResults, processes, shown, wordsOf } from "./work.ts";

const says = (text: string): WireReply => ({ text });
const does = (name: string, input: Record<string, unknown> = {}): WireReply => ({ calls: [call(name, input)] });
const ask = (lab: Stage, id: string, message: string) => lab.settles(id, () => lab.send(id, { type: "prompt", message }));
/** Background commands are looked after as in a server; a bash command may hold the turn for half a second. */
const SERVER = { gooko: { scheduler: true } };
const SHORT = { ...SERVER, host: { env: { GOOKO_BASH_FOREGROUND_MS: "500" } } };

/** Shell that waits until the scenario lets it go on. */
const until = (name: string) => `until [ -e ${name} ]; do sleep 0.1; done`;
const release = (lab: Stage, id: string, name: string) => writeFileSync(join(lab.store.conversation(id)!.cwd, name), "");

interface Job {
  readonly id: string;
  readonly description: string;
  readonly state: string;
  readonly exitCode?: number;
  readonly pendingDelivery?: boolean;
  readonly tail?: string;
  readonly logPath: string;
}
/** What the app's list of background commands shows. */
const jobs = async (lab: Stage, id: string): Promise<Job[]> =>
  ((await lab.gooko.handle("jobs.list", { conversationId: id }, "jobs", lab.client)) as { jobs: Job[] }).jobs;
const listed = async (lab: Stage, id: string) =>
  (await jobs(lab, id)).map(({ description, state, exitCode, pendingDelivery, tail }) => ({ description, state, exitCode, pendingDelivery, tail }));
const badge = (lab: Stage, id: string) => {
  const info = lab.host.conversationInfo(id) as { runningJobs?: number; pendingJobs?: number } | undefined;
  return { running: info?.runningJobs ?? 0, pending: info?.pendingJobs ?? 0 };
};
/** Waits until every background command ended (as its record says) and nothing is on its way to the model. */
const over = async (lab: Stage, id: string) => {
  for (const end = Date.now() + 20_000; ; await new Promise((resolve) => setTimeout(resolve, 100))) {
    const { running, pending } = badge(lab, id);
    if (!running && !pending) return;
    if (Date.now() > end) throw new Error("timed out waiting for the background commands to end");
  }
};
/** The messages that told an end, by their text. */
const told = (lab: Stage, id: string) =>
  lab.store.entries(id, 300).flatMap((row) => (row.intent === "job" ? [String((row.entry as { content?: unknown }).content)] : []));

scenario("background/bash-that-takes-long", SHORT, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    {
      calls: [
        call("bash", { command: `echo begun; ${until("go")}; echo finished; exit 6`, description: "Slow check" }),
        call("bash", { command: "echo too early > early.txt" }),
        call("read", { path: "AGENTS.md" }),
      ],
    },
    says("I am waiting for the check."),
    says("It failed with 6."),
  ]);
  await ask(lab, id, "run the check");
  const [job] = await jobs(lab, id);
  assert.deepEqual([job?.state, job?.description, badge(lab, id)], ["running", "Slow check", { running: 1, pending: 0 }]);
  assert.equal(existsSync(join(lab.store.conversation(id)!.cwd, "early.txt")), false, "what was written for its result ran without it");
  lab.note("shown while it runs", await listed(lab, id));
  await lab.settles(id, async () => release(lab, id, "go"));
  assert.equal(told(lab, id).length, 1);
  assert.match(told(lab, id)[0]!, /"Slow check"[\s\S]*exited with code 6[\s\S]*finished/);
  lab.note("shown when it ended", await listed(lab, id));
  await lab.quiet();
  assert.equal(told(lab, id).length, 1, "told once");
});

scenario("background/bash-within-its-time", { ...SHORT, without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    does("bash", { command: "echo quick" }),
    // One about to reach a limit of its own is left to it.
    does("bash", { command: "echo waiting; sleep 9", timeout: 1 }),
    says("Both ran here."),
  ]);
  await ask(lab, id, "quick ones");
  assert.deepEqual(await jobs(lab, id), []);
});

scenario("background/the-same-command-again", { ...SHORT, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const command = `echo x >> runs.txt; ${until("go")}`;
  lab.plan(id, [
    does("bash", { command }),
    does("bash", { command }),
    does("bash", { command: `${command} ; echo other`, description: "Another" }),
    says("One is enough."),
    says("Ended."),
  ]);
  await ask(lab, id, "twice please");
  assert.equal(readFileSync(join(lab.store.conversation(id)!.cwd, "runs.txt"), "utf8"), "x\nx\n", "the very same command ran twice");
  await lab.settles(id, async () => release(lab, id, "go"));
  lab.note("told", told(lab, id).length);
  // Over, it may run again.
  lab.plan(id, [does("bash", { command }), says("Again.")]);
  await ask(lab, id, "once more");
  assert.equal(readFileSync(join(lab.store.conversation(id)!.cwd, "runs.txt"), "utf8"), "x\nx\nx\n");
});

scenario("background/person-writes-while-bash-runs", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [does("bash", { command: until("go"), description: "Long" }), says("I read you; it goes on."), says("It ended.")]);
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "start" });
    await lab.until(() => lab.seen(id, "tool_execution_start") === 1, "the command");
    // A minute is what it would have: a message to be read now cuts that to five seconds.
    await lab.send(id, { type: "steer", message: "how is it going?" });
  });
  assert.match(wordsOf(lab.requests(id).at(-1)), /goes on in the background as[\s\S]*how is it going\?/);
  assert.equal((await jobs(lab, id))[0]?.state, "running");
  await lab.settles(id, async () => release(lab, id, "go"));
});

scenario("background/stop-while-bash-runs", { ...SERVER, without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  const nap = "sleep 61.125";
  lab.plan(id, [does("bash", { command: `${nap} & ${nap}`, description: "Nap" })]);
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "nap" });
    await lab.until(() => processes(nap) > 0, "the command");
    await lab.send(id, { type: "abort" });
  });
  await lab.until(() => processes(nap) === 0, "the stopped command and what it started to end", 5_000);
  assert.deepEqual(await jobs(lab, id), []);
});

scenario("background/stop-does-not-end-a-background-command", { ...SHORT, without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [does("bash", { command: `${until("go")}; echo done`, description: "Goes on" }), { text: "It takes a while", hold: new Promise(() => {}) }]);
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "go on" });
    await lab.until(() => lab.requests(id).length === 2, "the command to move");
    await lab.send(id, { type: "abort" });
  });
  assert.equal((await jobs(lab, id)).find((job) => job.description === "Goes on")?.state, "running");
});

scenario("background/start-status-stop", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const nap = "sleep 62.125";
  lab.plan(id, [
    does("start_job", { command: `sleep 0.4; echo ready; echo err >&2; ${nap}`, description: "Dev server", notify: "none", timeout_minutes: 5 }),
    says("Runs."),
  ]);
  await ask(lab, id, "start it");
  const [job] = await jobs(lab, id);
  await lab.until(() => readFileSync(job!.logPath, "utf8").includes("err"), "its output");
  lab.plan(id, [
    does("job_status", { id: job!.id }),
    does("read", { path: job!.logPath }),
    does("stop_job", { id: job!.id }),
    does("job_status", { id: job!.id }),
    does("stop_job", { id: job!.id }),
    says("Stopped."),
  ]);
  await ask(lab, id, "and stop it");
  await lab.until(() => processes(nap) === 0, "the command to end", 6_000);
  assert.equal(told(lab, id).length, 0);
  lab.note("shown at the end", await listed(lab, id));
});

scenario("background/refused", { ...SERVER, without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    does("start_job", { command: "true", description: " " }),
    does("start_job", { command: " ", description: "Nothing" }),
    does("start_job", { command: "true", description: "Nowhere", cwd: "not/there" }),
    does("start_job", { command: "true", description: "Secret", secrets: ["LAB_TOKEN"] }),
    does("job_status", { id: "job_00000000" }),
    does("stop_job", { id: "job_00000000" }),
    does("job_status", { id: "job_00000000", wait_seconds: 5 }),
    does("job_status", { wait_seconds: 5 }),
    // Ten at once, and no more.
    { calls: Array.from({ length: 11 }, (_, i) => call("start_job", { command: until("go"), description: `Number ${i + 1}`, notify: "none" })) },
    says("That is all."),
  ]);
  await ask(lab, id, "try them");
  assert.equal(badge(lab, id).running, 10);
  release(lab, id, "go");
  await over(lab, id);
});

scenario("background/when-its-end-is-told", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const start = (description: string, code: number, notify?: string) =>
    call("start_job", { command: `${until("go")}; echo ${description}; exit ${code}`, description, ...(notify ? { notify } : {}) });
  lab.plan(id, [
    {
      calls: [
        start("Quiet success", 0, "on_failure"),
        start("Never", 1, "none"),
        start("Loud failure", 2, "on_failure"),
        start("Always", 0, "on_complete"),
        start("By default", 0),
      ],
    },
    says("Five run."),
    says("Three told me."),
  ]);
  await ask(lab, id, "start five");
  await lab.settles(id, async () => release(lab, id, "go"));
  await over(lab, id);
  const [message, ...more] = told(lab, id);
  assert.deepEqual(more, [], "those that end together are told together");
  assert.deepEqual(
    ["Quiet success", "Never", "Loud failure", "Always", "By default"].map((each) => message!.includes(`"${each}"`)),
    [false, false, true, true, true],
  );
});

scenario("background/told-in-the-running-turn", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    does("start_job", { command: "sleep 0.4; echo checked; exit 3", description: "Quick check" }),
    does("bash", { command: "sleep 1; echo other work" }),
    does("job_status"),
    says("The check failed."),
  ]);
  await ask(lab, id, "check it while you work");
  await over(lab, id);
  await lab.quiet();
  assert.equal(told(lab, id).length, 0, "no message of its own");
  const heard = lab
    .requests(id)
    .flatMap((request) => newResults(request))
    .filter((result) => result.includes("A background command you started ended"));
  assert.equal(heard.length, 1, "told once");
});

scenario("background/its-log-read-to-the-end", { ...SERVER, without: ["live", "requests"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [does("start_job", { command: `${until("go")}; echo the end`, description: "Reads" }), says("Started.")]);
  await ask(lab, id, "start");
  const [job] = await jobs(lab, id);
  const answer = new Promise<void>((resolve) => setTimeout(resolve, 1_000));
  lab.plan(id, [{ ...does("read", { path: job!.logPath }), hold: answer }, says("I have read it.")]);
  release(lab, id, "go");
  await ask(lab, id, "what does it say?");
  await over(lab, id);
  await lab.quiet();
  assert.equal(told(lab, id).length, 0);
  assert.equal(newResults(lab.requests(id).at(-1))[0]?.trim(), "the end", "nothing is told about what was just read");
});

scenario("background/waiting-in-the-turn", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [call("start_job", { command: "sleep 1; echo short", description: "Short" }), call("job_status", { wait_seconds: 60 })] },
    { calls: [call("start_job", { command: until("go"), description: "Long" })] },
    does("job_status", { wait_seconds: 1 }),
    does("job_status", { wait_seconds: 60 }),
    says("You wrote."),
    says("Long ended."),
  ]);
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "wait for them" });
    await lab.until(() => lab.requests(id).length === 4, "the wait for the long one");
    await lab.until(() => lab.seen(id, "tool_execution_start") === 5, "the call that waits");
    await lab.send(id, { type: "steer", message: "how is it going?" });
  });
  const results = lab.requests(id).map((request) => newResults(request).at(-1) ?? "");
  assert.match(results[1]!, /"Short"/);
  assert.match(results[3]!, /Nothing ended in/);
  assert.match(results[4]!, /a message for you came in/);
  assert.equal(badge(lab, id).running, 1);
  await lab.settles(id, async () => release(lab, id, "go"));
});

scenario("background/stop-while-waiting-in-the-turn", { ...SERVER, without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [does("start_job", { command: until("go"), description: "Long" }), does("job_status", { wait_seconds: 60 })]);
  await lab.settles(id, async () => {
    await lab.send(id, { type: "prompt", message: "wait" });
    await lab.until(() => lab.seen(id, "tool_execution_start") === 2, "the call that waits");
    await lab.send(id, { type: "abort" });
  });
  assert.equal(badge(lab, id).running, 1, "Stop ends the wait, not the command");
  lab.plan(id, [says("It ended after all.")]);
  await lab.settles(id, async () => release(lab, id, "go"));
  assert.equal(told(lab, id).length, 1);
});

scenario("background/ends-while-the-turn-answers", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [does("start_job", { command: `${until("go")}; echo late`, description: "Late" }), says("Started.")]);
  await ask(lab, id, "start");
  // The next turn calls nothing, so nothing could carry the news: it comes once that turn is over.
  const answer = Promise.withResolvers<void>();
  lab.plan(id, [{ text: ["Thinking", " it through."], hold: answer.promise }, says("And it ended.")]);
  await lab.settles(
    id,
    async () => {
      await lab.send(id, { type: "prompt", message: "something else" });
      await lab.until(() => lab.requests(id).length === 3, "the second turn");
      release(lab, id, "go");
      await lab.until(() => badge(lab, id).pending === 1, "the command to end");
      assert.equal(told(lab, id).length, 0);
      answer.resolve();
    },
    2,
  );
  assert.equal(told(lab, id).length, 1);
});

scenario("background/ends-as-the-turn-is-closed", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [does("start_job", { command: `${until("go")}; echo unread`, description: "Unread" }), says("Started.")]);
  await ask(lab, id, "start");
  // The turn's only call is the one that closes it: its result is stored, and no request reads it.
  const answer = Promise.withResolvers<void>();
  lab.plan(id, [
    { text: "All done.", hold: answer.promise, calls: [call("wrap_up", { todo: "Look", replies: [{ label: "Go on" }] })] },
    says("It ended meanwhile."),
  ]);
  await lab.settles(
    id,
    async () => {
      await lab.send(id, { type: "prompt", message: "close it" });
      await lab.until(() => lab.requests(id).length === 3, "the second turn");
      release(lab, id, "go");
      await lab.until(() => badge(lab, id).pending === 1, "the command to end");
      answer.resolve();
    },
    2,
  );
  await lab.quiet();
  assert.equal(told(lab, id).length, 1);
});

const CARD = { questions: [{ question: "Which branch?", options: [{ label: "main" }, { label: "dev" }] }] };
const card = (lab: Stage, id: string) => lab.store.attention.openItems(id)[0]?.id;

scenario("background/ends-while-a-card-waits", { ...SERVER, host: { askWaitMs: 300 }, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [does("start_job", { command: `${until("go")}; echo behind the card`, description: "Behind" }), does("ask_user", CARD)]);
  await ask(lab, id, "start, then ask me");
  assert.ok(card(lab, id), "the card stays after the turn");
  release(lab, id, "go");
  await lab.until(() => badge(lab, id).pending === 1, "the command to end");
  await lab.quiet();
  // Past the time others that end too are waited for.
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  assert.equal(told(lab, id).length, 0, "a conversation that waits for its person is not started by a command");
  lab.note("shown meanwhile", { ...badge(lab, id), jobs: await listed(lab, id) });
  lab.plan(id, [says("dev it is, and the command ended.")]);
  await lab.settles(id, () => lab.send(id, { type: "answer", request: card(lab, id)!, answers: [{ question: "Which branch?", answer: "dev" }] }));
  assert.match(lastSaid(lab, id), /behind the card/, "the turn that goes on hears of it with the answer");
  assert.equal(told(lab, id).length, 0, "so no turn of its own tells it");
  assert.equal(badge(lab, id).pending, 0);
});

scenario("background/outlives-its-agent", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    does("start_job", { command: `${until("go")}; echo kind=$GOOKO_KIND job=$GOOKO_JOB_ID; echo still here`, description: "Outlives" }),
    says("Started."),
  ]);
  await ask(lab, id, "start");
  // What an hour without work does.
  await lab.restart(id);
  assert.equal(badge(lab, id).running, 1);
  const before = lab.requests(id).length;
  lab.plan(id, [says("It ended.")]);
  await lab.settles(id, async () => release(lab, id, "go"));
  assert.match(told(lab, id)[0]!, /still here/);
  assert.equal(lab.requests(id).length, before + 1);
});

scenario("background/outlives-a-crash", { ...SHORT, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    does("bash", { command: `echo a; ${until("go")}; echo moved and alive`, description: "Moved" }),
    does("start_job", { command: `${until("go")}; echo started and alive`, description: "Started" }),
    { text: "Hm", hold: new Promise(() => {}) },
  ]);
  await lab.send(id, { type: "prompt", message: "two" });
  await lab.until(() => badge(lab, id).running === 2 && lab.requests(id).length === 3, "both to run");
  await killAgent(lab, id);
  await lab.until(() => !lab.host.isBusy(id), "the conversation to be idle");
  assert.equal(badge(lab, id).running, 2);
  lab.plan(id, [says("Both ended.")]);
  await lab.settles(id, async () => release(lab, id, "go"));
  assert.match(told(lab, id).join("\n"), /moved and alive[\s\S]*|started and alive/);
  await over(lab, id);
  lab.note("messages", told(lab, id).length);
});

scenario("background/of-the-assistant", { ...SERVER, without: ["live"] }, async (lab) => {
  lab.plan(lab.main, [does("start_job", { command: `${until("go")}; pwd`, description: "In Gooko's home" }), says("Started.")]);
  await ask(lab, lab.main, "start");
  lab.plan(lab.main, [says("Ended.")]);
  await lab.settles(lab.main, async () => release(lab, lab.main, "go"));
  lab.note("the turn that tells it", shown(lab, lab.requests(lab.main).slice(-1))[0]?.messages);
});

scenario("background/person-stops-it", { ...SERVER, without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [does("start_job", { command: until("never"), description: "Theirs" }), says("Started.")]);
  await ask(lab, id, "start");
  const [job] = await jobs(lab, id);
  await lab.gooko.handle("jobs.stop", { conversationId: id, id: job!.id }, "stop", lab.client);
  await over(lab, id);
  await lab.quiet();
  lab.note("shown", await listed(lab, id));
  await ask(lab, id, "did you see?");
});

scenario("background/bash-in-a-script", { ...SHORT, mcp: true, without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  const code = 'const done = await tools.bash({ command: "sleep 1; echo in full; exit 4" }).catch((error) => String(error)); return done;';
  lab.plan(id, [does("codemode", { code }), says("Whole.")]);
  await ask(lab, id, "script it");
  assert.deepEqual(await jobs(lab, id), [], "a script needs its command's end, so it stays");
  assert.match(newResults(lab.requests(id).at(-1))[0]!, /in full/);
});

scenario("background/what-a-command-leaves-running", { ...SHORT, without: ["requests"] }, async (lab) => {
  const id = await lab.session();
  const nap = "sleep 3.125";
  lab.plan(id, [does("bash", { command: `(${nap}; echo later) & echo server started` }), says("It runs.")]);
  await ask(lab, id, "leave it running");
  lab.note("goes on after the call", processes(nap) > 0);
  assert.deepEqual(await jobs(lab, id), []);
});
