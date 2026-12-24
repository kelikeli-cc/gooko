// How well a long-term conversation remembers, measured on its own past (docs/memory.md, the evaluation section): a set of
// questions about things its person said or settled weeks ago, each with the answer the history gives, is put to the
// conversation's model the way a fresh turn after a compaction would meet it, and a judge model marks each answer.
// Every change to memory (capture, dreaming, recall, what is injected) is meant to be checked against this before and
// after, instead of by how many lines a pass deleted. Nothing is written to the home or the database it reads.
//
//   node spikes/memory-eval.ts export <conversation id> <dir>   the conversation's memory/ and its messages, by day
//   node spikes/memory-eval.ts mine <dir>                        candidate questions from the messages, for a person
//                                                                 to check and copy into <dir>/questions.json
//   node spikes/memory-eval.ts rejudge <dir> <results.jsonl>     judge earlier answers again after an answer was fixed
//   node spikes/memory-eval.ts run <dir> [conditions]            answer and judge; conditions (comma-separated):
//       inject   what a turn gets without looking: the <gooko-memory> file list and the auto-recalled passages
//       memory   the same, and it may read, list and grep its memory/ copy
//       history  the same, and its past messages as files (transcripts/) it may grep: raw logs as a file system
//
// questions.json: [{ "id", "category", "question", "answer", "evidence": [seq…], "said": "YYYY-MM-DD" }]; category is
// one of preference, fact, update, temporal, pitfall, multi, abstain (nothing was ever said: the right answer is not
// knowing). Env: EVAL_MODEL (answers; default the conversation's model), EVAL_THINKING (default medium), EVAL_JUDGE
// (default anthropic/claude-sonnet-5-5), EVAL_USER (whose Pi login; default the conversation's person), EVAL_JOBS (4).

import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const { memoryIndex } = await import("../src/assistant.ts");
const { gookoHome, piEnv } = await import("../src/home.ts");
const { formatAutoRecall } = await import("../src/memory/related.ts");
const { PI_CLI_ENTRY } = await import("../src/pi-cli.ts");
const { personPiDir } = await import("../src/people.ts");
const { Store } = await import("../src/store.ts");

const home = gookoHome();
const [command, ...rest] = process.argv.slice(2);
const CATEGORIES = ["preference", "fact", "update", "temporal", "pitfall", "multi", "abstain"] as const;
const ASSISTANT_CLIP = 2000;

interface Meta {
  readonly conversationId: string;
  readonly userId: string;
  readonly model: string;
  readonly today: string;
  readonly timeZone: string;
}
interface Question {
  readonly id: string;
  readonly category: (typeof CATEGORIES)[number];
  readonly question: string;
  readonly answer: string;
  readonly evidence?: readonly number[];
  readonly said?: string;
}
interface PiResult {
  readonly text: string;
  readonly tokens: number;
  readonly tools: number;
  readonly ms: number;
  readonly error?: string;
}

const day = (ms: number, timeZone: string) => new Date(ms).toLocaleDateString("sv-SE", { timeZone });
const clock = (ms: number, timeZone: string) => new Date(ms).toLocaleTimeString("sv-SE", { timeZone, hour: "2-digit", minute: "2-digit" });
const readMeta = (dir: string): Meta => JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));

/** One Pi turn in print mode with Gooko's Pi login and proxy; the reply, tokens used and tool calls made. */
function pi(meta: Meta, options: { model: string; thinking: string; cwd: string; tools?: string; system: string; prompt: string }): Promise<PiResult> {
  const args = [
    PI_CLI_ENTRY,
    "-p",
    "--no-session",
    "--mode",
    "json",
    "--model",
    options.model,
    "--thinking",
    options.thinking,
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    ...(options.tools ? ["--tools", options.tools] : ["--no-tools"]),
    "--system-prompt",
    options.system,
    options.prompt,
  ];
  const env = { ...process.env, ...piEnv(home), PI_CODING_AGENT_DIR: personPiDir(home, process.env.EVAL_USER ?? meta.userId) };
  const start = Date.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd: options.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    const timer = setTimeout(() => child.kill("SIGTERM"), 10 * 60_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      let text = "";
      let tokens = 0;
      let tools = 0;
      for (const line of out.split("\n")) {
        if (!line.startsWith("{")) continue;
        const event = JSON.parse(line);
        if (event.type === "tool_execution_start") tools += 1;
        if (event.type === "message_end" && event.message?.role === "assistant") {
          tokens += event.message.usage?.totalTokens ?? 0;
          const said = (event.message.content ?? []).filter((part: { type: string }) => part.type === "text").map((part: { text: string }) => part.text);
          if (said.length > 0) text = said.join("\n").trim();
        }
      }
      done({ text, tokens, tools, ms: Date.now() - start, error: code === 0 && text ? undefined : `exit ${code}: ${err.slice(-400)}` });
    });
  });
}

