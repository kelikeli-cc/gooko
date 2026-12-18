import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandActor } from "../src/conversations.ts";
import { evaluateSessionSettlement, formatActorLabel, formatNotes, formatSettledOutcome, MAIN, MAX_CONSECUTIVE_ERROR_WAKES } from "../src/gooko/helpers.ts";
import type { NoteRow } from "../src/store.ts";

const OWNER: CommandActor = { kind: "owner" };
const MAIN_ASST: CommandActor = { kind: "assistant", conversationId: MAIN };
const SYS_MAIN: CommandActor = { kind: "system", ownerConversation: MAIN };

test("delegated first turn wakes once and auto-disarms followUp lease", () => {
  const decision = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [SYS_MAIN],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  assert.equal(decision.wake, true);
  assert.equal(decision.urgent, false);
  assert.equal(decision.notePriority, "action");
  assert.equal(decision.nextFollowUp, false);
  assert.equal(decision.reason, "delegated_complete");
  assert.equal(decision.resetErrorBreaker, true);
});

test("owner freeform turn never wakes delegator, releases lease, and unblocks siblings", () => {
  const afterDisarm = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: false,
    actors: [OWNER],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  assert.equal(afterDisarm.wake, false);
  assert.equal(afterDisarm.notePriority, "info");
  assert.equal(afterDisarm.nextFollowUp, false);
  assert.equal(afterDisarm.unblockSiblings, false);
  assert.equal(afterDisarm.reason, "owner_turn");

  // Even if followUp was still armed (owner jumped in mid-delegation), owner takeover disarms & unblocks siblings.
  const takeover = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [OWNER],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  assert.equal(takeover.wake, false);
  assert.equal(takeover.notePriority, "info");
  assert.equal(takeover.nextFollowUp, false);
  assert.equal(takeover.unblockSiblings, true);
  assert.equal(takeover.reason, "owner_turn");
});

test("delegator steering during an owner-started turn wakes delegator on completion", () => {
  const decision = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [OWNER, MAIN_ASST],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  assert.equal(decision.wake, true);
  assert.equal(decision.urgent, false);
  assert.equal(decision.notePriority, "action");
  assert.equal(decision.nextFollowUp, false);
  assert.equal(decision.reason, "delegated_complete");
});

test("ask_user wakes immediately for delegated turns (preserving lease) and stays local for owner turns", () => {
  const ownerAsk = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [OWNER],
    aborted: false,
    hasError: false,
    hasPendingQuestions: true,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  assert.equal(ownerAsk.wake, false);
  assert.equal(ownerAsk.notePriority, "info");
  assert.equal(ownerAsk.nextFollowUp, false);
  assert.equal(ownerAsk.reason, "owner_ask_user");

  const delegatedAsk = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [SYS_MAIN],
    aborted: false,
    hasError: false,
    hasPendingQuestions: true,
    hasOtherActiveFollowUp: true,
    consecutiveErrorWakes: 0,
  });
  assert.equal(delegatedAsk.wake, true);
  assert.equal(delegatedAsk.urgent, true);
  assert.equal(delegatedAsk.notePriority, "action");
  assert.equal(delegatedAsk.nextFollowUp, true);
  assert.equal(delegatedAsk.reason, "delegated_ask_user");

  // Owner answers the delegated ask_user card; when the session completes, delegator is woken and lease disarms.
  const answered = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [OWNER],
    decisionAnswerContinuation: true,
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  assert.equal(answered.wake, true);
  assert.equal(answered.urgent, false);
  assert.equal(answered.notePriority, "action");
  assert.equal(answered.nextFollowUp, false);
  assert.equal(answered.reason, "delegated_complete");
});

test("owner manual Stop never wakes, clears lease, and unblocks waiting siblings", () => {
  const stopped = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [SYS_MAIN],
    aborted: true,
    abortedBy: OWNER,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  assert.equal(stopped.wake, false);
  assert.equal(stopped.urgent, false);
  assert.equal(stopped.notePriority, "info");
  assert.equal(stopped.nextFollowUp, false);
  assert.equal(stopped.unblockSiblings, true);
  assert.equal(stopped.reason, "manual_abort");

  const formatted = formatSettledOutcome({
    aborted: true,
    manualAbort: true,
    pendingQuestions: [],
    normalLabel: "停下了",
  });
  assert.equal(formatted.outcome, "was stopped by hand");
  assert.equal(formatted.urgent, false);
});

test("unexpected process exit and errors wake urgently up to circuit breaker limit", () => {
  const crash = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [SYS_MAIN],
    aborted: false,
    exited: true,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: true,
    consecutiveErrorWakes: 0,
  });
  assert.equal(crash.wake, true);
  assert.equal(crash.urgent, true);
  assert.equal(crash.notePriority, "action");
  assert.equal(crash.nextFollowUp, false);
  assert.equal(crash.incrementErrorBreaker, true);
  assert.equal(crash.reason, "delegated_exit");

  const tripped = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [MAIN_ASST],
    aborted: false,
    hasError: true,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: MAX_CONSECUTIVE_ERROR_WAKES,
  });
  assert.equal(tripped.wake, false);
  assert.equal(tripped.urgent, false);
  assert.equal(tripped.notePriority, "info");
  assert.equal(tripped.nextFollowUp, false);
  assert.equal(tripped.unblockSiblings, true);
  assert.equal(tripped.reason, "error_circuit_breaker");
});

