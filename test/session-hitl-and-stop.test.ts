import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { NotesBackgroundSource } from "../src/background/notes-source.ts";
import { BackgroundPump } from "../src/background/pump.ts";
import { type GookoDialogContext, handleGookoDialog } from "../src/gooko/dialog.ts";
import { evaluateAssistantSettlement, evaluateSessionSettlement, formatSettledOutcome } from "../src/gooko/helpers.ts";
import { formatCommandKeyMarker } from "../src/gooko/input-format.ts";
import { WakeGate } from "../src/gooko/wake-gate.ts";
import type { PushNotifyEvent } from "../src/push/routing.ts";
import { notifyPushForSettled } from "../src/push/triggers.ts";
import { holdStopForOwner, yourPersonSaid } from "../src/sessions/news.ts";
import { runResultCard, settledReport } from "../src/sessions/result-cards.ts";
import { attentionOf } from "../src/tasks/state.ts";
import { sessionFactsOf } from "../src/tasks/watch.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

describe("HITL request_secret gate, stop_session, and run read-only routine inspection", () => {
  it("preserves followUp and marks asking/urgent when settling with a pending request_secret", () => {
    const outcome = formatSettledOutcome({
      aborted: false,
      last: { text: "Please authorize API_KEY", aborted: false },
      pendingQuestions: [],
      pendingSecret: { name: "API_KEY", label: "Service API Key" },
      normalLabel: "stopped",
    });
    assert.equal(outcome.state, "asking");
    assert.equal(outcome.urgent, true);
    assert.equal(outcome.outcome, "stopped to wait for secret authorization");
    assert.match(outcome.questionNote, /API_KEY/);

    const sessDecision = evaluateSessionSettlement({
      ownerConversation: "assistant_scout",
      followUp: true,
      actors: [{ kind: "assistant", conversationId: "assistant_scout" }],
      aborted: false,
      hasError: false,
      hasPendingQuestions: false,
      hasPendingSecret: true,
      hasOtherActiveFollowUp: true,
      consecutiveErrorWakes: 0,
    });
    assert.equal(sessDecision.wake, true);
    assert.equal(sessDecision.urgent, true);
    assert.equal(sessDecision.nextFollowUp, true);
    assert.equal(sessDecision.reason, "delegated_secret_request");

    // Resuming after secret authorization (`decisionAnswerContinuation: true`) completes the delegated run back to the assistant.
    const resumedDecision = evaluateSessionSettlement({
      ownerConversation: "assistant_scout",
      followUp: true,
      actors: [{ kind: "owner", continuation: true }],
      aborted: false,
      decisionAnswerContinuation: true,
      hasError: false,
      hasPendingQuestions: false,
      hasPendingSecret: false,
      hasOtherActiveFollowUp: false,
      consecutiveErrorWakes: 0,
    });
    assert.equal(resumedDecision.wake, true);
    assert.equal(resumedDecision.nextFollowUp, false);
    assert.equal(resumedDecision.reason, "delegated_complete");

    const asstDecision = evaluateAssistantSettlement({
      manualAbort: false,
      aborted: false,
      hasError: false,
      hasPendingQuestions: false,
      hasPendingSecret: true,
      urgent: true,
      hasOtherActiveFollowUp: true,
      repliedToOwner: true,
    });
    assert.equal(asstDecision.sendNote, true);
    assert.equal(asstDecision.wake, true);
    assert.equal(asstDecision.nextFollowUp, true);
  });

  it("treats any assistant-initiated stop_session abort cleanly (including main stopping a specialist session)", () => {
    const decision = evaluateSessionSettlement({
      ownerConversation: "assistant_scout",
      followUp: true,
      actors: [{ kind: "assistant", conversationId: "assistant_scout" }],
      aborted: true,
      abortedBy: { kind: "assistant", conversationId: "main_u-test" },
      hasError: false,
      hasPendingQuestions: false,
      hasOtherActiveFollowUp: false,
      consecutiveErrorWakes: 0,
    });
    assert.equal(decision.wake, false);
    assert.equal(decision.urgent, false);
    assert.equal(decision.notePriority, "info");
    assert.equal(decision.nextFollowUp, false);
    assert.equal(decision.unblockSiblings, true);
    assert.equal(decision.reason, "assistant_abort");
    assert.equal(decision.resetErrorBreaker, true);
    assert.equal(decision.incrementErrorBreaker, false);
  });

  it("reports needs_input on tasks and dispatches push when a session pauses on request_secret", () => {
    const root = scratch("hitl-secret");
    try {
      const home = testHome(root);
      const store = testStore(join(root, "app.sqlite"));
      store.upsertConversation({ id: "sess-sec", kind: "session", cwd: root, title: "API eval", userId: TEST_USER, ownerConversation: TEST_MAIN });
      store.appendEntries("sess-sec", [
        { id: "e1", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Need API key" }] } } as { id: string },
      ]);

      const host = {
        conversationInfo: () => undefined,
        isRunning: () => false,
        lastClient: () => undefined,
      };
      store.attention.open({
        id: "sec-hitl-1",
        conversationId: "sess-sec",
        kind: "secret",
        payload: {
          id: "sec-hitl-1",
          conversationId: "sess-sec",
          name: "SERVICE_KEY",
          label: "Service API",
          suggestedScope: "session",
          existsInKeychain: false,
          createdAt: Date.now(),
        },
      });
      const facts = sessionFactsOf(store, host, "sess-sec");
      assert.equal(facts.phase, "asking");
      assert.match(facts.question ?? "", /Service API/);
      const status = attentionOf({ owner: "assistant" }, facts, Date.now());
      assert.deepEqual([status.attention, status.reason], ["blocked", "question"]);

      const pushed: PushNotifyEvent[] = [];
      const push = {
        timeSensitiveReplies: { take: () => false },
        notify: async (ev: PushNotifyEvent) => {
          pushed.push(ev);
        },
      };
      const row = store.conversation("sess-sec")!;
      notifyPushForSettled({
        home,
        store,
        host: host as never,
        push: push as never,
        row,
        run: { fromSeq: 0, actors: [{ kind: "assistant" }] },
        manualAbort: false,
        continuing: false,
        pendingSecret: { name: "SERVICE_KEY", label: "Service API" },
      });
      assert.equal(pushed.length, 1);
      assert.equal(pushed[0]?.kind, "ask_user");
      assert.match(pushed[0]?.body ?? "", /Service API/);

      // Even when a session ends with NO text reply after calling request_secret, runResultCard still renders an asking card.
      store.upsertConversation({ id: "sess-silent-sec", kind: "session", cwd: root, title: "Silent eval", userId: TEST_USER, ownerConversation: TEST_MAIN });
      const rpt = settledReport(store, store.conversation("sess-silent-sec")!, { fromSeq: 0, aborted: false }, false, "session", {
        name: "SERVICE_KEY",
        label: "Service API",
      });
      const card = runResultCard(store, rpt.details, Date.now());
      assert.ok(card, "expected asking card even without text reply");
      assert.equal(card.state, "asking");
      assert.match(card.questions?.[0] ?? "", /Service API/);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stop_session aborts delegated sessions, guards owner-driven turns unless force=true, and run reads own routines only", async () => {
    const root = scratch("stop-run");
    try {
      const home = testHome(root);
      const store = testStore(join(root, "app.sqlite"));
      const asstId = `assistant_${TEST_USER}_scout`;
      store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
      store.upsertConversation({ id: asstId, kind: "assistant", cwd: root, title: "Scout", userId: TEST_USER, ownerConversation: TEST_MAIN });
      store.upsertConversation({ id: "sess-1", kind: "session", cwd: root, title: "Work", userId: TEST_USER, ownerConversation: asstId });
      store.upsertConversation({ id: "run-1", kind: "run", cwd: root, title: "Review", userId: TEST_USER, ownerConversation: asstId });

      // Two schedules: one for the scout, one for main.
      store.upsertSchedule({
        id: "sched-scout",
        userId: TEST_USER,
        name: "Scout Watch",
        description: "",
        enabled: true,
        kind: "cron",
        cronExpr: "0 10 * * *",
        timezone: "UTC",
        assistant: "scout",
        prompt: "check",
        delivery: "findings",
        timeoutMinutes: 10,
        nextRunAt: null,
      });
      store.upsertSchedule({
        id: "sched-main",
        userId: TEST_USER,
        name: "Main Brief",
        description: "",
        enabled: true,
        kind: "cron",
        cronExpr: "0 9 * * *",
        timezone: "UTC",
        prompt: "brief",
        delivery: "conversation",
        timeoutMinutes: 10,
        nextRunAt: null,
      });
      const scoutRunId = store.insertScheduleRun("sched-scout", Date.now());
      const mainRunId = store.insertScheduleRun("sched-main", Date.now());

      let running = true;
      const abortedCalls: { id: string; actor: unknown }[] = [];
      const activeRuns = new Map([["run-1", { schedule: store.getSchedule("sched-scout")! }]]);
      const ctx = {
        home,
        store,
        host: {
          isRunning: (id: string) => id === "sess-1" && running,
          command: async (_key: string, id: string, cmd: { type: string }, _client: unknown, actor: unknown) => {
            if (cmd.type === "abort") {
              abortedCalls.push({ id, actor });
              running = false;
            }
            return { t: "ack", key: _key, status: "accepted" };
          },
        },
        activeRuns,
        assistants: () => [],
      } as unknown as GookoDialogContext;

      const asstRow = store.conversation(asstId)!;
      // 1. Assistant-started turn: stop_session stops it cleanly.
      store.recordCommand("cmd-scout", "sess-1", { type: "prompt", message: "Please run tests" }, { origin: `assistant:${asstId}`, intent: "peer" });
      const tagged = formatCommandKeyMarker("cmd-scout", "Please run tests");
      store.appendEntries("sess-1", [{ id: "u1", type: "message", message: { role: "user", content: tagged } } as { id: string }]);
      const stopped = (await handleGookoDialog(ctx, asstRow, "stop_session", { session: "sess-1" })) as Record<string, unknown>;
      assert.equal(stopped.stopped, true);
      assert.equal(stopped.running, false);
      assert.equal(abortedCalls.length, 1);
      assert.deepEqual(abortedCalls[0]?.actor, { kind: "assistant", conversationId: asstId });

      // 2. Idle session returns already_idle.
      const idle = (await handleGookoDialog(ctx, asstRow, "stop_session", { session: "sess-1" })) as Record<string, unknown>;
      assert.equal(idle.stopped, false);
      assert.equal(idle.already_idle, true);

      // 3. Owner-driven running turn is guarded unless force=true.
      running = true;
      store.appendEntries("sess-1", [{ id: "u2", type: "message", message: { role: "user", content: "I am testing something myself" } } as { id: string }]);
      assert.ok(holdStopForOwner(store, () => true, "sess-1", asstId));
      const refused = (await handleGookoDialog(ctx, asstRow, "stop_session", { session: "sess-1" })) as Record<string, unknown>;
      assert.equal(refused.stopped, false);
      assert.match(String(refused.error ?? ""), /actively driving|talked to this session/);
      assert.equal(abortedCalls.length, 1);
      const forced = (await handleGookoDialog(ctx, asstRow, "stop_session", { session: "sess-1", force: true })) as Record<string, unknown>;
      assert.equal(forced.stopped, true);
      assert.equal(abortedCalls.length, 2);

      // 3b. When live actor tracking says owner is NOT driving (and owner messages were already seen via session_digest),
      //     historical owner messages must NOT falsely block stop_session during a subsequent system wake.
      yourPersonSaid(store, asstRow, "sess-1");
      store.recordCommand("cmd-job", "sess-1", { type: "prompt", message: "Job done" }, { origin: "system", intent: "job" });
      const sysWake = formatCommandKeyMarker("cmd-job", "Job done");
      store.appendEntries("sess-1", [{ id: "u3", type: "message", message: { role: "user", content: sysWake } } as { id: string }]);
      assert.equal(
        holdStopForOwner(
          store,
          () => true,
          "sess-1",
          asstId,
          () => false,
        ),
        undefined,
      );

      // 3c. AttentionStore.checkPeerHold guards live request_update cards and distinguishes repeated questions by id.
      store.attention.open({
        id: "req-upd-1",
        conversationId: "sess-1",
        kind: "update",
        payload: { request: "req-upd-1", from: "a".repeat(40), to: "b".repeat(40), behind: 2 },
      });
      const heldUpdate = store.attention.checkPeerHold("sess-1", asstId, false);
      assert.equal(heldUpdate?.sent, false);
      assert.deepEqual(heldUpdate?.pending_update, { request: "req-upd-1", behind: 2 });
      // Second attempt with the same pending update goes through.
      assert.equal(store.attention.checkPeerHold("sess-1", asstId, false), undefined);
      // A newer update request with a different id supersedes the first and is held again.
      store.attention.open({
        id: "req-upd-2",
        conversationId: "sess-1",
        kind: "update",
        payload: { request: "req-upd-2", from: "a".repeat(40), to: "c".repeat(40), behind: 3 },
      });
      assert.equal(store.attention.checkPeerHold("sess-1", asstId, false)?.sent, false);
      store.attention.resolveConversation("sess-1", "retired", "cleanup");
      const runRow = store.conversation("run-1")!;
      const listed = (await handleGookoDialog(ctx, runRow, "list_schedules", {})) as { schedules: { id: string }[] };
      assert.deepEqual(
        listed.schedules.map((s) => s.id),
        ["sched-scout"],
      );
      const runs = (await handleGookoDialog(ctx, runRow, "routine_runs", { id: "sched-scout" })) as { runs: { id: number }[] };
      assert.equal(runs.runs[0]?.id, scoutRunId);
      const runDetail = (await handleGookoDialog(ctx, runRow, "routine_run", { run: scoutRunId })) as { run: { id: number } };
      assert.equal(runDetail.run.id, scoutRunId);
      await assert.rejects(() => handleGookoDialog(ctx, runRow, "routine_runs", { id: "sched-main" }), /does not belong|不属于/);
      await assert.rejects(() => handleGookoDialog(ctx, runRow, "routine_run", { run: mainRunId }), /does not belong|不属于/);
      await assert.rejects(() => handleGookoDialog(ctx, runRow, "save_schedule", { id: "sched-scout", name: "x" }), /not allowed in a background routine/);
      // Fail closed once activeRuns no longer tracks the run.
      activeRuns.delete("run-1");
      await assert.rejects(() => handleGookoDialog(ctx, runRow, "list_schedules", {}), /already ended|已经结束/);

      // 5. /gooko-wake atomic gate: wake_claim returns empty without claiming notes while running, queued, awaiting input, or Pi not idle.
      store.addNote(asstId, "Session finished", "sess-1", "action");
      let awaiting = true;
      let queued = false;
      let isAsstRunning = false;
      const gate = new WakeGate({
        isArchived: () => false,
        awaitingOwnerInput: () => awaiting,
        isRunning: () => isAsstRunning,
        isBusy: () => queued || isAsstRunning,
      });
      const notesSource = new NotesBackgroundSource({
        store,
        isRunning: () => isAsstRunning,
        waitingForBatch: () => false,
        onBeforeClaim: () => undefined,
        onNotesDelivered: () => undefined,
        debounceMs: 0,
      });
      const pump = new BackgroundPump({
        gate,
        isBusyForClaim: () => queued,
        beginBackgroundRun: () => true,
        cancelBackgroundRunIfStarting: () => undefined,
        recordCommand: () => undefined,
        wakePi: async () => true,
        sessionOwnerOf: () => undefined,
        isStopped: () => false,
        scheduleTimers: false,
      }).register(notesSource);
      const gatedCtx: GookoDialogContext = {
        ...ctx,
        host: { ...ctx.host, isRunning: () => isAsstRunning } as never,
        wakeClaim: (id, idle) => pump.handleWakeClaim(id, idle),
      };
      const blockedByInput = (await handleGookoDialog(gatedCtx, asstRow, "wake_claim", { idle: true })) as { messages: unknown[] };
      assert.deepEqual(blockedByInput, { messages: [] });
      awaiting = false;
      queued = true;
      const blockedByQueue = (await handleGookoDialog(gatedCtx, asstRow, "wake_claim", { idle: true })) as { messages: unknown[] };
      assert.deepEqual(blockedByQueue, { messages: [] });
      queued = false;
      isAsstRunning = true;
      const blockedByRunning = (await handleGookoDialog(gatedCtx, asstRow, "wake_claim", { idle: true })) as { messages: unknown[] };
      assert.deepEqual(blockedByRunning, { messages: [] });
      // Idle mode (before_agent_start piggybacking on owner reply) still delivers even while running/queued.
      const idleDelivered = (await handleGookoDialog(gatedCtx, asstRow, "notes", {})) as { text: string; ids: number[] };
      assert.ok(idleDelivered.text.includes("Session finished"));
      assert.equal(idleDelivered.ids.length, 1);
      // Pi reporting idle=false blocks wake_claim even when server thinks idle.
      store.addNote(asstId, "Second update", "sess-1", "action");
      isAsstRunning = false;
      const blockedByPiBusy = (await handleGookoDialog(gatedCtx, asstRow, "wake_claim", { idle: false })) as { messages: unknown[] };
      assert.deepEqual(blockedByPiBusy, { messages: [] });
      // Wake mode succeeds once idle and unblocked.
      const delivered = (await handleGookoDialog(gatedCtx, asstRow, "wake_claim", { idle: true })) as {
        messages: Array<{ customType: string; content: string; details: { deliveryIds: string[] } }>;
      };
      assert.equal(delivered.messages.length, 1);
      assert.equal(delivered.messages[0]?.customType, "gooko-notes");
      assert.ok(delivered.messages[0]?.content.includes("Second update"));
      assert.equal(delivered.messages[0]?.details.deliveryIds.length, 1);

      // 6. send_to_session (even with mode: "steer") holds once when target has a pending ask_user / request_secret, then passes on retry.
      running = false;
      store.appendEntries("sess-1", [
        {
          id: "a-ask-1",
          type: "message",
          message: {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "tc-hold-1",
                name: "ask_user",
                arguments: { questions: [{ header: "Scope", question: "Which scope?", options: [{ title: "Core" }] }] },
              },
            ],
          },
        } as { id: string },
        { id: "r-ask-1", type: "message", message: { role: "toolResult", toolCallId: "tc-hold-1", content: [{ type: "text", text: '{"ok":true}' }] } } as {
          id: string;
        },
      ]);
      store.attention.open({
        id: "tc-hold-1",
        conversationId: "sess-1",
        kind: "question",
        payload: {
          callId: "tc-hold-1",
          questions: [
            { id: "tc-hold-1:0", callId: "tc-hold-1", index: 0, header: "Scope", question: "Which scope?", kind: "approval", multiSelect: false, options: [] },
          ],
        },
      });
      const sendCalls: string[] = [];
      const peerCtx = {
        ...ctx,
        tasks: { finishedOf: () => undefined },
        host: {
          ...ctx.host,
          isRunning: () => false,
          lastClient: () => undefined,
          command: async (_k: string, id: string, cmd: { type: string }) => {
            sendCalls.push(`${id}:${cmd.type}`);
            return { t: "ack", key: _k, status: "accepted" };
          },
        },
      } as unknown as GookoDialogContext;
      const firstTry = (await handleGookoDialog(peerCtx, asstRow, "send_to_session", {
        session: "sess-1",
        message: "Unrelated task",
        mode: "steer",
      })) as { sent: boolean; pending_questions?: string[] };
      assert.equal(firstTry.sent, false);
      assert.deepEqual(firstTry.pending_questions, ["Scope：Which scope?"]);
      assert.equal(sendCalls.length, 0);
      const retry = (await handleGookoDialog(peerCtx, asstRow, "send_to_session", {
        session: "sess-1",
        message: "Owner picked Core",
        mode: "steer",
      })) as { sent: boolean };
      assert.equal(retry.sent, true);
      assert.deepEqual(sendCalls, ["sess-1:steer"]);
      store.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
