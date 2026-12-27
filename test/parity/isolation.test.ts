// Conversations beside each other: what each one's commands are given and what they must not see, that one that hangs,
// crashes or is put away does not touch another, and that a saved secret stays out of everything written down.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { saveProject } from "../../src/projects.ts";
import type { WireReply } from "../fixtures/mock-anthropic.ts";
import { type Stage, scenario } from "./parity.ts";
import { answering, call, endProcesses, gate, killAgent, newResults, processes, wordsOf } from "./work.ts";

const says = (text: string): WireReply => ({ text });
const does = (name: string, input: Record<string, unknown> = {}): WireReply => ({ calls: [call(name, input)] });
const ask = (lab: Stage, id: string, message: string) => lab.settles(id, () => lab.send(id, { type: "prompt", message }));
const cwd = (lab: Stage, id: string) => lab.store.conversation(id)!.cwd;

/** Everything a command of the conversation has in its environment. */
async function environment(lab: Stage, id: string): Promise<Record<string, string>> {
  lab.plan(id, [does("bash", { command: "env -0 | base64 -w0" }), says("Read.")]);
  await ask(lab, id, "look around");
  const text = Buffer.from(newResults(lab.requests(id).at(-1))[0]!, "base64").toString("utf8");
  return Object.fromEntries(text.split("\0").flatMap((line) => (line ? [[line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]] : [])));
}
const SOURCE = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");
/** What Gooko gives a command, without what the machine the tests run on has, and without what the agent's engine adds. */
const about = (lab: Stage, env: Record<string, string>) => ({
  ...Object.fromEntries(
    Object.entries(env)
      .filter(([name]) => !/^(?:PWD|OLDPWD|SHLVL|_|PATH|HOME|USER|LOGNAME|SHELL|PI_.*)$/.test(name))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, value]) => [name, name === "GOOKO_PORT" ? "a port" : name === "GOOKO_INSTANCE" ? "its hash" : value.replaceAll(SOURCE, "<gooko>")]),
  ),
  "PATH, Gooko's part": env.PATH!.split(":").flatMap((dir) => (dir.startsWith(lab.root) || dir.startsWith(SOURCE) ? [dir.replace(SOURCE, "<gooko>")] : [])),
});

// Names a server may hold in its own environment, which no command of a conversation has any business with.
process.env.GOOKO_VAULT_KEY ??= "00".repeat(32);
// `pnpm test:parity` puts this repository's own tools on the PATH; a server is not started that way.
process.env.PATH = process.env
  .PATH!.split(":")
  .filter((dir) => !dir.startsWith(SOURCE))
  .join(":");
process.env.LAB_SERVER_ONLY = "server-only-value";
process.env.ANTHROPIC_API_KEY = "server-only-value";

