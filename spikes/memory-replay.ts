// The memory capture and tidy-up replayed over a stretch of a real conversation's past (docs/memory.md, the evaluation
// section), so that a change to either can be put to the questions of spikes/memory-eval.ts before it touches anyone's
// memory. memory/ is taken as it was at the start (from the home's git), then the conversation's messages from then on
// are walked in time order: a capture runs where the server's would (3 quiet minutes after a person's message, or 10
// of them between turns, at most every 10 minutes), a tidy-up each night from 04:00 once the conversation is idle
// (pruning a file over budget before 09:00) and on a backlog of 30 notes, both with the code of the tree it runs from
// and the same checks before anything is applied. Nothing is written to the home or the database it reads.
//
//   node spikes/memory-replay.ts <eval dir> <from YYYY-MM-DD> <out dir>
//
// <eval dir> is one made by `memory-eval.ts export` (meta.json, questions.json, transcripts/); <out dir> becomes one
// too, with the replayed memory as its home/, for `memory-eval.ts run <out dir>`. The conversation's own writes to
// memory/ in that stretch are not replayed (only what the capture and the tidy-up do), so compare two replays from the
// same start, not a replay with the live memory. Run it from two checkouts to compare their code.
// Env: REPLAY_MODEL (default the conversation's model), REPLAY_UNTIL (YYYY-MM-DD, default the end of the messages),
// REPLAY_LANGUAGE (the language notes are written in, as the person's reply language would give it).

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const { memoryIndex } = await import("../src/assistant.ts");
const capture = await import("../src/memory/capture.ts");
const dream = await import("../src/memory/dream.ts");
const { gookoHome, piEnv } = await import("../src/home.ts");
const { PI_CLI_ENTRY } = await import("../src/pi/rpc.ts");
const { personPiDir } = await import("../src/people.ts");
const notesLib = await import("../src/shared/memory-notes.ts");
const { Store } = await import("../src/store.ts");

const [evalDir, from, outDir] = process.argv.slice(2).map((arg, i) => (i === 1 ? arg : resolve(arg ?? "")));
if (!evalDir || !from || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !outDir || !existsSync(join(evalDir, "meta.json"))) {
  console.error("usage: node spikes/memory-replay.ts <eval dir> <from YYYY-MM-DD> <out dir>");
  process.exit(2);
}

const MIN = 60_000;
const QUIET = 3 * MIN;
const COOLDOWN = 10 * MIN;
const BATCH = 10;
const IDLE = 10 * MIN;
const BACKLOG = 30;
const BACKLOG_GAP = 12 * 60 * MIN;
const NOTES_REL = "memory/conversation-notes.md";
const SEEN_REL = "memory/.notes-seen";

const home = gookoHome();
const meta = JSON.parse(readFileSync(join(evalDir, "meta.json"), "utf8")) as { conversationId: string; userId: string; model: string; timeZone: string };
const model = process.env.REPLAY_MODEL ?? meta.model;
const fromMs = new Date(`${from}T00:00:00`).getTime();
const untilMs = process.env.REPLAY_UNTIL ? new Date(`${process.env.REPLAY_UNTIL}T23:59:59`).getTime() : Number.MAX_SAFE_INTEGER;

const db = new DatabaseSync(join(home.root, "server", "app.sqlite"), { readOnly: true });
const conv = db.prepare("select cwd, title from conversations where id = ?").get(meta.conversationId) as { cwd: string; title: string };
const personName = (db.prepare("select name from users where id = ?").get(meta.userId) as { name?: string } | undefined)?.name?.trim() || undefined;
interface Row {
  readonly seq: number;
  readonly entry: { type?: string; timestamp?: string; message?: { role?: string; stopReason?: string; content?: unknown } };
  readonly origin?: string;
  readonly intent?: string;
  readonly at: number;
}
const rows: Row[] = (
  db
    .prepare("select seq, entry, origin, intent, timestamp_ms from entries where conversation_id = ? and timestamp_ms is not null order by seq")
    .all(meta.conversationId) as { seq: number; entry: string; origin: string | null; intent: string | null; timestamp_ms: number }[]
).map((r) => ({ seq: r.seq, entry: JSON.parse(r.entry), origin: r.origin ?? undefined, intent: r.intent ?? undefined, at: r.timestamp_ms }));
const titles = new Map((db.prepare("select id, title from conversations").all() as { id: string; title: string }[]).map((r) => [r.id, r.title] as const));
db.close();

