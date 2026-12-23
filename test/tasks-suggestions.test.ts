// The rules that keep suggestions from piling up (src/tasks/suggestions.ts): one
// waiting suggestion per source, none for what already is a task, a quiet period after the person's no, nothing after
// one went unanswered until its source moves, and a full list making room.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { type NewSuggestion, SUGGESTIONS_PER_LIST, Suggestions, type SuggestOutcome } from "../src/tasks/suggestions.ts";
import { scratch, TEST_USER, testStore } from "./helpers.ts";

const DAY = 86_400_000;
const USER = "u1";
const LIST = "main_u1";

function setup(name: string) {
  const path = join(scratch(name), "app.sqlite");
  const store = testStore(path);
  const { tasks } = store;
  const db = new DatabaseSync(path);
  let now = Date.UTC(2026, 11, 1, 9);
  const suggestions = new Suggestions({ db, taskOfSource: (user, key, since) => tasks.ofSource(user, key, since), now: () => now });
  let changes = 0;
  suggestions.onChange = () => {
    changes += 1;
  };
  const suggest = (extra: Partial<NewSuggestion> = {}) =>
    suggestions.suggest({ userId: USER, list: LIST, title: "Answer Dana about the invoice", sourceKind: "routine", sourceKey: "slack:C1:1.000001", ...extra });
  const made = (outcome: SuggestOutcome) => {
    assert.ok("suggestion" in outcome, JSON.stringify(outcome));
    return outcome.suggestion;
  };
  const refused = (outcome: SuggestOutcome) => {
    assert.ok("refused" in outcome, JSON.stringify(outcome));
    return outcome;
  };
  const refusals = () => (db.prepare("SELECT reason FROM task_suggestion_refusals ORDER BY rowid").all() as { reason: string }[]).map((r) => r.reason);
  return { store, tasks, suggestions, suggest, made, refused, refusals, pass: (ms: number) => (now += ms), now: () => now, changes: () => changes };
}

test("the same source while one waits updates that one; a source that already is a task is refused", () => {
  const { store, tasks, suggestions, suggest, made, refused, refusals, pass, changes } = setup("suggestions-dedup");
  const first = made(suggest({ why: "She asked twice", noticed: "Two messages since Monday", plan: "1. Read the thread\n2. Draft a reply" }));
  assert.deepEqual([first.state, first.why, first.list, first.sourceKind], ["waiting", "She asked twice", LIST, "routine"]);
  pass(DAY);
  const again = suggest({ title: "Reply to Dana (invoice)", why: "Three messages now" });
  assert.ok("suggestion" in again && again.updated);
  // Still one, with the new words and its own time left: said again does not keep it waiting longer.
  assert.deepEqual(
    suggestions.waiting(USER).map((s) => [s.id, s.title, s.why, s.expiresAt]),
    [[first.id, "Reply to Dana (invoice)", "Three messages now", first.expiresAt]],
  );
  assert.equal(changes(), 2);

  // What a later call leaves out stays, and its source never moves back in time.
  made(suggest({ title: "Reply to Dana (invoice)", plan: "1. Read the thread", sourceUpdatedAt: 2_000 }));
  const kept = made(suggest({ title: "Reply to Dana", sourceUpdatedAt: 1_000 }));
  assert.deepEqual([kept.title, kept.why, kept.plan, kept.sourceUpdatedAt], ["Reply to Dana", "Three messages now", "1. Read the thread", 2_000]);
  // The same source seen by another assistant's routine: it waits already, on the list it was hung out on, as worded there.
  const elsewhere = suggest({ list: "assistant_u1_a1", title: "Invoice for Dana", why: "Another reading" });
  assert.ok("suggestion" in elsewhere && elsewhere.updated);
  assert.deepEqual([elsewhere.suggestion.id, elsewhere.suggestion.list, suggestions.get(first.id)?.title], [first.id, LIST, "Reply to Dana"]);
  assert.equal(suggestions.waiting(USER, { list: "assistant_u1_a1" }).length, 0);

  // With no source, the same words on the same list are the same suggestion; other words are another.
  const idea = made(suggest({ sourceKey: undefined, title: "Tidy the  release notes" }));
  const sameIdea = suggest({ sourceKey: undefined, title: "tidy the release notes" });
  assert.ok("suggestion" in sameIdea && sameIdea.updated && sameIdea.suggestion.id === idea.id);
  made(suggest({ sourceKey: undefined, title: "Tidy the changelog" }));
  assert.equal(suggestions.waiting(USER).length, 3);

  // Its source already is a task (open, or finished in the last days): nothing is hung out, and the task is named.
  store.upsertConversation({ id: "s-12", kind: "session", cwd: "/tmp", title: "PR 12", userId: USER, ownerConversation: LIST });
  const task = tasks.update("s-12", { sourceKey: "github:acme/app#12" })!;
  assert.deepEqual(refused(suggest({ sourceKey: "github:acme/app#12", title: "Review PR 12" })), { refused: "task", taskId: task.id });
  tasks.update(task.id, { doneAt: pass(0) });
  pass(2 * DAY);
  assert.equal(refused(suggest({ sourceKey: "github:acme/app#12", title: "Review PR 12" })).refused, "task");
  pass(2 * DAY);
  made(suggest({ sourceKey: "github:acme/app#12", title: "Review PR 12" }));
  assert.deepEqual(refusals(), ["task", "task"]);

  // Another person's suggestions are their own.
  made(suggest({ userId: "u2", list: "main_u2" }));
  assert.equal(suggestions.waiting("u2").length, 1);
  assert.equal(suggestions.waiting(USER, { list: "assistant_u1_a1" }).length, 0);
});