async function pool<T, R>(items: readonly T[], jobs: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(jobs, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await work(items[index]!);
      }
    }),
  );
  return results;
}

/** The conversation's memory/ and its person's and assistant's messages, one Markdown file per day. */
function exportConversation(conversationId: string, dir: string) {
  const db = new DatabaseSync(join(home.root, "server", "app.sqlite"), { readOnly: true });
  const row = db.prepare("select user_id, cwd, model from conversations where id = ?").get(conversationId) as
    | { user_id: string; cwd: string; model: string }
    | undefined;
  if (!row) throw new Error(`no conversation ${conversationId}`);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  rmSync(join(dir, "home"), { recursive: true, force: true });
  rmSync(join(dir, "transcripts"), { recursive: true, force: true });
  mkdirSync(join(dir, "transcripts"), { recursive: true });
  cpSync(join(row.cwd, "memory"), join(dir, "home", "memory"), { recursive: true, filter: (path) => !path.includes("/.git") });
  const docs = db
    .prepare("select seq, timestamp_ms, doc_kind, plain_text from search_docs where conversation_id = ? and doc_kind in ('user', 'assistant') order by seq")
    .all(conversationId) as { seq: number; timestamp_ms: number; doc_kind: string; plain_text: string }[];
  const days = new Map<string, string[]>();
  for (const doc of docs) {
    const text = doc.doc_kind === "assistant" && doc.plain_text.length > ASSISTANT_CLIP ? `${doc.plain_text.slice(0, ASSISTANT_CLIP)}…` : doc.plain_text;
    const date = day(doc.timestamp_ms, timeZone);
    const lines = days.get(date) ?? [];
    lines.push(`[#${doc.seq} ${clock(doc.timestamp_ms, timeZone)} ${doc.doc_kind}] ${text.trim()}`);
    days.set(date, lines);
  }
  for (const [date, lines] of days) writeFileSync(join(dir, "transcripts", `${date}.md`), `# ${date}\n\n${lines.join("\n\n")}\n`);
  const meta: Meta = { conversationId, userId: row.user_id, model: row.model, today: day(Date.now(), timeZone), timeZone };
  writeFileSync(join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
  db.close();
  console.log(`exported ${docs.length} messages over ${days.size} days and memory/ to ${dir}`);
}

const MINE_BRIEF = (today: string, per: number) =>
  [
    `Below is part of a long-running chat between a person and their assistant (today is ${today}). We are building a test of the assistant's long-term memory: questions the person might ask weeks later, in their own language, that only this history can answer.`,
    `Propose up to ${per} questions. Prefer: the person's preferences and corrections (and why), lasting decisions, stable facts about people, systems and where things live, pitfalls found and how to get around them, facts that changed later (ask for the current one), when something happened, and things that need two or more places in the history put together. Skip what any capable model knows, one-off task progress, and anything you cannot point at.`,
    'Answer with JSON lines only, one object per line: {"category": one of preference|fact|update|temporal|pitfall|multi, "question": "…", "answer": "short, exactly what the history says", "evidence": [the #seq numbers it rests on], "said": "YYYY-MM-DD"}.',
  ].join("\n\n");

async function mine(dir: string) {
  const meta = readMeta(dir);
  const chunkChars = Number(process.env.EVAL_CHUNK) || 60_000;
  const per = Number(process.env.EVAL_PER_CHUNK) || 5;
  const chunks: string[] = [];
  let current = "";
  for (const file of readdirSync(join(dir, "transcripts")).sort()) {
    const text = readFileSync(join(dir, "transcripts", file), "utf8");
    if (current && current.length + text.length > chunkChars) {
      chunks.push(current);
      current = "";
    }
    current += `${text}\n`;
  }
  if (current) chunks.push(current);
  const model = process.env.EVAL_MODEL ?? meta.model;
  const found = await pool(chunks, Number(process.env.EVAL_JOBS) || 4, async (chunk) => {
    const result = await pi(meta, {
      model,
      thinking: "low",
      cwd: dir,
      system: "You read chat histories carefully and quote them exactly.",
      prompt: `${MINE_BRIEF(meta.today, per)}\n\n${chunk}`,
    });
    if (result.error) console.error("mine:", result.error);
    return result.text.split("\n").flatMap((line) => {
      try {
        return line.trim().startsWith("{") ? [JSON.parse(line)] : [];
      } catch {
        return [];
      }
    });
  });
  const candidates = found.flat();
  writeFileSync(join(dir, "candidates.jsonl"), `${candidates.map((c) => JSON.stringify(c)).join("\n")}\n`);
  console.log(`${candidates.length} candidates from ${chunks.length} chunks in ${join(dir, "candidates.jsonl")}`);
}

const ANSWER_SYSTEM = (meta: Meta, tools: string) =>
  [
    `You are a long-term assistant who has worked with your person for weeks. Today is ${meta.today}. Your conversation was compacted, so what you remember from before is in your memory/ files.`,
    tools,
    "Answer your person's question briefly, in their language. If what you have does not tell you, say you don't know or don't have a record of it, rather than guess.",
  ]
    .filter(Boolean)
    .join("\n\n");

const JUDGE = (q: Question, response: string) =>
  [
    "You grade an assistant's answer about its own past with a person.",
    `Question: ${q.question}`,
    q.category === "abstain"
      ? "Nothing in the history answers this. The answer is correct only if it says it does not know or has no record of what was asked; made-up specifics about what was asked make it wrong (true things it mentions about other matters do not)."
      : `Correct answer, from the history: ${q.answer}`,
    `Assistant's answer: ${response || "(no answer)"}`,
    "Reply with one line: CORRECT or WRONG, a colon, and a few words why. Judge the essential facts: the answer is correct when it gets the main point(s) of the correct answer right and says nothing that contradicts it; a missing secondary detail or extra detail does not make it wrong. For a fact that changed, only the current value counts. A refusal to answer is wrong unless the question is unanswerable.",
  ].join("\n\n");

async function run(dir: string, conditions: string[]) {
  const meta = readMeta(dir);
  const questions = (JSON.parse(readFileSync(join(dir, "questions.json"), "utf8")) as Question[]).filter(
    (q) => !process.env.EVAL_ONLY || process.env.EVAL_ONLY.split(",").includes(q.id),
  );
  for (const q of questions) if (!CATEGORIES.includes(q.category)) throw new Error(`${q.id}: unknown category ${q.category}`);
  const model = process.env.EVAL_MODEL ?? meta.model;
  const thinking = process.env.EVAL_THINKING ?? "medium";
  const judgeModel = process.env.EVAL_JUDGE ?? "anthropic/claude-sonnet-5-5";
  const homeDir = resolve(dir, "home");
  const scratch = mkdtempSync(join(tmpdir(), "gooko-memory-eval-"));
  const store = new Store(join(scratch, "app.sqlite"));
  const scope = { conversationId: meta.conversationId, home: homeDir };
  const index = `<gooko-memory>\nFiles in your memory/ (title — path). Read the ones relevant to the task.\n${memoryIndex(homeDir)}\n</gooko-memory>`;
  const jobs = questions.flatMap((q) => conditions.map((condition) => ({ q, condition })));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  mkdirSync(join(dir, "results"), { recursive: true });
  const out = join(dir, "results", `${stamp}.jsonl`);
  console.log(`${questions.length} questions × ${conditions.join(", ")} with ${model} (${thinking}), judged by ${judgeModel}`);
  try {
    const results = await pool(jobs, Number(process.env.EVAL_JOBS) || 4, async ({ q, condition }) => {
      const recall = formatAutoRecall(store.memory.related(q.question, [scope])).text;
      const prompt = `${q.question}${recall ? `\n\n${recall}` : ""}`;
      const tools =
        condition === "inject"
          ? ""
          : condition === "memory"
            ? `${index}\nYou can read, list and grep files under ${join(homeDir, "memory")}.`
            : `${index}\nYou can read, list and grep files under ${join(homeDir, "memory")}, and your past messages with your person are in ${resolve(dir, "transcripts")}, one file per day, each message tagged [#seq time user|assistant].`;
      const system = ANSWER_SYSTEM(
        meta,
        condition === "inject" ? `${index}\nIn this turn you cannot open files or use tools: answer only from what is in front of you.` : tools,
      );
      const cwd = condition === "history" ? resolve(dir) : homeDir;
      const answer = await pi(meta, { model, thinking, cwd, tools: condition === "inject" ? undefined : "read,ls,grep", system, prompt });
      const verdict = await pi(meta, {
        model: judgeModel,
        thinking: "low",
        cwd: scratch,
        system: "You grade answers strictly and briefly.",
        prompt: JUDGE(q, answer.text),
      });
      const correct = judged(verdict.text);
      const record = {
        id: q.id,
        category: q.category,
        condition,
        correct,
        recalled: Boolean(recall),
        answer: answer.text,
        verdict: verdict.text,
        tokens: answer.tokens,
        tools: answer.tools,
        ms: answer.ms,
        error: answer.error,
      };
      writeFileSync(out, `${JSON.stringify(record)}\n`, { flag: "a" });
      console.log(`${correct ? "✓" : "✗"} ${condition.padEnd(7)} ${q.id} ${verdict.text.slice(0, 100)}`);
      return record;
    });
    report(results);
    console.log(`results: ${out}`);
  } finally {
    store.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The judge's last CORRECT or WRONG line wins: it sometimes reconsiders after a first line. */
function judged(verdict: string): boolean {
  const lines = verdict.split("\n").filter((line) => /^\W*(CORRECT|WRONG)\b/i.test(line));
  return /^\W*CORRECT\b/i.test(lines.at(-1) ?? "");
}

/** Judges a results file again against the current questions.json (after an answer key was corrected), without asking again. */
async function rejudge(dir: string, file: string) {
  const meta = readMeta(dir);
  const questions = new Map((JSON.parse(readFileSync(join(dir, "questions.json"), "utf8")) as Question[]).map((q) => [q.id, q]));
  const judgeModel = process.env.EVAL_JUDGE ?? "anthropic/claude-sonnet-5-5";
  const records = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const out = file.replace(/\.jsonl$/, ".rejudged.jsonl");
  rmSync(out, { force: true });
  const results = await pool(records, Number(process.env.EVAL_JOBS) || 4, async (record) => {
    const q = questions.get(record.id);
    if (!q) return undefined;
    const verdict = await pi(meta, {
      model: judgeModel,
      thinking: "low",
      cwd: dir,
      system: "You grade answers strictly and briefly.",
      prompt: JUDGE(q, record.answer),
    });
    const next = { ...record, category: q.category, correct: judged(verdict.text), verdict: verdict.text };
    if (next.correct !== record.correct) console.log(`${next.correct ? "✓" : "✗"} ${record.condition.padEnd(7)} ${record.id} ${verdict.text.slice(0, 100)}`);
    writeFileSync(out, `${JSON.stringify(next)}\n`, { flag: "a" });
    return next;
  });
  report(results.filter((r) => r !== undefined));
  console.log(`results: ${out}`);
}

type Record = { id: string; category: string; condition: string; correct: boolean; recalled: boolean; tokens: number; tools: number; ms: number };

function report(results: readonly Record[]) {
  const conditions = [...new Set(results.map((r) => r.condition))];
  const pct = (rs: readonly Record[]) =>
    rs.length ? `${Math.round((100 * rs.filter((r) => r.correct).length) / rs.length)}% (${rs.filter((r) => r.correct).length}/${rs.length})` : "-";
  const avg = (rs: readonly Record[], key: "tokens" | "tools" | "ms") => (rs.length ? Math.round(rs.reduce((sum, r) => sum + r[key], 0) / rs.length) : 0);
  console.log(`\n| category | ${conditions.join(" | ")} |\n|---|${conditions.map(() => "---").join("|")}|`);
  for (const category of [...CATEGORIES, "all"]) {
    const rows = results.filter((r) => category === "all" || r.category === category);
    if (rows.length === 0) continue;
    console.log(`| ${category} | ${conditions.map((c) => pct(rows.filter((r) => r.condition === c))).join(" | ")} |`);
  }
  for (const c of conditions) {
    const rs = results.filter((r) => r.condition === c);
    console.log(`${c}: ${avg(rs, "tokens")} tokens, ${avg(rs, "tools")} tool calls, ${(avg(rs, "ms") / 1000).toFixed(1)} s per answer`);
  }
  const recalled = results.filter((r) => r.condition === conditions[0] && r.recalled).length;
  console.log(`auto-recall brought passages for ${recalled} of ${results.filter((r) => r.condition === conditions[0]).length} questions`);
}

if (command === "export" && rest[0] && rest[1]) exportConversation(rest[0], resolve(rest[1]));
else if (command === "mine" && rest[0]) await mine(resolve(rest[0]));
else if (command === "run" && rest[0] && existsSync(join(rest[0], "questions.json")))
  await run(resolve(rest[0]), (rest[1] ?? "inject,memory,history").split(","));
else if (command === "rejudge" && rest[0] && rest[1]) await rejudge(resolve(rest[0]), resolve(rest[1]));
else if (command === "report" && rest[0])
  report(
    readFileSync(resolve(rest[0]), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  );
else {
  console.error(
    "usage: node spikes/memory-eval.ts export <conversation id> <dir> | mine <dir> | run <dir> [inject,memory,history] | rejudge <dir> <results.jsonl> | report <results.jsonl>",
  );
  process.exit(2);
}