// memory/ as it was at the start, from the home's git.
rmSync(outDir, { recursive: true, force: true });
const replayHome = join(outDir, "home");
mkdirSync(replayHome, { recursive: true });
const commit = execFileSync("git", ["-C", conv.cwd, "rev-list", "-1", `--before=${new Date(fromMs).toISOString()}`, "HEAD"], { encoding: "utf8" }).trim();
execFileSync("sh", ["-c", `git -C '${conv.cwd}' archive ${commit} memory | tar -x -C '${replayHome}'`]);
for (const file of ["meta.json", "questions.json"]) if (existsSync(join(evalDir, file))) writeFileSync(join(outDir, file), readFileSync(join(evalDir, file)));
symlinkSync(join(evalDir, "transcripts"), join(outDir, "transcripts"));
const logFile = join(outDir, "replay.log");
const log = (line: string) => {
  console.log(line);
  writeFileSync(logFile, `${line}\n`, { flag: "a" });
};
const stamp = (ms: number) => new Date(ms).toLocaleString("sv-SE", { timeZone: meta.timeZone }).slice(0, 16);
log(
  `replay of ${meta.conversationId} from ${from} (memory at ${commit.slice(0, 8)}), ${model}, code: capture related=${typeof capture.relatedMemoryFor === "function"}, dream sources=${typeof dream.noteSources === "function"}`,
);

// The conversation as the store would hold it at a moment: the capture reads it through `entries`.
let now = fromMs;
const visible = () => rows.filter((r) => r.at <= now);
const fakeStore = {
  entries(_id: string, limit = 50, beforeSeq = Number.MAX_SAFE_INTEGER) {
    const seen = visible().filter((r) => r.seq < beforeSeq);
    return seen.slice(-limit);
  },
  entriesAfter(_id: string, afterSeq: number, limit = 50) {
    return visible()
      .filter((r) => r.seq > afterSeq)
      .slice(0, limit);
  },
  commandMetaBatch: () => new Map(),
  conversation(id: string) {
    return titles.has(id) ? { id, title: titles.get(id) } : undefined;
  },
} as unknown as import("../src/store.ts").Store;
const bySeq = new Map(rows.map((r) => [r.seq, r]));
const scratch = mkdtempSync(join(tmpdir(), "gooko-memory-replay-"));
const indexStore = new Store(join(scratch, "app.sqlite"));
const scope = { conversationId: meta.conversationId, home: replayHome };

const guardExtension = join(scratch, "dream-guard.ts");
writeFileSync(
  guardExtension,
  `export { confineToCwd as default } from ${JSON.stringify(join(dirname(fileURLToPath(import.meta.url)), "..", "extensions", "dream-guard.ts"))};\n`,
);

/** One background Pi turn in print mode the way the server's capture and tidy-up run it (its brief appended). */
function pi(options: {
  cwd: string;
  thinking: string;
  brief: string;
  message: string;
  tools?: string;
  timeoutMs: number;
}): Promise<{ text: string; error?: string }> {
  const args = [
    PI_CLI_ENTRY,
    "-p",
    "--no-session",
    "--mode",
    "json",
    "--model",
    model,
    "--thinking",
    options.thinking,
    "--no-extensions",
    "--no-skills",
    "--no-prompt-templates",
    "--no-context-files",
    ...(options.tools ? ["--tools", options.tools, "-e", guardExtension] : ["--no-tools"]),
    "--append-system-prompt",
    options.brief,
    options.message,
  ];
  const env = { ...process.env, ...piEnv(home), PI_CODING_AGENT_DIR: personPiDir(home, meta.userId) };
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
    const timer = setTimeout(() => child.kill("SIGTERM"), options.timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      let text = "";
      for (const line of out.split("\n")) {
        if (!line.startsWith("{")) continue;
        const event = JSON.parse(line);
        if (event.type === "message_end" && event.message?.role === "assistant") {
          const said = (event.message.content ?? []).filter((part: { type: string }) => part.type === "text").map((part: { text: string }) => part.text);
          if (said.length > 0) text = said.join("\n").trim();
        }
      }
      done({ text, error: code === 0 ? undefined : `exit ${code}: ${err.slice(-300)}` });
    });
  });
}