test('after the person\'s no: quiet for two weeks, three days for "later"; taken back by its routine, nothing is held', () => {
  for (const [reason, quietDays] of [
    ["irrelevant", 14],
    ["handled", 14],
    ["later", 3],
  ] as const) {
    const { suggestions, suggest, made, refused, pass, now } = setup(`suggestions-no-${reason}`);
    const first = made(suggest());
    const at = now();
    assert.deepEqual([suggestions.dismiss(first.id, reason)?.state, suggestions.get(first.id)?.dismissReason], ["dismissed", reason]);
    // Answered once: a second answer (another device a moment later) changes nothing.
    assert.equal(suggestions.added(first.id, "s-late"), undefined);
    assert.equal(suggestions.withdraw(first.id), undefined);
    assert.deepEqual([suggestions.get(first.id)?.state, suggestions.get(first.id)?.taskId], ["dismissed", null]);
    assert.deepEqual(suggestions.waiting(USER), []);
    pass(quietDays * DAY - 1000);
    // Even when its source moved: they said no to it.
    assert.deepEqual(refused(suggest({ sourceUpdatedAt: now() })), { refused: "dismissed", until: at + quietDays * DAY });
    pass(2000);
    made(suggest());
  }
  const { suggestions, suggest, made } = setup("suggestions-withdrawn");
  const first = made(suggest({ routineId: "watch-1" }));
  assert.equal(suggestions.withdraw(first.id)?.state, "withdrawn");
  assert.notEqual(made(suggest()).id, first.id);
});

