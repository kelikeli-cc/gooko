// Follow-ups: a routine of kind `watch` is checked from its first
// time on with growing gaps, ends when a run tells its person something or its last day passes, and a routine may
// cap how many notes a day it sends.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import type { ScheduleInfo } from "../src/protocol.ts";
import { BUILTIN_SCHEDULES } from "../src/routines/builtins.ts";
import { heldNotesPath, holdNote, pruneHeldNotes, takeHeldNotes } from "../src/routines/held.ts";
import { saveRoutineSchedule } from "../src/routines/run.ts";
import { nextWatchCheck, RoutineScheduler, upcomingRuns, validateScheduleInput, WATCH_DEFAULT_DAYS } from "../src/routines/scheduler.ts";
import type { Store } from "../src/store.ts";
import { TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

const DAY = 24 * 3600_000;
const HOUR = 3600_000;

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "gooko-follow-ups-"));
  return { dir, store: testStore(join(dir, "app.sqlite")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** A follow-up whose first check was `sinceFirst` ago and is due now, with `left` until its last day. */
function dueWatch(store: Store, id: string, sinceFirst: number, left: number): void {
  const now = Date.now();
  const spec = validateScheduleInput({
    userId: TEST_USER,
    id,
    name: id,
    kind: "watch",
    runAt: now + HOUR,
    untilAt: now + HOUR + left,
    prompt: "is it out yet?",
  });
  store.upsertSchedule({ ...spec, runAt: now - sinceFirst, untilAt: now + left, nextRunAt: now - 1000 });
}

test("a follow-up needs a first check, lasts two weeks unless told, and speaks only when it has something", () => {
  const now = Date.UTC(2026, 11, 11, 4);
  const spec = validateScheduleInput({ userId: TEST_USER, name: "Podcast", kind: "watch", runAt: now + DAY, prompt: "look", delivery: "conversation" }, now);
  assert.equal(spec.nextRunAt, now + DAY);
  assert.equal(spec.untilAt, now + DAY + WATCH_DEFAULT_DAYS * DAY);
  assert.equal(spec.delivery, "findings", "what ends it is the note it sends");
  // Its first check has come already (saved late): it looks at once.
  assert.equal(validateScheduleInput({ userId: TEST_USER, name: "Mail", kind: "watch", runAt: now - HOUR, prompt: "look" }, now).nextRunAt, now);
  assert.throws(() => validateScheduleInput({ userId: TEST_USER, name: "x", kind: "watch", prompt: "look" }, now), zhError(/第一次检查的时间/));
  assert.throws(
    () => validateScheduleInput({ userId: TEST_USER, name: "x", kind: "watch", runAt: now + DAY, untilAt: now, prompt: "look" }, now),
    zhError(/不能早于第一次检查/),
  );
  assert.throws(
    () => validateScheduleInput({ userId: TEST_USER, name: "x", kind: "watch", runAt: now + DAY, untilAt: now + 62 * DAY, prompt: "look" }, now),
    zhError(/最长 60 天/),
  );
  assert.throws(
    () => validateScheduleInput({ userId: TEST_USER, name: "x", kind: "watch", runAt: now - 20 * DAY, untilAt: now - DAY, prompt: "look" }, now),
    zhError(/已过截止时间/),
  );
});

test("a follow-up that found nothing looks again after as long as it has been looking, a day at least and three at most", () => {
  const first = Date.UTC(2026, 11, 1, 1);
  const watch = { runAt: first, untilAt: first + 14 * DAY };
  const days: number[] = [];
  for (let at: number | null = first; at !== null; at = nextWatchCheck(watch, at)) days.push((at - first) / DAY);
  assert.deepEqual(days, [0, 1, 2, 4, 7, 10, 13]);
  assert.equal(nextWatchCheck(watch, first + 13 * DAY), null, "the next one would be past its last day");
});

test("a follow-up ends when a run tells its person, and says so once when its last day passes with nothing", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const expired: string[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) =>
        schedule.id === "found" ? { status: "notified", summary: "it is out", notified: true } : { status: "ok", summary: "not yet", notified: false },
      onWatchExpired: (schedule) => expired.push(schedule.id),
    });
    dueWatch(store, "young", HOUR, 10 * DAY);
    dueWatch(store, "old", 5 * DAY, 10 * DAY);
    dueWatch(store, "last", 5 * DAY, 12 * HOUR);
    dueWatch(store, "found", HOUR, 10 * DAY);
    const before = Date.now();
    await scheduler.tick();
    const after = Date.now();
    const next = (id: string) => store.getSchedule(id)!.nextRunAt;
    const between = (value: number | null, gap: number) => value !== null && value >= before + gap && value <= after + gap;

    assert.ok(between(next("young"), DAY), "a day after a check on its first day");
    assert.equal(store.getSchedule("young")!.enabled, true);
    assert.deepEqual(upcomingRuns(store.getSchedule("young")!), [next("young")]);
    assert.ok(between(next("old"), 3 * DAY), "three days once it has looked for longer");

    assert.equal(store.getSchedule("last")!.enabled, false, "its next check would be past its last day");
    assert.equal(next("last"), null);
    assert.equal(store.getSchedule("found")!.enabled, false, "it told its person: done");
    assert.equal(next("found"), null);
    assert.deepEqual(expired, ["last"]);

    // Started by hand, a check that tells its person ends it too; one that finds nothing leaves its schedule alone.
    dueWatch(store, "by-hand", HOUR, 10 * DAY);
    store.upsertSchedule({ ...store.getSchedule("by-hand")!, nextRunAt: Date.now() + DAY });
    const kept = next("by-hand");
    await scheduler.runNow("by-hand");
    assert.equal(next("by-hand"), kept);
    dueWatch(store, "found", HOUR, 10 * DAY);
    store.upsertSchedule({ ...store.getSchedule("found")!, nextRunAt: Date.now() + DAY });
    await scheduler.runNow("found");
    assert.equal(store.getSchedule("found")!.enabled, false);
    assert.deepEqual(expired, ["last"]);
    await scheduler.stop();
  } finally {
    cleanup();
  }
});

