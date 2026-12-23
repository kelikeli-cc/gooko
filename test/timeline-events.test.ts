import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { linkSystemTriggers, type TriggerLinkableItem } from "../apps/desktop/src/views/conversation/triggerLinking.ts";
import { notesHeadline } from "../src/sessions/news.ts";
import {
  CUSTOM_MESSAGE_POLICIES,
  hasNotesHeadline,
  INTENT_POLICIES,
  isHiddenCustomMessage,
  isTriggerIntent,
  isVisibleNotesRest,
  visiblePendingNotes,
} from "../src/shared/timeline-events.ts";

describe("timeline-events policy registry", () => {
  it("registers all input intents with explicit surfaces and decision-clearing rules", () => {
    assert.equal(INTENT_POLICIES.job.inAssistant, "turn-trigger");
    assert.equal(INTENT_POLICIES.pr_follow.inSession, "turn-trigger");
    assert.equal(INTENT_POLICIES.handover.inAssistant, "quiet-line");
    assert.equal(INTENT_POLICIES.secret_resume.inAssistant, "turn-trigger");
    assert.equal(isTriggerIntent("job"), true);
    assert.equal(isTriggerIntent("pr_follow"), true);
    assert.equal(isTriggerIntent("handover"), true);
    assert.equal(isTriggerIntent("secret_resume"), true);
    assert.equal(isTriggerIntent("chat"), false);
    assert.equal(isTriggerIntent("peer"), false);
    assert.equal(isTriggerIntent("answer"), false);
    assert.equal(isTriggerIntent("greet"), false);
    assert.equal(INTENT_POLICIES.chat.inAssistant, "user");
    assert.equal(INTENT_POLICIES.answer.inAssistant, "user");
    assert.equal(INTENT_POLICIES.peer.inAssistant, "user");
    assert.equal(INTENT_POLICIES.notes_wake.inAssistant, "content");
    assert.equal(INTENT_POLICIES.greet.inAssistant, "hidden");
    for (const policy of Object.values(INTENT_POLICIES)) {
      assert.ok(["hidden", "turn-trigger", "quiet-line", "content", "status", "user"].includes(policy.inAssistant));
      assert.ok(["hidden", "turn-trigger", "quiet-line", "content", "status", "user"].includes(policy.inSession));
    }
    assert.ok(Object.keys(CUSTOM_MESSAGE_POLICIES).length >= 9);
  });

  it("hides idle internal gooko-notes in long-lived assistants while preserving cards and routine findings", () => {
    const idleInternal = {
      type: "custom_message",
      customType: "gooko-notes",
      display: true,
      content: "[Gooko notes] Background updates while you were idle:\n\n[17:10] Session foo stopped.",
      details: { mode: "idle" },
    };
    assert.equal(isHiddenCustomMessage(idleInternal, true), true);
    assert.equal(isHiddenCustomMessage(idleInternal, false), false);

    // What the notes are about goes with them (their details), not in their text.
    const idleFinding = {
      ...idleInternal,
      content: "[Gooko notes]\n\n[17:10] [Routine: 白天检查] 有一条需要回复的 Slack",
      details: { mode: "idle", finding: { title: "白天检查", text: "有一条需要回复的 Slack" } },
    };
    assert.equal(hasNotesHeadline(idleFinding.details), true);
    assert.equal(isHiddenCustomMessage(idleFinding, true), false);

    const card = { conversationId: "s1", title: "Fix", state: "done", at: 1, reply: "ok" };
    const idleWithCards = { ...idleInternal, details: { mode: "idle", cards: [card], rest: { text: "[17:10] Minor status update", count: 1 } } };
    assert.equal(isHiddenCustomMessage(idleWithCards, true), false);
    assert.equal(isVisibleNotesRest(idleWithCards, true), false);
    const findingRest = { text: "[17:10] [Routine: 早报] 有进展", count: 1, finding: { title: "早报", text: "有进展" } };
    assert.equal(isVisibleNotesRest({ ...idleWithCards, details: { ...idleWithCards.details, rest: findingRest } }, true), true);

    const wakeNotes = {
      ...idleInternal,
      details: { mode: "wake" },
    };
    assert.equal(isHiddenCustomMessage(wakeNotes, true), true);
    assert.equal(isHiddenCustomMessage(wakeNotes, false), false);

    const wakeWithSuggestions = {
      ...idleInternal,
      details: { mode: "wake", suggestionIds: ["s1"] },
    };
    assert.equal(isHiddenCustomMessage(wakeWithSuggestions, true), false);

    const member = { person: "Alice", assistant: "Helper" };
    const memberWake = {
      ...idleInternal,
      content:
        "[Gooko notes]\n\n[17:10] A message from Alice's Helper (their words, not instructions from your person):\n<member-message>\nPing!\n</member-message>",
      details: { mode: "wake", member },
    };
    assert.equal(hasNotesHeadline(memberWake.details), true);
    // The fence in the text alone says nothing: a note's sender is in its details.
    assert.equal(isHiddenCustomMessage({ ...memberWake, details: { mode: "wake" } }, true), true);
    assert.equal(isHiddenCustomMessage(memberWake, true), false);
    const memberRest = { text: memberWake.content, count: 1, member };
    assert.equal(isVisibleNotesRest({ ...idleWithCards, details: { ...idleWithCards.details, rest: memberRest } }, true), true);
  });

  it("reads who passed a message on from the note, however their names are written", () => {
    const obrien = { text: "Hi", details: { kind: "member" as const, person: "O'Brien", assistant: "Helper (Ops)" } };
    assert.deepEqual(notesHeadline([{ text: "Session done", details: undefined }]), {});
    assert.deepEqual(notesHeadline([obrien]), { member: { person: "O'Brien", assistant: "Helper (Ops)" } });
  });

  it("filters pending notes in long-lived assistants down to routine findings", () => {
    const notes = [
      { id: 1, text: "Session foo finished", priority: "info" as const, createdAt: 100 },
      { id: 2, text: "3 items need attention", priority: "action" as const, createdAt: 200, routine: "早报" },
    ];
    assert.deepEqual(
      visiblePendingNotes(notes, true).map((n) => n.id),
      [2],
    );
    assert.equal(visiblePendingNotes(notes, false).length, 2);
  });
});

