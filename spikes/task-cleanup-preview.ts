// What the server's own tidying up (src/tasks/cleanup.ts) would do to
// a Gooko home's data right now, without doing it: which assistant tasks it would finish (nothing moved on them for a
// week) and which sessions it would archive (their pull request merged, or nobody wrote in them for 30 days), each
// with why and when it last moved.
//
//   node spikes/task-cleanup-preview.ts <gooko home>      (point it at a COPY of the data, e.g. a copy of ~/.gooko)
//
// It writes nothing to that home: the database (with its -wal and -shm files) is copied into a temporary folder first,
// and only the copy is opened (opening it may bring its schema up to date; the copy is deleted afterwards). No session
// is taken as running and pull requests are as last seen (the server's saved summaries): a session that runs now is
// listed all the same, though the server would wait for it to stop.

import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadPrSummaries } from "../src/gooko/helpers.ts";
import type { ConversationInfo, ConversationPrSummary } from "../src/protocol.ts";
import { Store } from "../src/store.ts";
import { autoDoneCandidates, cleanupCandidates } from "../src/tasks/cleanup.ts";
import { Tasks } from "../src/tasks/tasks.ts";
import { sessionFactsOf } from "../src/tasks/watch.ts";

const homeArg = process.argv[2];
if (!homeArg) {
  console.error("usage: node spikes/task-cleanup-preview.ts <gooko home>   (a copy of the data, e.g. a copy of ~/.gooko)");
  process.exit(2);
}
const source = join(resolve(homeArg), "server", "app.sqlite");
if (!existsSync(source)) {
  console.error(`no database at ${source}`);
  process.exit(2);
}

const scratch = mkdtempSync(join(tmpdir(), "gooko-cleanup-preview-"));
const copy = join(scratch, "app.sqlite");
for (const suffix of ["", "-wal", "-shm"]) if (existsSync(source + suffix)) copyFileSync(source + suffix, copy + suffix);

const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const daysAgo = (at: number, now: number) => Math.floor((now - at) / 86_400_000);

try {
  const store = new Store(copy);
  const prs = new Map<string, ConversationPrSummary>();
  loadPrSummaries(store, prs);
  const prOf = (sessionId: string) => prs.get(sessionId);
  // Nothing runs in a copy: each session stands where its stored rows say.
  const host = {
    isRunning: () => false,
    conversationInfo: (id: string) => ({ runningJobs: 0, ...(prs.get(id) ? { pr: prs.get(id) } : {}) }) as unknown as ConversationInfo,
  };
  const tasks = new Tasks({ store: store.tasks, facts: (id) => sessionFactsOf(store, host, id) });
  const now = Date.now();

  console.log(`As of ${new Date(now).toISOString()}, in ${resolve(homeArg)} (read from a copy):\n`);
  const done = store.tasks.owners().flatMap((userId) => autoDoneCandidates(store, tasks, userId, prOf, now).map((c) => ({ userId, ...c })));
  console.log(`Tasks the server would finish (an assistant's, quiet or ready, no open pull request, nothing moved for 7 days): ${done.length}`);
  for (const { userId, task, lastMoved } of done) {
    const where = `${task.status.attention}/${task.status.reason}`;
    console.log(`  ${task.id}  ${userId}  ${where.padEnd(16)} last moved ${day(lastMoved)} (${daysAgo(lastMoved, now)} days ago)  ${task.title}`);
  }

  // The sessions of the tasks just listed belong to no open task once they are finished: counted as the server would.
  for (const { task } of done) store.tasks.update(task.id, { doneAt: now, doneBy: "auto" }, task.updatedAt);
  const archived = cleanupCandidates(store, prOf, now);
  console.log(`\nSessions the server would archive (no open task; pull request merged, or 30 days with nobody writing): ${archived.length}`);
  for (const { session, reason, lastActivity } of archived) {
    const why = reason === "merged" ? `PR #${prOf(session.id)?.number ?? "?"} merged` : "30 days silent";
    const task = store.tasks.ofSession(session.id);
    const of = task ? `task ${task.id}${task.doneBy === "auto" && done.some((d) => d.task.id === task.id) ? " (finished above)" : " (finished)"}` : "no task";
    console.log(
      `  ${session.id}  ${session.userId}  ${why.padEnd(16)} last written ${day(lastActivity)} (${daysAgo(lastActivity, now)} days ago)  ${of}  ${session.title}`,
    );
  }
  store.close();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