scenario("isolation/environment", { without: ["live", "requests", "entries"] }, async (lab) => {
  const project = await saveProject(lab.home, {
    userId: lab.owner,
    title: "Env",
    folders: [lab.repo],
    worktree: false,
    env: { LAB_PROJECT_VAR: "of the project", LANG: "C" },
  });
  const plain = await lab.session("Plain");
  const withEnv = lab.gooko.createSession({ userId: lab.owner, project, title: "With variables", origin: "owner" });
  await lab.until(() => lab.store.conversation(withEnv)?.status === "ready", "the session's folder");
  const nova = lab.store.listConversations().find((row) => row.kind === "assistant")!.id;
  // All at once: none may get what is another's.
  const ids = [lab.main, nova, plain, withEnv];
  const [main, assistant, session, own] = (await Promise.all(ids.map((id) => environment(lab, id)))) as Record<string, string>[];
  for (const [i, env] of [main!, assistant!, session!, own!].entries()) {
    assert.equal(env.GOOKO_CONVERSATION, ids[i]);
    assert.ok(env.TMPDIR?.includes(ids[i]!), `${ids[i]} has another's TMPDIR: ${env.TMPDIR}`);
    assert.ok(statSync(env.TMPDIR!).isDirectory());
    for (const name of ["HOME", "USER", "LOGNAME", "SHELL", "PATH", "LANG"]) assert.ok(env[name], `${name} is missing`);
    assert.doesNotMatch(JSON.stringify(env), /server-only-value/);
    assert.equal(env.GOOKO_VAULT_KEY, undefined);
  }
  assert.equal(session!.LAB_PROJECT_VAR, undefined);
  assert.equal(own!.LAB_PROJECT_VAR, "of the project");
  assert.notEqual(session!.GOOKO_PORT, own!.GOOKO_PORT);
  lab.note("Gooko's own", about(lab, main!));
  lab.note("an assistant's", about(lab, assistant!));
  lab.note("a session's", about(lab, session!));
  lab.note("a session's with project variables", about(lab, own!));
  // A program in the background, and one a subagent starts, have the same.
  lab.plan(plain, [does("start_job", { command: "env > job.env", description: "Env" }), does("job_status", { wait_seconds: 10 }), says("Done.")]);
  await ask(lab, plain, "and in the background");
  const job = Object.fromEntries(
    readFileSync(join(cwd(lab, plain), "job.env"), "utf8")
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
  lab.note(
    "different in the background",
    [...new Set([...Object.keys(session!), ...Object.keys(job)])]
      .filter((name) => name && !/^(?:PWD|OLDPWD|SHLVL|_|PI_.*)$/.test(name) && job[name] !== session![name])
      .sort()
      .map((name) => `${name}: ${name in session! ? (name in job ? "changed" : "gone") : "new"}`),
  );
  assert.doesNotMatch(JSON.stringify(job), /server-only-value/);
});

scenario("isolation/environment-of-a-run", { without: ["live", "requests", "entries"] }, async (lab) => {
  let found = "";
  answering(lab, (request) => {
    if (lab.store.conversation(request.conversation ?? "")?.kind !== "run") return undefined;
    const [result] = newResults(request);
    if (result === undefined) return { reply: does("bash", { command: "env -0 | base64 -w0" }) };
    found = Buffer.from(result, "base64").toString("utf8");
    return { reply: "Read." };
  });
  await lab.gooko.handle("schedules.save", { id: "lab-routine", name: "Look", kind: "manual", prompt: "look", projectId: lab.project }, "save", lab.client);
  await lab.gooko.handle("schedules.run", { id: "lab-routine", wait: true }, "run", lab.client);
  const env = Object.fromEntries(found.split("\0").flatMap((line) => (line ? [[line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]] : [])));
  assert.equal(env.GOOKO_KIND, "run");
  assert.doesNotMatch(found, /server-only-value/);
  lab.note("a run's", about(lab, env));
});

scenario("isolation/each-its-own-folder", { without: ["live", "requests"] }, async (lab) => {
  // Two that write to the same relative name at once: a working folder is a conversation's, not the process's.
  const id = await lab.session();
  const write = (words: string) => [
    { calls: [call("write", { path: "mine.txt", content: words }), call("bash", { command: "sleep 0.3; cat mine.txt; pwd" })] },
    does("bash", { command: "cd /; pwd" }),
    does("bash", { command: "pwd" }),
    does("read", { path: "mine.txt" }),
    says("Mine."),
  ];
  lab.plan(id, write("of the session"));
  lab.plan(lab.main, write("of Gooko"));
  await Promise.all([ask(lab, id, "write"), ask(lab, lab.main, "write")]);
  assert.equal(newResults(lab.requests(id).at(-1))[0], "of the session");
  assert.equal(newResults(lab.requests(lab.main).at(-1))[0], "of Gooko");
});

scenario("isolation/one-hangs", { without: ["live", "requests"] }, async (lab) => {
  const stuck = await lab.session("Stuck");
  const fine = await lab.session("Fine");
  // Reads that never end: a pipe nobody writes to, more of them than a process has threads for files.
  execFileSync(
    "mkfifo",
    Array.from({ length: 6 }, (_, i) => join(cwd(lab, stuck), `pipe-${i}`)),
  );
  lab.plan(stuck, [{ calls: Array.from({ length: 6 }, (_, i) => call("read", { path: `pipe-${i}` })) }]);
  await lab.send(stuck, { type: "prompt", message: "read them" });
  await lab.until(() => lab.seen(stuck, "tool_execution_start") === 6 || !lab.host.isBusy(stuck), "the reads");
  writeFileSync(join(cwd(lab, fine), "a.txt"), "readable");
  lab.plan(fine, [does("read", { path: "a.txt" }), does("write", { path: "b.txt", content: "x" }), does("bash", { command: "cat b.txt" }), says("Fine.")]);
  await ask(lab, fine, "go on");
  assert.equal(newResults(lab.requests(fine).at(-1))[0], "x");
  lab.note("the other one still hangs", lab.host.isBusy(stuck));
  await lab.settles(stuck, () => lab.send(stuck, { type: "abort" }));
  // Reads that Stop gave up on still hold what the process reads files with: whether the conversation works meanwhile.
  lab.plan(stuck, [does("read", { path: "a.txt" }), says("Back again.")]);
  const before = lab.requests(stuck).length;
  await lab.settles(stuck, async () => {
    await lab.send(stuck, { type: "prompt", message: "and now?" });
    await lab
      .until(() => lab.requests(stuck).length > before + 1, "a read", 4_000)
      .then(
        () => lab.note("it reads again after Stop", true),
        () => lab.note("it reads again after Stop", false),
      );
    // Somebody writes to the pipes at last.
    for (let i = 0; i < 6; i += 1) closeSync(openSync(join(cwd(lab, stuck), `pipe-${i}`), "r+"));
  });
  assert.equal(newResults(lab.requests(stuck).at(-1)).at(-1), "readable");
});

scenario("isolation/one-floods", { without: ["live", "requests"] }, async (lab) => {
  const loud = await lab.session("Loud");
  const fine = await lab.session("Fine");
  lab.plan(loud, [does("bash", { command: "timeout 20 yes 'a line that says very little' | head -c 200000000" }), says("Loud.")]);
  await lab.send(loud, { type: "prompt", message: "shout" });
  await lab.until(() => lab.seen(loud, "tool_execution_start") === 1, "the noise");
  const from = Date.now();
  lab.plan(fine, [does("bash", { command: "echo quiet" }), says("Quiet.")]);
  await ask(lab, fine, "whisper");
  lab.note("the other one answers within ten seconds", Date.now() - from < 10_000);
  await lab.until(() => !lab.host.isBusy(loud), "the noise to end", 60_000);
  const [result] = newResults(lab.requests(loud).at(-1));
  assert.ok(result!.length < 80_000, `a result of ${result!.length} characters`);
});

scenario("isolation/one-crashes", { without: ["live", "requests"] }, async (lab) => {
  const doomed = await lab.session("Doomed");
  const fine = await lab.session("Fine");
  const answer = gate();
  lab.plan(doomed, [{ text: "Hm", hold: new Promise(() => {}) }]);
  lab.plan(fine, [does("bash", { command: "echo one" }), { text: ["Two", " and three."], hold: answer.held }]);
  await lab.send(doomed, { type: "prompt", message: "hold on" });
  await lab.send(fine, { type: "prompt", message: "count" });
  await lab.until(() => lab.requests(doomed).length === 1 && lab.requests(fine).length === 2, "both to work");
  await killAgent(lab, doomed);
  await lab.until(() => !lab.host.isBusy(doomed), "the crash to be noticed");
  await lab.settles(fine, async () => answer.open());
  lab.plan(doomed, [says("Here again.")]);
  await ask(lab, doomed, "are you there?");
});

scenario("isolation/a-command-kills-its-parent", { without: ["live", "requests", "entries"] }, async (lab) => {
  // What a careless script does: `kill -9 $PPID`. It may cost the conversation its turn, and no other anything.
  const careless = await lab.session("Careless");
  const fine = await lab.session("Fine");
  const answer = gate();
  lab.plan(fine, [{ text: ["Still", " here."], hold: answer.held }]);
  await lab.send(fine, { type: "prompt", message: "stay" });
  await lab.until(() => lab.requests(fine).length === 1, "the other one");
  lab.plan(careless, [does("bash", { command: "kill -9 $PPID; echo after" }), says("Oops.")]);
  await lab.send(careless, { type: "prompt", message: "do it" });
  await lab.until(() => lab.requests(careless).length > 0 && !lab.host.isBusy(careless), "it to end");
  lab.note("the turn went on after it", lab.requests(careless).length === 2 ? newResults(lab.requests(careless)[1]) : false);
  await lab.settles(fine, async () => answer.open());
  assert.ok(lab.host.history(fine, Number.MAX_SAFE_INTEGER, 20).some((entry) => JSON.stringify(entry).includes("Still here.")));
  lab.plan(careless, [says("Back.")]);
  await ask(lab, careless, "and now?");
});

scenario("isolation/what-is-left-when-it-is-put-away", { without: ["live", "requests", "entries"] }, async (lab) => {
  const naps = { command: "sleep 81.125", detached: "sleep 82.125", session: "sleep 83.125", job: "sleep 84.125" };
  const id = await lab.session("Leaves things");
  lab.plan(id, [
    does("bash", { command: `${naps.command} & nohup ${naps.detached} >/dev/null 2>&1 & disown; setsid ${naps.session} >/dev/null 2>&1 & echo left` }),
    does("start_job", { command: naps.job, description: "Runs on" }),
    says("They run."),
  ]);
  await ask(lab, id, "leave things running");
  const running = () => Object.fromEntries(Object.entries(naps).map(([name, words]) => [name, processes(words) > 0]));
  lab.note("after the turn", running());
  const tmp = join(lab.root, "sessions", id, "tmp");
  writeFileSync(join(cwd(lab, id), "kept.txt"), "kept");
  // Its agent let go for lack of work.
  await lab.restart(id);
  lab.note("after its agent was let go", running());
  await lab.gooko.archive(id);
  await lab.until(() => processes(naps.job) === 0, "the background command to end", 10_000);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  lab.note("after it was put away", { ...running(), tmp: existsSync(tmp) });
  assert.equal(existsSync(join(lab.repo, "kept.txt")), true, "the project's folder is not the session's to clear");
  for (const words of Object.values(naps)) endProcesses(words);
});

scenario("isolation/a-secret-in-use", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  const value = ["lab", "value", "0123456789"].join("-");
  lab.plan(id, [does("request_secret", { name: "LAB_TOKEN", reason: "to call the API" })]);
  await ask(lab, id, "call the API");
  const [item] = lab.store.attention.openItems(id);
  assert.ok(item, "a card asks for it");
  const run = (command: string, secrets = ["LAB_TOKEN"]) => does("run_with_secrets", { command, secrets });
  lab.plan(id, [
    run("echo plain $LAB_TOKEN; echo error $LAB_TOKEN >&2; exit 3"),
    run("printf %s $LAB_TOKEN | base64; printf %s $LAB_TOKEN | xxd -p 2>/dev/null; printf %s $LAB_TOKEN | rev; echo; printf %s $LAB_TOKEN > secret.txt"),
    run("echo $OTHER", ["OTHER"]),
    does("list_available_secrets"),
    does("bash", { command: "echo in bash: [$LAB_TOKEN]; env | grep -c LAB_TOKEN" }),
    does("start_job", { command: "echo in the job: $LAB_TOKEN", description: "With a key", secrets: ["LAB_TOKEN"] }),
    does("job_status", { wait_seconds: 10 }),
    says("It works."),
  ]);
  await lab.settles(id, () =>
    lab.gooko.handle("secrets.submit", { conversationId: id, requestId: item.id, name: "LAB_TOKEN", value, scope: "session" }, "secret", lab.client),
  );
  const everything = JSON.stringify([lab.requests(id).map((request) => request.body), lab.store.entries(id, 200), lab.watch(id)]);
  for (const shape of [value, Buffer.from(value).toString("base64"), Buffer.from(value).toString("hex")])
    assert.equal(everything.includes(shape), false, "the value is written down");
  const files = readdirSync(join(lab.root, "users"), { recursive: true, encoding: "utf8" }).filter((path) => statSync(join(lab.root, "users", path)).isFile());
  const holding = files.filter((path) => readFileSync(join(lab.root, "users", path)).includes(value));
  assert.deepEqual(holding, [], "a log or a session file holds the value");
  assert.match(wordsOf(lab.requests(id).at(-1)), /in bash: \[\]/);
});