const day = (ms: number) => new Date(ms).toLocaleDateString("en-CA");
const topicChars = () => [...dream.snapshotMemory(replayHome)].filter(([path]) => path !== NOTES_REL).reduce((sum, [, text]) => sum + text.length, 0);

// The capture: the transcript since the watermark, what memory says about it, and the notes it gives.
let watermark = rows.filter((r) => r.at < fromMs).at(-1)?.seq ?? 0;
let lastCapture = 0;
let captures = 0;
let notesAdded = 0;
async function runCapture() {
  const transcript = capture.extractCaptureTranscript(fakeStore, meta.conversationId, watermark);
  if (transcript.personCount === 0 || transcript.messages.length === 0) {
    // As the server does: a stretch with nothing of the person's is passed over, to what follows it.
    if (transcript.more) {
      watermark = transcript.maxSeq;
      await runCapture();
    }
    return;
  }
  lastCapture = now;
  const today = day(now);
  const rendered = capture.formatCaptureTranscript(transcript.messages, conv.title, { personName });
  const related = typeof capture.relatedMemoryFor === "function" ? capture.relatedMemoryFor(indexStore.memory, scope, transcript.messages) : undefined;
  const brief = capture.captureBrief(conv.title, today, process.env.REPLAY_LANGUAGE, personName);
  const message = capture.captureMessage(rendered, dream.pendingNotes(replayHome).all, memoryIndex(replayHome), related);
  const result = await pi({ cwd: replayHome, thinking: "low", brief, message, timeoutMs: 3 * MIN });
  captures += 1;
  if (result.error) {
    log(`${stamp(now)} capture failed: ${result.error}`);
    return;
  }
  const parsed = capture.parseCaptureOutput(result.text, today, capture.shownSeqs(transcript.messages, rendered));
  const added = parsed.rejectedSecret ? 0 : notesLib.saveRemembered(replayHome, parsed.lines, today);
  notesAdded += added;
  const next = capture.captureWatermark(transcript, rendered);
  watermark = next.seq;
  log(`${stamp(now)} capture ${transcript.messages.length} messages → ${added} notes${added ? `\n    ${parsed.lines.join("\n    ")}` : ""}`);
  // The server queues the rest of the stretch at once (CaptureRunner); here it is read right away.
  if (next.more) await runCapture();
}