test("parallel delegated siblings batch completion into one wake-up", () => {
  const firstDone = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [SYS_MAIN],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: true,
    consecutiveErrorWakes: 0,
  });
  assert.equal(firstDone.wake, false);
  assert.equal(firstDone.notePriority, "action");
  assert.equal(firstDone.nextFollowUp, false);
  assert.equal(firstDone.reason, "delegated_batched");

  const secondDone = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [SYS_MAIN],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  assert.equal(secondDone.wake, true);
  assert.equal(secondDone.notePriority, "action");
  assert.equal(secondDone.nextFollowUp, false);
  assert.equal(secondDone.reason, "delegated_complete");
});

test("replays the 8-turn incident + manual demo stop: wakes drop to only the 2 delegated turns", () => {
  let followUp = true;
  let wakes = 0;

  // 1. 19:55 initial delegated task -> wake #1
  let d = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp,
    actors: [SYS_MAIN],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  followUp = d.nextFollowUp;
  if (d.wake) wakes += 1;
  assert.equal(d.wake, true);

  // 2. 20:26 owner pastes CI log -> no wake
  d = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp,
    actors: [OWNER],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  followUp = d.nextFollowUp;
  if (d.wake) wakes += 1;
  assert.equal(d.wake, false);

  // 3. 20:29 owner asks to check review comments -> session asks user -> no wake (owner present)
  d = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp,
    actors: [OWNER],
    aborted: false,
    hasError: false,
    hasPendingQuestions: true,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  followUp = d.nextFollowUp;
  if (d.wake) wakes += 1;
  assert.equal(d.wake, false);

  // 4. 21:27 owner chats AND assistant steers mid-run (re-arming followUp via send_to_session) -> wake #2
  followUp = true;
  d = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp,
    actors: [OWNER, MAIN_ASST],
    aborted: false,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  followUp = d.nextFollowUp;
  if (d.wake) wakes += 1;
  assert.equal(d.wake, true);

  // 5-8. 21:29, 08:39, 08:54, 08:56 owner follow-ups -> 0 wakes
  for (let i = 0; i < 4; i += 1) {
    d = evaluateSessionSettlement({
      ownerConversation: MAIN,
      followUp,
      actors: [OWNER],
      aborted: false,
      hasError: false,
      hasPendingQuestions: false,
      hasOtherActiveFollowUp: false,
      consecutiveErrorWakes: 0,
    });
    followUp = d.nextFollowUp;
    if (d.wake) wakes += 1;
    assert.equal(d.wake, false);
  }

  // 9. 00:08 demo session manually stopped by owner -> no wake
  const demoStop = evaluateSessionSettlement({
    ownerConversation: MAIN,
    followUp: true,
    actors: [SYS_MAIN],
    aborted: true,
    abortedBy: OWNER,
    hasError: false,
    hasPendingQuestions: false,
    hasOtherActiveFollowUp: false,
    consecutiveErrorWakes: 0,
  });
  if (demoStop.wake) wakes += 1;
  assert.equal(demoStop.wake, false);

  assert.equal(wakes, 2);
});

test("formatNotes preserves undelivered action notes when info notes follow, and collapses redundant info", () => {
  const base = Date.UTC(2026, 10, 28, 1, 0, 0);
  const notes: NoteRow[] = [
    { id: 1, conversationId: MAIN, subject: "s1", priority: "action", text: "委派任务完成", createdAt: base },
    { id: 2, conversationId: MAIN, subject: "s1", priority: "info", text: "主人后续聊了一句", createdAt: base + 10_000 },
    { id: 3, conversationId: MAIN, subject: "s1", priority: "info", text: "主人又聊了一句", createdAt: base + 20_000 },
    { id: 4, conversationId: MAIN, subject: "s2", priority: "info", text: "旧背景信息", createdAt: base + 30_000 },
    { id: 5, conversationId: MAIN, subject: "s2", priority: "action", text: "新的待确认问题", createdAt: base + 40_000 },
  ];
  const out = formatNotes(notes);
  assert.match(out, /\[action needed\] 委派任务完成/);
  assert.doesNotMatch(out, /主人后续聊了一句/);
  assert.match(out, /主人又聊了一句/);
  assert.doesNotMatch(out, /旧背景信息/);
  assert.match(out, /\[action needed\] 新的待确认问题/);
  assert.equal(out.indexOf("委派任务完成") < out.indexOf("主人又聊了一句"), true);
});

test("formatActorLabel formats owner, assistant, and system actors concisely", () => {
  assert.equal(formatActorLabel(undefined), undefined);
  assert.equal(formatActorLabel(OWNER), "owner");
  assert.equal(formatActorLabel({ kind: "assistant", conversationId: "assistant_qa" }), "assistant_qa");
  assert.equal(formatActorLabel(SYS_MAIN), "system(main)");
});