test("a follow-up's result is handed on with what it found (to be written on its task), whether it ran on time or by hand", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const results: [string, string][] = [];
    const expired: string[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) =>
        schedule.id.startsWith("found")
          ? { status: "notified", summary: "Dana replied — the numbers are in", notified: true }
          : { status: "ok", summary: "not yet", notified: false },
      onWatchExpired: (schedule) => expired.push(schedule.id),
      onWatchResult: (schedule, summary) => results.push([schedule.id, summary]),
    });
    dueWatch(store, "found", HOUR, 10 * DAY);
    dueWatch(store, "nothing", HOUR, 10 * DAY);
    dueWatch(store, "last", 5 * DAY, 12 * HOUR);
    await scheduler.tick();
    assert.deepEqual(results, [["found", "Dana replied — the numbers are in"]]);
    assert.deepEqual(expired, ["last"]);
    dueWatch(store, "found-by-hand", HOUR, 10 * DAY);
    await scheduler.runNow("found-by-hand");
    assert.deepEqual(results.at(-1), ["found-by-hand", "Dana replied — the numbers are in"]);
    await scheduler.stop();
  } finally {
    cleanup();
  }
});

test("saving a follow-up again keeps its next check and its last day; turning it back on looks at once", () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const home = testHome(dir);
    const ctx = { home, store, project: () => assert.fail("no project") } as unknown as Parameters<typeof saveRoutineSchedule>[0];
    const now = Date.now();
    const made = saveRoutineSchedule(ctx, { userId: TEST_USER, name: "Review", kind: "watch", runAt: now + DAY, untilAt: now + 5 * DAY, prompt: "look" });
    // It has looked twice since; its third check is two days out.
    store.upsertSchedule({ ...made, runAt: now - 2 * DAY, untilAt: now + 5 * DAY, nextRunAt: now + 2 * DAY });
    const edited = saveRoutineSchedule(ctx, {
      userId: TEST_USER,
      id: made.id,
      name: "Review of #42",
      kind: "watch",
      runAt: now - 2 * DAY,
      prompt: "look closer",
    });
    assert.equal(edited.nextRunAt, now + 2 * DAY);
    assert.equal(edited.untilAt, now + 5 * DAY);
    store.upsertSchedule({ ...edited, enabled: false, nextRunAt: null });
    const back = saveRoutineSchedule(ctx, { ...edited, enabled: true });
    assert.ok(back.nextRunAt !== null && back.nextRunAt <= Date.now(), "its first check has long come");
  } finally {
    cleanup();
  }
});