// The tidy-up: a pass in a copy, checked like the server checks it, then applied.
const ledger: Record<string, { at: number; hash: string }> = {};
let lastDream = 0;
let dreams = 0;
const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
async function runDream(night: boolean) {
  const { all, fresh } = dream.pendingNotes(replayHome);
  const before = dream.snapshotMemory(replayHome);
  const focus = night && new Date(now).getHours() < 9 ? dream.pruneFocus(before, ledger, now) : undefined;
  if (!focus && fresh.length === 0) return;
  lastDream = now;
  dreams += 1;
  const workDir = join(scratch, `work-${dreams}`);
  for (const [path, text] of before) {
    mkdirSync(dirname(join(workDir, path)), { recursive: true });
    writeFileSync(join(workDir, path), text);
  }
  const sources =
    typeof dream.noteSources === "function"
      ? dream.noteSources(fresh, (seq: number) => {
          const row = bySeq.get(seq);
          return row && row.at <= now ? row : undefined;
        })
      : undefined;
  const result = await pi({
    cwd: workDir,
    thinking: focus ? "high" : "low",
    brief: dream.dreamBrief(conv.title, day(now)),
    message: dream.dreamMessage(workDir, all, fresh, undefined, focus, sources),
    tools: "read,edit,write,ls",
    timeoutMs: (focus ? 30 : 15) * MIN,
  });
  const charsBefore = topicChars();
  const after = dream.snapshotMemory(workDir);
  const notes = dream.takenNotes(before.get(NOTES_REL), after.get(NOTES_REL));
  const problem = result.error ? { en: result.error } : (dream.checkDream(before, after) ?? ("en" in notes ? notes : undefined));
  if (problem || "en" in notes) {
    log(`${stamp(now)} dream ${night ? "night" : "backlog"} NOT applied: ${(problem ?? (notes as { en: string })).en}`);
    if (focus) ledger[focus.path] = { at: now, hash: "" };
    rmSync(workDir, { recursive: true, force: true });
    return;
  }
  for (const [path, text] of after) {
    if (path === NOTES_REL || before.get(path) === text) continue;
    mkdirSync(dirname(join(replayHome, path)), { recursive: true });
    writeFileSync(join(replayHome, path), text);
  }
  writeFileSync(join(replayHome, NOTES_REL), dream.removeNotes(before.get(NOTES_REL) ?? "", notes.taken));
  const seen = notesLib.readSeen(replayHome);
  for (const line of all) seen.add(notesLib.noteKey(line));
  writeFileSync(join(replayHome, SEEN_REL), `${[...seen].join("\n")}\n`);
  if (focus) {
    const text = after.get(focus.path) ?? "";
    ledger[focus.path] = { at: now, hash: text === before.get(focus.path) ? hash(text) : "" };
  }
  rmSync(workDir, { recursive: true, force: true });
  log(
    `${stamp(now)} dream ${night ? "night" : "backlog"}${focus ? ` (prune ${focus.path})` : ""}: ${notes.taken.size} notes, topic files ${charsBefore} → ${topicChars()} chars — ${result.text.split("\n").find(Boolean)?.slice(0, 200) ?? ""}`,
  );
}

// Walk the messages; in each gap between two, run what the server would have run in it.
const isPerson = (r: Row) => r.entry.type === "message" && r.entry.message?.role === "user" && (!r.origin || r.origin === "owner") && r.intent !== "handover";
const isTurnEnd = (r: Row) => r.entry.type === "message" && r.entry.message?.role === "assistant" && r.entry.message.stopReason === "stop";
const personSince = () => rows.filter((r) => r.seq > watermark && r.at <= now && isPerson(r)).length;
const nightOf = (ms: number) => {
  const night = new Date(ms);
  night.setHours(4, 0, 0, 0);
  return night.getTime();
};
const walk = rows.filter((r) => r.at >= fromMs && r.at <= untilMs);
// The stretch before the first message starts at midnight, quiet since the day before.
for (let i = -1; i < walk.length; i++) {
  const row = walk[i] ?? { seq: watermark, entry: {}, at: fromMs - IDLE };
  const next = walk[i + 1]?.at ?? Math.min(Date.now(), untilMs);
  now = Math.max(row.at, fromMs);
  if (isTurnEnd(row) && personSince() >= BATCH && now - lastCapture >= COOLDOWN) await runCapture();
  // A quiet stretch: the capture after 3 minutes (once the cooldown is over), the tidy-up once idle 10 minutes.
  const quietAt = Math.max(row.at + QUIET, lastCapture + COOLDOWN);
  if (quietAt < next && personSince() > 0) {
    now = quietAt;
    await runCapture();
  }
  for (let night = nightOf(row.at); night <= next; night += 24 * 60 * MIN) {
    const at = Math.max(night, row.at + IDLE);
    if (night < fromMs || at >= next || lastDream >= night) continue;
    now = at;
    await runDream(true);
  }
  const idleAt = row.at + IDLE;
  if (idleAt < next && dream.pendingNotes(replayHome).fresh.length >= BACKLOG && idleAt - lastDream >= BACKLOG_GAP) {
    now = idleAt;
    await runDream(false);
  }
}
indexStore.close();
rmSync(scratch, { recursive: true, force: true });
log(
  `done: ${captures} captures, ${notesAdded} notes, ${dreams} tidy-ups; topic files ${topicChars()} chars, ${dream.pendingNotes(replayHome).all.length} notes left`,
);
