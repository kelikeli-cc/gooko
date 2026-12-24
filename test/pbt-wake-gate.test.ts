// Property-based & integration tests for shared WakeGate + BackgroundPump + AttentionStore + Jobs/PrFollower/Notes gating.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { MemoryAttentionBackend } from "../src/attention/backend.ts";
import { applyInputToAttention } from "../src/attention/rules.ts";
import { AttentionStore } from "../src/attention/store.ts";
import { NotesBackgroundSource } from "../src/background/notes-source.ts";
import { BackgroundPump } from "../src/background/pump.ts";
import type { WakeClaimMessage } from "../src/background/source.ts";
import { WakeGate } from "../src/gooko/wake-gate.ts";
import { Jobs } from "../src/jobs/jobs.ts";
import { PrFollower } from "../src/sessions/pr-follow.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

propTest(
  "WakeGate.check strictly enforces archived > awaiting > running > no_slot > transient_busy > ok",
  property(gen.bool(), gen.bool(), gen.bool(), gen.bool(), gen.bool(), gen.int(50, 2_000), (archived, awaiting, slotFree, busy, running, busyRetryMs) => {
    const gate = new WakeGate({
      isArchived: () => archived,
      awaitingOwnerInput: () => awaiting,
      isRunning: () => running,
      sessionSlotFree: () => slotFree,
      isBusy: () => busy,
      busyRetryMs,
    });

    const status = gate.check("c1");
    if (archived) {
      assert.deepEqual(status, { ok: false, reason: "archived" });
    } else if (awaiting) {
      assert.deepEqual(status, { ok: false, reason: "awaiting" });
    } else if (running) {
      assert.deepEqual(status, { ok: false, reason: "running" });
    } else if (!slotFree) {
      assert.deepEqual(status, { ok: false, reason: "no_slot" });
    } else if (busy) {
      assert.deepEqual(status, { ok: false, reason: "transient_busy", retryAfterMs: busyRetryMs });
    } else {
      assert.deepEqual(status, { ok: true });
    }
  }),
);

const SYSTEM_INTENTS = ["job", "pr_follow", "notes_wake", "secret_resume", "greet"] as const;

propTest(
  "AttentionStore question survives arbitrary sequences of system wakes and clears on owner input",
  property(gen.array(gen.int(0, SYSTEM_INTENTS.length - 1), { minLength: 0, maxLength: 10 }), gen.bool(), (intentIndices, appendOwnerReply) => {
    const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
    attn.open({
      id: "pbt-ask",
      conversationId: "c1",
      kind: "question",
      payload: {
        callId: "pbt-ask",
        questions: [
          {
            id: "pbt-ask:0",
            callId: "pbt-ask",
            index: 0,
            header: "H",
            question: "Q?",
            kind: "decision",
            multiSelect: false,
            options: [
              { id: "opt-0", title: "A" },
              { id: "opt-1", title: "B" },
            ],
          },
        ],
      },
    });
    for (let i = 0; i < intentIndices.length; i += 1) {
      const intent = SYSTEM_INTENTS[intentIndices[i]!]!;
      applyInputToAttention(attn, { conversationId: "c1", commandKey: `sys-${i}`, origin: "system", intent });
    }
    if (appendOwnerReply) {
      applyInputToAttention(attn, { conversationId: "c1", commandKey: "owner-1", origin: "owner", intent: "chat" });
    }
    const open = attn.openItems("c1");
    if (appendOwnerReply) {
      assert.equal(open.length, 0);
    } else {
      assert.equal(open[0]?.id, "pbt-ask");
    }
  }),
);