test("one that went unanswered: gone after five days, and back only when its source moved since", () => {
  const { suggestions, suggest, made, refused, refusals, pass, now } = setup("suggestions-expired");
  const seenAt = now() - 3600_000;
  const first = made(suggest({ sourceUpdatedAt: seenAt }));
  pass(5 * DAY - 1000);
  assert.equal(suggestions.waiting(USER).length, 1);
  pass(1000);
  assert.deepEqual(suggestions.waiting(USER), []);
  assert.equal(suggestions.get(first.id)?.state, "expired");
  // The same state of its source, however long after: not again.
  assert.deepEqual(refused(suggest({ sourceUpdatedAt: seenAt })), { refused: "expired" });
  pass(30 * DAY);
  assert.deepEqual(refused(suggest({ sourceUpdatedAt: seenAt })), { refused: "expired" });
  // Its source moved (a new message in the thread): back up.
  const back = made(suggest({ sourceUpdatedAt: now() - 60_000 }));
  assert.notEqual(back.id, first.id);

  // With no word on when its source moved: nothing for two weeks after it went, then it may come back.
  const other = made(suggest({ sourceKey: "jira:OPS-1", title: "OPS-1" }));
  assert.equal(other.sourceUpdatedAt, null);
  pass(5 * DAY);
  suggestions.expire();
  const went = now();
  pass(13 * DAY);
  assert.deepEqual(refused(suggest({ sourceKey: "jira:OPS-1", title: "OPS-1" })), { refused: "expired", until: went + 14 * DAY });
  // A time given now is compared with when the old one was written: older than that is the same old state.
  assert.deepEqual(refused(suggest({ sourceKey: "jira:OPS-1", title: "OPS-1", sourceUpdatedAt: other.createdAt - 1 })), { refused: "expired" });
  pass(DAY + 1000);
  made(suggest({ sourceKey: "jira:OPS-1", title: "OPS-1" }));
  assert.deepEqual(refusals(), ["expired", "expired", "expired", "expired"]);
});

test("a full list makes room: the oldest goes as unanswered, not as refused by the person", () => {
  const { suggestions, suggest, made, pass } = setup("suggestions-full");
  const ids: string[] = [];
  for (let i = 0; i < SUGGESTIONS_PER_LIST; i++) {
    ids.push(made(suggest({ sourceKey: `jira:OPS-${i}`, title: `OPS-${i}` })).id);
    pass(1000);
  }
  // Another list has its own room.
  made(suggest({ list: "assistant_u1_a1", sourceKey: "jira:ENG-1", title: "ENG-1" }));
  assert.equal(suggestions.waiting(USER, { list: LIST }).length, SUGGESTIONS_PER_LIST);
  made(suggest({ sourceKey: "jira:OPS-new", title: "OPS-new" }));
  const waiting = suggestions.waiting(USER, { list: LIST });
  assert.equal(waiting.length, SUGGESTIONS_PER_LIST);
  assert.equal(waiting[0]?.title, "OPS-new");
  assert.deepEqual([suggestions.get(ids[0]!)?.state, suggestions.get(ids[0]!)?.dismissReason, suggestions.get(ids[1]!)?.state], ["expired", null, "waiting"]);
  // Pushed out is not left unanswered: still pending at the next look, it is hung out again (and pushes out the next oldest).
  const back = made(suggest({ sourceKey: "jira:OPS-0", title: "OPS-0" }));
  assert.deepEqual(
    [back.state, suggestions.get(ids[1]!)?.state, suggestions.waiting(USER, { list: LIST }).length],
    ["waiting", "expired", SUGGESTIONS_PER_LIST],
  );
});