test("a routine that reached its notes for the day keeps the next one to itself", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    const home = testHome(dir);
    const schedule: ScheduleInfo = {
      ...validateScheduleInput({ userId: TEST_USER, id: "check", name: "Daytime check", kind: "cron", cronExpr: "0 * * * *", prompt: "p", notifyLimit: 2 }),
      lastRunAt: null,
      createdAt: 0,
      updatedAt: 0,
    };
    store.upsertSchedule(schedule);
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    store.upsertConversation({ id: "run-1", kind: "run", cwd: dir, title: "Daytime check", userId: TEST_USER, ownerConversation: TEST_MAIN });
    const notes: string[] = [];
    const ctx = {
      home,
      store,
      host: { listChanged: () => undefined },
      activeRuns: new Map([["run-1", { schedule, notified: false, deadline: Date.now() + 60_000 }]]),
      routineTargetConversation: () => TEST_MAIN,
      noteTo: (_target: string, _subject: string, text: string) => notes.push(text),
    } as unknown as Parameters<typeof handleGookoDialog>[0];
    const notify = () => handleGookoDialog(ctx, store.conversation("run-1")!, "notify_owner", { title: "Sam is waiting", body: "In #design since 10:00." });
    const finished = (notified: boolean, startedAt = Date.now()) => {
      const id = store.insertScheduleRun("check", startedAt, {});
      store.finishScheduleRun(id, { finishedAt: startedAt + 1000, status: notified ? "notified" : "ok", summary: "s", notified });
    };

    finished(true, Date.now() - 2 * DAY);
    finished(false);
    finished(true);
    assert.equal(((await notify()) as { notified?: boolean }).notified, true, "one sent today, another the day before yesterday");
    finished(true);
    const refused = (await notify()) as { notified?: boolean; note?: string };
    assert.equal(refused.notified, false);
    assert.match(refused.note ?? "", /sent its 2 note\(s\) for today/);
    assert.equal(notes.length, 1);
    // What was not sent waits for the morning brief, one line a note, and not for ever.
    const held = heldNotesPath(home, TEST_USER);
    assert.match(readFileSync(held, "utf8"), /^- \d{4}-\d\d-\d\d \d\d:\d\d \[Daytime check\] Sam is waiting: In #design since 10:00\.\n$/);
    holdNote(home, TEST_USER, { routine: "Daytime check", title: "Old", body: "x" }, Date.now() - 3 * DAY);
    holdNote(home, TEST_USER, { routine: "Daytime check", title: "CI", body: "red\non main" });
    const lines = readFileSync(held, "utf8").split("\n").filter(Boolean);
    assert.equal(lines.length, 2, "the note from three days ago is past keeping");
    assert.match(lines[1]!, /\] CI: red on main$/);
    // The brief takes them as it starts: one held while it runs waits for the next brief.
    const taken = takeHeldNotes(home, TEST_USER, join(home.root, "run-brief"));
    assert.match(readFileSync(taken, "utf8"), /\] CI: red on main\n$/);
    assert.equal(existsSync(held), false);
    holdNote(home, TEST_USER, { routine: "Daytime check", title: "Later", body: "y" });
    assert.equal(readFileSync(held, "utf8").split("\n").filter(Boolean).length, 1);
    takeHeldNotes(home, TEST_USER, join(home.root, "run-brief"));
    assert.match(readFileSync(taken, "utf8"), /\] CI: red on main\n$/, "the same brief, restarted, takes nothing more");
    pruneHeldNotes(home, TEST_USER, Date.now() + 3 * DAY);
    assert.equal(readFileSync(held, "utf8"), "");
    assert.throws(
      () => validateScheduleInput({ userId: TEST_USER, name: "x", kind: "manual", prompt: "p", notifyLimit: 50 }),
      zhError(/每天通知上限需为 1 到 20/),
    );
  } finally {
    cleanup();
  }
});

test("the built-in routines for the day are off until their person turns them on, and capped", () => {
  const brief = BUILTIN_SCHEDULES.find((tpl) => tpl.id === "morning-brief")!;
  const check = BUILTIN_SCHEDULES.find((tpl) => tpl.id === "daytime-check")!;
  assert.equal(validateScheduleInput({ ...brief, name: brief.name.en, description: brief.description.en, userId: TEST_USER }).notifyLimit, 1);
  const validated = validateScheduleInput({ ...check, name: check.name.en, description: check.description.en, userId: TEST_USER });
  assert.equal(validated.notifyLimit, 2);
  assert.equal(validated.delivery, "findings");
  assert.equal(upcomingRuns({ ...validated, lastRunAt: null, createdAt: 0, updatedAt: 0 }, 3, Date.UTC(2026, 11, 11, 0)).length, 3);
});

test("a person's scheduled tasks on hold: repeating ones let their slots pass, one-time ones and follow-ups wait", async () => {
  const { dir, store, cleanup } = tempStore();
  try {
    let paused = true;
    const ran: string[] = [];
    const scheduler = new RoutineScheduler(store, {
      precheckEnv: async () => ({ cwd: dir, env: process.env }),
      executeRun: async (schedule) => {
        ran.push(schedule.id);
        return { status: "ok", summary: "done", notified: false };
      },
      isPaused: (userId) => paused && userId === TEST_USER,
    });
    const due = Date.now() - 60_000;
    store.upsertSchedule({
      ...validateScheduleInput({ userId: TEST_USER, id: "hourly", name: "hourly", kind: "cron", cronExpr: "0 * * * *", prompt: "p" }),
      nextRunAt: due,
    });
    store.upsertSchedule({
      ...validateScheduleInput({ userId: TEST_USER, id: "reminder", name: "reminder", kind: "once", runAt: Date.now() + HOUR, prompt: "p" }),
      runAt: due,
      nextRunAt: due,
    });
    dueWatch(store, "watching", HOUR, 10 * DAY);

    await scheduler.tick();
    assert.deepEqual(ran, []);
    assert.ok(store.getSchedule("hourly")!.nextRunAt! > Date.now(), "the missed slot is not kept for later");
    assert.equal(store.getSchedule("reminder")!.nextRunAt, due);
    assert.equal(store.listScheduleRuns("hourly").length, 0);
    // Started by hand, a task still runs.
    await scheduler.runNow("hourly");
    assert.deepEqual(ran, ["hourly"]);

    paused = false;
    await scheduler.tick();
    assert.deepEqual(ran.sort(), ["hourly", "reminder", "watching"]);
    await scheduler.stop();
  } finally {
    cleanup();
  }
});