test("BackgroundPump delivers a deferred job wake on unblock without polling", async () => {
  const dir = scratch("wg-jobs");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  let awaiting = true;
  let now = Date.UTC(2026, 10, 1, 8);
  const delivered: WakeClaimMessage[] = [];

  store.upsertConversation({
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    id: "s1",
    kind: "session",
    cwd: dir,
    title: "WG Jobs",
    status: "ready",
  });
  const row = store.conversation("s1")!;

  const gate = new WakeGate({
    isArchived: () => false,
    awaitingOwnerInput: () => awaiting,
    isBusy: () => false,
    isRunning: () => false,
  });

  const pump = new BackgroundPump({
    gate,
    isBusyForClaim: () => false,
    beginBackgroundRun: () => true,
    cancelBackgroundRunIfStarting: () => undefined,
    recordCommand: () => undefined,
    wakePi: async (id) => {
      const { messages } = pump.handleWakeClaim(id, true);
      if (messages.length === 0) return false;
      delivered.push(...messages);
      pump.onEntriesPersisted(
        id,
        messages.map((m) => ({ type: "custom_message", customType: m.customType, content: m.content, display: m.display, details: m.details })),
      );
      return true;
    },
    sessionOwnerOf: () => TEST_USER,
    isStopped: () => false,
  });

  const jobs = new Jobs({
    home,
    store,
    host: { launchEnv: () => ({}), isRunning: () => false },
    onPoke: (id) => pump.poke(id),
    mergeMs: 0,
    pollMs: 50,
    now: () => now,
  });
  pump.register(jobs);

  try {
    jobs.start();
    const started = jobs.run(row, { command: "echo hi-from-wg", description: "wg-job" });
    for (let i = 0; i < 40; i += 1) {
      if (jobs.list(row).find((j) => j.id === started.id)?.state !== "running") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    // Blocked while awaiting owner input: zero wakes sent, job still pending.
    assert.equal(delivered.length, 0);
    assert.equal(jobs.pendingCount(row), 1);

    // Owner clears decision -> pump.poke delivers immediately!
    awaiting = false;
    now += 2_000;
    pump.poke("s1");
    for (let i = 0; i < 30 && delivered.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0]?.customType, "gooko-job");
    assert.match(delivered[0]!.content, /wg-job/);
    assert.equal(jobs.pendingCount(row), 0);
  } finally {
    pump.dispose();
    jobs.stop();
    store.close();
  }
});