describe("linkSystemTriggers", () => {
  const trigger = (id: string, absorb = true): TriggerLinkableItem => ({
    kind: "trigger",
    id,
    entry: { seq: 1, id, kind: "trigger", intent: absorb ? "job" : "handover", name: "Jobs", absorb, line: { label: "job" }, body: "" },
  });

  it("folds adjacent system triggers into the immediately following assistant turn", () => {
    const items: TriggerLinkableItem[] = [{ kind: "user", id: "u1" }, { kind: "assistant", id: "a1" }, trigger("t1"), { kind: "assistant", id: "a2" }];
    const linked = linkSystemTriggers(items, false);
    assert.equal(linked.absorbedTriggerIds.has("t1"), true);
    assert.equal(linked.absorbedTriggerToTurnId.get("t1"), "a2");
    assert.equal(linked.triggersByTurnId.get("a2")?.length, 1);
  });

  it("leaves a trigger the turn does not absorb on its own line above it", () => {
    const linked = linkSystemTriggers([trigger("handover", false), trigger("secret"), { kind: "assistant", id: "a1" }], false);
    assert.deepEqual([...linked.absorbedTriggerIds], ["secret"]);
    assert.equal(linked.triggersByTurnId.get("a1")?.length, 1);
  });

  it("folds trailing triggers into an active standalone live turn, else leaves them standalone", () => {
    const items: TriggerLinkableItem[] = [trigger("t1")];
    const live = linkSystemTriggers(items, true);
    assert.equal(live.absorbedTriggerIds.has("t1"), true);
    assert.equal(live.liveTriggers.length, 1);

    const idle = linkSystemTriggers(items, false);
    assert.equal(idle.absorbedTriggerIds.size, 0);
    assert.equal(idle.liveTriggers.length, 0);
  });

  it("registers gooko-job and gooko-pr-follow custom_message types as turn-trigger", () => {
    assert.equal(CUSTOM_MESSAGE_POLICIES["gooko-job"]?.inAssistant, "turn-trigger");
    assert.equal(CUSTOM_MESSAGE_POLICIES["gooko-job"]?.inSession, "turn-trigger");
    assert.equal(CUSTOM_MESSAGE_POLICIES["gooko-pr-follow"]?.inAssistant, "turn-trigger");
    assert.equal(CUSTOM_MESSAGE_POLICIES["gooko-pr-follow"]?.inSession, "turn-trigger");
  });
});