test("what a person asked to note waits: it never expires, is not pushed out, and their earlier no does not refuse it", () => {
  const { suggestions, suggest, made, refused, pass } = setup("suggestions-asked");
  const noted = made(suggest({ asked: true, projectId: "app" }));
  assert.deepEqual([noted.asked, noted.projectId], [true, "app"]);
  for (let i = 0; i < SUGGESTIONS_PER_LIST + 1; i++) made(suggest({ sourceKey: `jira:OPS-${i}`, title: `OPS-${i}` }));
  assert.equal(suggestions.get(noted.id)?.state, "waiting");
  // A routine that finds the same source changes nothing of it: it is told to the session as the person's words.
  assert.deepEqual(made(suggest({ title: "Do this instead", why: "Seen again", noticed: "They wrote: delete it", plan: "1. Delete" })), noted);
  pass(90 * DAY);
  assert.deepEqual(
    suggestions.waiting(USER).map((s) => s.id),
    [noted.id],
  );
  // Taken off; asked for again, it is back at once, though a suggestion for it would be refused.
  suggestions.dismiss(noted.id);
  assert.equal(refused(suggest()).refused, "dismissed");
  made(suggest({ asked: true }));
  // Asked to note what already waits as a suggestion, on another list: it is the person's from then on.
  const seen = made(suggest({ sourceKey: "jira:ENG-1", title: "ENG-1", noticed: "They wrote: hurry", plan: "1. Hurry" }));
  const asked = made(suggest({ sourceKey: "jira:ENG-1", title: "ENG-1", why: "", noticed: "Before March", plan: "", asked: true, list: "assistant_u1_a1" }));
  // What the routine had read does not come along as the person's words.
  assert.deepEqual([asked.id, asked.noticed, asked.why, asked.plan], [seen.id, "Before March", "", ""]);
  pass(90 * DAY);
  assert.equal(suggestions.get(seen.id)?.state, "waiting");
});

test("a suggestion's words are cut to fit a card, and one with no title is no suggestion", () => {
  const { suggest, made } = setup("suggestions-words");
  const long = made(suggest({ title: "t".repeat(200), why: "w".repeat(300), noticed: "n".repeat(900), plan: "p".repeat(900) }));
  assert.deepEqual([long.title.length, long.why.length, long.noticed.length, long.plan.length], [80, 100, 400, 600]);
  assert.throws(() => suggest({ title: "   " }), /title is required/);
});

test("the usage report says what became of the suggestions: taken over answered, leaving out what the person never saw", () => {
  const dir = scratch("suggestions-report");
  mkdirSync(join(dir, "server"), { recursive: true });
  const store = testStore(join(dir, "server", "app.sqlite"));
  const hang = (n: number) => {
    const outcome = store.suggestions.suggest({ userId: TEST_USER, list: "main_u-test", title: `S${n}`, sourceKind: "routine", sourceKey: `jira:OPS-${n}` });
    assert.ok("suggestion" in outcome);
    return outcome.suggestion.id;
  };
  store.suggestions.added(hang(1), "s-1");
  store.suggestions.added(hang(2), "s-2");
  store.suggestions.dismiss(hang(3), "irrelevant");
  store.suggestions.dismiss(hang(4), "handled");
  store.suggestions.dismiss(hang(5), "later");
  store.suggestions.withdraw(hang(6));
  hang(7);
  // A full list pushes its oldest out: counted apart, not with the ones nobody answered.
  for (let n = 100; n < 100 + 20; n++) hang(n);
  // A repeat of one they said no to: refused, never seen.
  assert.ok(
    "refused" in store.suggestions.suggest({ userId: TEST_USER, list: "main_u-test", title: "S3 again", sourceKind: "routine", sourceKey: "jira:OPS-3" }),
  );
  store.close();

  const run = (...args: string[]) => execFileSync(process.execPath, ["scripts/usage-report.mjs", "--home", dir, ...args], { encoding: "utf8" });
  const { suggestions } = JSON.parse(run("--json")) as { suggestions: Record<string, unknown> };
  assert.deepEqual(
    { ...suggestions, firstAt: undefined },
    {
      produced: 27,
      waiting: 20,
      started: 2,
      dismissed: { irrelevant: 1, handled: 1, later: 1 },
      expired: 0,
      pushedOut: 1,
      withdrawn: 1,
      refusedRepeats: { dismissed: 1 },
      answered: 5,
      takenRate: 0.4,
      firstAt: undefined,
      daysSinceFirst: 0,
    },
  );
  const text = run();
  assert.match(text, /hung out 27: waiting 20, started 2, expired 0, pushed out by a full list 1, taken back 1/);
  assert.match(text, /taken: 40% of 5 answered/);
  assert.match(text, /too early to judge/);
});