test("BackgroundPump delivers a deferred PrFollower wake once unblocked", async () => {
  const dir = scratch("wg-pr");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  let awaiting = true;
  const T0 = Date.UTC(2026, 10, 1, 8);
  let now = T0;
  const woken: WakeClaimMessage[] = [];
  const prUrl = "https://github.com/acme/app/pull/42";

  store.upsertConversation({
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    id: "s-pr",
    kind: "session",
    cwd: dir,
    title: "WG PR",
    status: "ready",
    branch: "me/test",
    workspaces: [{ repo: dir, name: "app", path: dir, git: true, worktree: true, branch: "me/test", base: "origin/main", primary: true }],
  });

  const gate = new WakeGate({
    isArchived: () => false,
    awaitingOwnerInput: () => awaiting,
    isBusy: () => false,
    isRunning: () => false,
  });

  const pump = new BackgroundPump({
    gate,
    isBusyForClaim: () => false,
    beginBackgroundRun: () => true,
    cancelBackgroundRunIfStarting: () => undefined,
    recordCommand: () => undefined,
    wakePi: async (id) => {
      const { messages } = pump.handleWakeClaim(id, true);
      if (messages.length === 0) return false;
      woken.push(...messages);
      pump.onEntriesPersisted(
        id,
        messages.map((m) => ({ type: "custom_message", customType: m.customType, content: m.content, display: m.display, details: m.details })),
      );
      return true;
    },
    sessionOwnerOf: () => TEST_USER,
    isStopped: () => false,
  });

  let failing = false;
  const follower = new PrFollower({
    home,
    store,
    host: { lastTurnActor: () => undefined },
    setPrSummary: () => undefined,
    onPoke: (id) => pump.poke(id),
    now: () => now,
    findPr: async () => ({ number: 42, url: prUrl, state: "OPEN", draft: false }),
    snapshot: async () => ({
      number: 42,
      url: prUrl,
      state: "OPEN",
      head: "sha1",
      mergeable: "MERGEABLE",
      reviewDecision: "REVIEW_REQUIRED",
      viewer: "me",
      author: "me",
      createdAt: 0,
      complete: true,
      checks: [{ name: "ci / test", result: failing ? "FAILURE" : "SUCCESS", url: "https://example.com/run/1", at: now - 120_000 }],
      threads: [],
      reviews: [],
      comments: [],
    }),
  });
  pump.register(follower);
  // Following is opt-in: its person turned it on.
  follower.setEnabled("s-pr", true);

  try {
    follower.start();
    // Baseline scan learns current PR state.
    await follower.checkSession(store.conversation("s-pr")!, []);
    assert.equal(woken.length, 0);

    // CI fails later while session is awaiting owner input -> pendingRound saved, pump blocked -> no wake.
    failing = true;
    now += 15 * 60_000;
    await follower.checkSession(store.conversation("s-pr")!, []);
    assert.equal(woken.length, 0);
    assert.equal(follower.pending("s-pr"), true);

    // Unblocked -> pump.poke claims pendingRound without re-querying GitHub -> wakes once!
    awaiting = false;
    pump.poke("s-pr");
    for (let i = 0; i < 60 && woken.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(woken.length, 1);
    assert.equal(woken[0]?.customType, "gooko-pr-follow");
    assert.match(woken[0]!.content, /ci \/ test/i);
  } finally {
    pump.dispose();
    follower.stop();
    store.close();
  }
});

test("AttentionStore onUnblocked integrates with BackgroundPump to unblock deferred wakes", () => {
  const poked: string[] = [];
  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  const gate = new WakeGate({
    isArchived: () => false,
    awaitingOwnerInput: (id) => attn.hasBlocking(id),
    isBusy: () => false,
    isRunning: () => false,
  });
  attn.setCallbacks({
    onUnblocked: (id) => poked.push(id),
  });

  attn.open({
    id: "c-int",
    conversationId: "main",
    kind: "question",
    payload: {
      callId: "c-int",
      questions: [
        {
          id: "c-int:0",
          callId: "c-int",
          index: 0,
          question: "Proceed?",
          kind: "decision",
          multiSelect: false,
          options: [
            { id: "opt-0", title: "Yes" },
            { id: "opt-1", title: "No" },
          ],
        },
      ],
    },
  });
  assert.deepEqual(gate.check("main"), { ok: false, reason: "awaiting" });
  applyInputToAttention(attn, { conversationId: "main", commandKey: "k-yes", origin: "owner", intent: "chat" });

  assert.deepEqual(poked, ["main"]);
  assert.deepEqual(gate.check("main"), { ok: true });
});

test("AttentionStore expires due request_update cards and unblocks WakeGate", () => {
  let now = 10_000;
  const changes: string[] = [];
  const unblocked: string[] = [];
  const attn = new AttentionStore(new MemoryAttentionBackend(), { now: () => now, scheduleTimer: false });
  const gate = new WakeGate({
    isArchived: () => false,
    awaitingOwnerInput: (id) => attn.hasBlocking(id),
    isBusy: () => false,
    isRunning: () => false,
  });
  attn.setCallbacks({
    onChanged: (id) => changes.push(id),
    onUnblocked: (id) => unblocked.push(id),
  });

  attn.open({
    id: "req-exp",
    conversationId: "main",
    kind: "update",
    expiresAt: now + 5_000,
    payload: { request: "req-exp", from: "aaa", to: "bbb", behind: 1 },
  });
  assert.equal(attn.findOpenUpdate("req-exp")?.id, "req-exp");
  assert.deepEqual(gate.check("main"), { ok: false, reason: "awaiting" });

  now += 5_001;
  const expired = attn.expireDue();
  assert.equal(expired.length, 1);
  assert.equal(expired[0]?.resolution, "expired");
  assert.equal(expired[0]?.resolvedBy, "expiry");
  assert.equal(attn.hasOpen("main"), false);
  assert.equal(attn.findOpenUpdate("req-exp"), undefined);
  assert.deepEqual(gate.check("main"), { ok: true });
  assert.equal(changes.length, 2);
  assert.deepEqual(unblocked, ["main"]);
});

test("NotesBackgroundSource preserves urgency across deferrals and BackgroundPump retries failed wakes", async () => {
  const dir = scratch("wg-notes-source");
  const store = testStore(join(dir, "app.sqlite"));
  let running = true;
  let wakeCalls = 0;
  let failOnce = true;

  try {
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: TEST_MAIN,
      kind: "main",
      cwd: dir,
      title: "Main",
      status: "ready",
    });
    store.addNote(TEST_MAIN, "Urgent session question", "s1", "action");

    const gate = new WakeGate({
      isArchived: () => false,
      awaitingOwnerInput: () => false,
      isBusy: () => running,
      isRunning: () => running,
    });
    const notesSource = new NotesBackgroundSource({
      store,
      isRunning: () => running,
      waitingForBatch: () => true, // non-urgent would wait for batch; urgent must bypass!
      onBeforeClaim: () => undefined,
      onNotesDelivered: () => undefined,
      debounceMs: 5_000,
    });
    const pump = new BackgroundPump({
      gate,
      isBusyForClaim: () => false,
      beginBackgroundRun: () => true,
      cancelBackgroundRunIfStarting: () => undefined,
      recordCommand: () => undefined,
      wakePi: async () => {
        wakeCalls += 1;
        if (failOnce) {
          failOnce = false;
          throw new Error("transient room full");
        }
        return true;
      },
      sessionOwnerOf: () => undefined,
      isStopped: () => false,
      retryMs: 60,
    }).register(notesSource);

    // Urgent wake while running is deferred with urgent = true (bypasses batch & debounce).
    notesSource.noteArrived(TEST_MAIN, { urgent: true });
    assert.equal(notesSource.pending(TEST_MAIN), true);
    pump.poke(TEST_MAIN);
    assert.equal(wakeCalls, 0);

    // Unblocking triggers immediate wake (which fails once and arms retry timer).
    running = false;
    pump.poke(TEST_MAIN);
    assert.equal(wakeCalls, 1);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(pump.hasTimer(TEST_MAIN), true);
    pump.dispose();
  } finally {
    store.close();
  }
});

test("BackgroundPump does not wake Pi when conversation is busy mid-turn", async () => {
  const dir = scratch("wg-pr-busy");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  const now = Date.UTC(2026, 10, 1, 8);
  let wakeCalls = 0;

  store.upsertConversation({
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    id: "s-busy",
    kind: "session",
    cwd: dir,
    title: "WG PR Busy",
    status: "ready",
    branch: "me/busy",
    workspaces: [{ repo: dir, name: "app", path: dir, git: true, worktree: true, branch: "me/busy", base: "origin/main", primary: true }],
  });

  const gate = new WakeGate({
    isArchived: () => false,
    awaitingOwnerInput: () => false,
    isBusy: () => true,
    isRunning: () => true,
  });
  const pump = new BackgroundPump({
    gate,
    isBusyForClaim: () => true,
    beginBackgroundRun: () => false,
    cancelBackgroundRunIfStarting: () => undefined,
    recordCommand: () => undefined,
    wakePi: async () => {
      wakeCalls += 1;
      return true;
    },
    sessionOwnerOf: () => TEST_USER,
    isStopped: () => false,
  });
  const follower = new PrFollower({
    home,
    store,
    host: { lastTurnActor: () => undefined },
    setPrSummary: () => undefined,
    onPoke: (id) => pump.poke(id),
    now: () => now,
    findPr: async () => ({ number: 99, url: "https://github.com/acme/app/pull/99", state: "OPEN", draft: false }),
    snapshot: async () => ({
      number: 99,
      url: "https://github.com/acme/app/pull/99",
      state: "OPEN",
      head: "sha1",
      mergeable: "MERGEABLE",
      reviewDecision: "REVIEW_REQUIRED",
      viewer: "me",
      author: "me",
      createdAt: 0,
      complete: true,
      checks: [],
      threads: [],
      reviews: [],
      comments: [],
    }),
  });
  pump.register(follower);

  try {
    follower.start();
    pump.poke("s-busy");
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(wakeCalls, 0);
  } finally {
    pump.dispose();
    follower.stop();
    store.close();
  }
});
