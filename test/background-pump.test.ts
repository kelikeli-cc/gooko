// Unit & integration tests for background delivery (`BackgroundPump`, 4 release events, slot cap, projection).
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { NotesBackgroundSource } from "../src/background/notes-source.ts";
import { BackgroundPump, createHostBackgroundPump } from "../src/background/pump.ts";
import type { BackgroundClaim, BackgroundSource } from "../src/background/source.ts";
import { ConversationHost } from "../src/conversations.ts";
import { projectEntries } from "../src/entry-projection-batch.ts";
import { WakeGate } from "../src/gooko/wake-gate.ts";
import { Jobs } from "../src/jobs/jobs.ts";
import { PrFollower } from "../src/sessions/pr-follow.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

function makeMemorySource(intent: "job" | "pr_follow", customType: "gooko-job" | "gooko-pr-follow") {
  const pendingByConv = new Map<string, string[]>();
  const claimedByConv = new Map<string, string[]>();
  const deliveredIds: string[] = [];
  const releasedIds: string[] = [];

  const source: BackgroundSource & {
    enqueue(convId: string, id: string): void;
    deliveredIds: string[];
    releasedIds: string[];
    claimed(convId: string): string[];
  } = {
    intent,
    deliveredIds,
    releasedIds,
    enqueue(convId: string, id: string) {
      const list = pendingByConv.get(convId) ?? [];
      list.push(id);
      pendingByConv.set(convId, list);
    },
    claimed(convId: string) {
      return [...(claimedByConv.get(convId) ?? [])];
    },
    pending(convId: string) {
      return (pendingByConv.get(convId)?.length ?? 0) > 0;
    },
    claim(convId: string): BackgroundClaim | undefined {
      const ids = pendingByConv.get(convId);
      if (!ids || ids.length === 0) return undefined;
      pendingByConv.delete(convId);
      claimedByConv.set(convId, [...(claimedByConv.get(convId) ?? []), ...ids]);
      return {
        intent,
        customType,
        content: `[${intent}] ${ids.join(",")}`,
        display: true,
        commandDetails:
          intent === "job"
            ? { kind: "job", jobs: [{ id: "j1", description: "build", outcome: "exited with 0", exitCode: 0, failed: false }], failed: false }
            : { kind: "pr_follow", prNumbers: [42], failedChecks: 1, hasConflict: false, commentCount: 0, summaryBody: "CI failed" },
        ids: [...ids],
      };
    },
    delivered(convId: string, ids: readonly string[]) {
      deliveredIds.push(...ids);
      const cur = claimedByConv.get(convId) ?? [];
      claimedByConv.set(
        convId,
        cur.filter((id) => !ids.includes(id)),
      );
    },
    release(convId: string, ids: readonly string[]) {
      releasedIds.push(...ids);
      const cur = claimedByConv.get(convId) ?? [];
      claimedByConv.set(
        convId,
        cur.filter((id) => !ids.includes(id)),
      );
      const pending = pendingByConv.get(convId) ?? [];
      pendingByConv.set(convId, [...ids, ...pending]);
    },
    pendingConversations() {
      return [...pendingByConv.entries()].filter(([, ids]) => ids.length > 0).map(([id]) => id);
    },
  };
  return source;
}

describe("BackgroundPump delivery, release events, slot cap & projection", () => {
  it("coalesces multiple ready sources into one wake_claim batch and confirms each via onEntriesPersisted", () => {
    const dir = scratch("pump-coalesce");
    const store = testStore(join(dir, "app.sqlite"));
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
      store.addNote(TEST_MAIN, "Session finished cleanly", "sess-a", "action");

      const gate = new WakeGate({
        isArchived: () => false,
        awaitingOwnerInput: () => false,
        isRunning: () => false,
        isBusy: () => false,
      });
      const notes = new NotesBackgroundSource({
        store,
        isRunning: () => false,
        waitingForBatch: () => false,
        onBeforeClaim: () => undefined,
        onNotesDelivered: () => undefined,
        debounceMs: 0,
      });
      const jobsSrc = makeMemorySource("job", "gooko-job");
      jobsSrc.enqueue(TEST_MAIN, "job-1");

      let seq = 0;
      const recorded: Array<{ key: string; intent: string }> = [];
      const deliveredKeys: string[] = [];
      let bgStarted = 0;

      const pump = new BackgroundPump({
        gate,
        isBusyForClaim: () => false,
        beginBackgroundRun: () => {
          bgStarted += 1;
          return true;
        },
        cancelBackgroundRunIfStarting: () => undefined,
        recordCommand: (key, _id, claim) => recorded.push({ key, intent: claim.intent }),
        markCommandDelivered: (key) => deliveredKeys.push(key),
        wakePi: async () => true,
        sessionOwnerOf: () => undefined,
        isStopped: () => false,
        nextCommandKey: (intent) => `k-${intent}-${++seq}`,
        scheduleTimers: false,
      })
        .register(notes)
        .register(jobsSrc);

      const res = pump.handleWakeClaim(TEST_MAIN, true);
      assert.equal(bgStarted, 1);
      assert.equal(res.messages.length, 2);
      assert.equal(res.messages[0]?.customType, "gooko-notes");
      assert.equal(res.messages[1]?.customType, "gooko-job");
      assert.equal(recorded.length, 2);
      assert.equal(pump.hasInFlightClaims(TEST_MAIN), true);

      // Persist both custom_messages -> both sources mark delivered and commands become delivered.
      pump.onEntriesPersisted(
        TEST_MAIN,
        res.messages.map((m) => ({ type: "custom_message", customType: m.customType, content: m.content, display: m.display, details: m.details })),
      );
      assert.equal(pump.hasInFlightClaims(TEST_MAIN), false);
      assert.deepEqual(jobsSrc.deliveredIds, ["job-1"]);
      assert.equal(deliveredKeys.length, 2);
      assert.equal(store.pendingNoteSubjects(TEST_MAIN, { actionOnly: true }).length, 0);
      pump.dispose();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("releases claimed items and clears startingRun on send_message_error, settled, and exit", () => {
    for (const reason of ["send_message_error", "settled", "exit"] as const) {
      let starting = false;
      const cancelledKeys: string[] = [];
      const gate = new WakeGate({
        isArchived: () => false,
        awaitingOwnerInput: () => false,
        isRunning: () => starting,
        isBusy: () => starting,
      });
      const jobsSrc = makeMemorySource("job", "gooko-job");
      jobsSrc.enqueue("s1", "j-1");

      const pump = new BackgroundPump({
        gate,
        isBusyForClaim: () => false,
        beginBackgroundRun: () => {
          starting = true;
          return true;
        },
        cancelBackgroundRunIfStarting: () => {
          starting = false;
        },
        recordCommand: () => undefined,
        markCommandCancelled: (key) => cancelledKeys.push(key),
        wakePi: async () => true,
        sessionOwnerOf: () => TEST_USER,
        isStopped: () => false,
        scheduleTimers: false,
      }).register(jobsSrc);

      const claimed = pump.handleWakeClaim("s1", true);
      assert.equal(claimed.messages.length, 1);
      assert.equal(starting, true);
      assert.equal(jobsSrc.pending("s1"), false);

      const released = pump.releaseUnpersisted("s1", reason);
      assert.equal(released, 1);
      assert.equal(jobsSrc.pending("s1"), true, `reason=${reason} must restore job to pending`);
      assert.deepEqual(jobsSrc.releasedIds, ["j-1"]);
      assert.equal(cancelledKeys.length, 1);
      assert.equal(pump.hasInFlightClaims("s1"), false);
      if (reason === "send_message_error") {
        assert.equal(starting, false, "send_message_error must clear startingRun");
      }
      pump.dispose();
    }
  });

  it("enforces session concurrency cap atomically and wakes waiting session on slotFreed(userId)", async () => {
    const MAX_SLOTS = 2;
    const running = new Set<string>(["s1", "s2"]);
    const starting = new Set<string>();
    const woken: string[] = [];

    const activeCount = () => new Set([...running, ...starting]).size;

    const gate = new WakeGate({
      isArchived: () => false,
      awaitingOwnerInput: () => false,
      isRunning: (id) => running.has(id) || starting.has(id),
      sessionSlotFree: (id) => running.has(id) || starting.has(id) || activeCount() < MAX_SLOTS,
      isBusy: () => false,
    });
    const jobsSrc = makeMemorySource("job", "gooko-job");
    jobsSrc.enqueue("s3", "j-s3");

    const pump = new BackgroundPump({
      gate,
      isBusyForClaim: () => false,
      beginBackgroundRun: (id) => {
        if (running.has(id) || starting.has(id) || activeCount() >= MAX_SLOTS) return false;
        starting.add(id);
        return true;
      },
      cancelBackgroundRunIfStarting: (id) => starting.delete(id),
      recordCommand: () => undefined,
      wakePi: async (id) => {
        const res = pump.handleWakeClaim(id, true);
        if (res.messages.length === 0) return false;
        woken.push(id);
        return true;
      },
      sessionOwnerOf: () => TEST_USER,
      isStopped: () => false,
      scheduleTimers: false,
    }).register(jobsSrc);

    // 2 slots already occupied -> s3 must stay blocked (`no_slot`), zero wakes.
    pump.poke("s3");
    await Promise.resolve();
    assert.deepEqual(woken, []);
    assert.equal(activeCount(), 2);

    // s1 finishes and frees its slot -> slotFreed(TEST_USER) wakes s3!
    running.delete("s1");
    pump.slotFreed(TEST_USER);
    await Promise.resolve();
    assert.deepEqual(woken, ["s3"]);
    assert.equal(starting.has("s3"), true);
    assert.equal(activeCount(), 2);
    pump.dispose();
  });

  it("reconciles claimed Jobs and PrFollower state against persisted entries on boot", async () => {
    const dir = scratch("pump-boot-reconcile");
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const T0 = Date.UTC(2026, 10, 1, 10);
    const prUrl = "https://github.com/acme/app/pull/77";
    try {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s-boot",
        kind: "session",
        cwd: dir,
        title: "Boot Session",
        status: "ready",
        branch: "me/boot",
        workspaces: [{ repo: dir, name: "app", path: dir, git: true, worktree: true, branch: "me/boot", base: "origin/main", primary: true }],
      });
      const row = store.conversation("s-boot")!;

      const jobs1 = new Jobs({ home, store, host: { launchEnv: () => ({}), isRunning: () => false }, mergeMs: 0, pollMs: 50, now: () => T0 });
      jobs1.start();
      const jA = jobs1.run(row, { command: "echo a", description: "job-a" });
      const jB = jobs1.run(row, { command: "echo b", description: "job-b" });
      for (let i = 0; i < 40; i += 1) {
        const list = jobs1.list(row);
        if (list.find((j) => j.id === jA.id)?.state !== "running" && list.find((j) => j.id === jB.id)?.state !== "running") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      // Claim both jobs, persist ONLY jA in entries, then simulate server crash before jB persists.
      const jobClaim = jobs1.claim("s-boot");
      assert.ok(jobClaim && jobClaim.ids.length === 2);
      store.appendEntries("s-boot", [
        {
          id: "e-job-a",
          type: "custom_message",
          customType: "gooko-job",
          content: "job a",
          display: true,
          details: { commandKey: "bg-job-a", deliveryIds: [jA.id] },
        } as { id: string },
      ]);
      jobs1.stop();

      // Also create a claimed PrFollower round that did NOT persist before crash.
      let failing = false;
      const pr1 = new PrFollower({
        home,
        store,
        host: { lastTurnActor: () => undefined },
        setPrSummary: () => undefined,
        now: () => T0,
        findPr: async () => ({ number: 77, url: prUrl, state: "OPEN", draft: false }),
        snapshot: async () => ({
          number: 77,
          url: prUrl,
          state: "OPEN",
          head: "sha1",
          mergeable: "MERGEABLE",
          reviewDecision: "REVIEW_REQUIRED",
          viewer: "me",
          author: "me",
          createdAt: 0,
          complete: true,
          checks: [{ name: "build", result: failing ? "FAILURE" : "SUCCESS", url: "https://example.com/run/77", at: T0 - 120_000 }],
          threads: [],
          reviews: [],
          comments: [],
        }),
      });
      // Following is opt-in: its person turned it on.
      pr1.setEnabled("s-boot", true);
      await pr1.checkSession(row, []);
      failing = true;
      await pr1.checkSession(row, []);
      const prClaim = pr1.claim("s-boot");
      assert.ok(prClaim && prClaim.ids.length === 1);

      // Boot fresh instances and reconcile against SQLite entries (`jobs2.start()` loads disk records + runs `reconcileOnBoot`).
      const jobs2 = new Jobs({ home, store, host: { launchEnv: () => ({}), isRunning: () => false }, mergeMs: 0, pollMs: 50, now: () => T0 + 1_000 });
      try {
        jobs2.start();
        // jA was persisted -> committed (`told: true`); jB was NOT persisted -> released back to pending!
        assert.equal(jobs2.pending("s-boot"), true);
        const reClaimedJobs = jobs2.claim("s-boot");
        assert.deepEqual(reClaimedJobs?.ids, [jB.id]);
      } finally {
        jobs2.stop();
      }

      const pr2 = new PrFollower({
        home,
        store,
        host: { lastTurnActor: () => undefined },
        setPrSummary: () => undefined,
        now: () => T0 + 1_000,
      });
      pr2.reconcileOnBoot();
      // Unpersisted PR round -> released back to pending!
      assert.equal(pr2.pending("s-boot"), true);
      const reClaimedPr = pr2.claim("s-boot");
      assert.deepEqual(reClaimedPr?.ids, prClaim.ids);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("decorates persisted gooko-job and gooko-pr-follow custom_messages with structured from & details via commands", () => {
    const dir = scratch("pump-projection");
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    try {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s-proj",
        kind: "session",
        cwd: dir,
        title: "Projection Session",
        status: "ready",
      });
      const gate = new WakeGate({
        isArchived: () => false,
        awaitingOwnerInput: () => false,
        isRunning: () => false,
        isBusy: () => false,
      });
      const pump = createHostBackgroundPump(
        store,
        {
          isBusyForBackgroundClaim: () => false,
          beginBackgroundRun: () => "run_proj",
          cancelBackgroundRunIfStarting: () => undefined,
          internal: async () => true,
        },
        gate,
        { isStopped: () => false },
      );
      const jobSrc = makeMemorySource("job", "gooko-job");
      const prSrc = makeMemorySource("pr_follow", "gooko-pr-follow");
      jobSrc.enqueue("s-proj", "j1");
      prSrc.enqueue("s-proj", "pr1");
      pump.register(jobSrc).register(prSrc);

      const claimed = pump.handleWakeClaim("s-proj", true);
      assert.equal(claimed.messages.length, 2);
      const entries = claimed.messages.map(
        (m, idx) =>
          ({
            id: `cm-${idx}`,
            type: "custom_message",
            customType: m.customType,
            content: m.content,
            display: m.display,
            details: m.details,
          }) as { id: string },
      );
      store.appendEntries("s-proj", entries);
      pump.onEntriesPersisted("s-proj", entries);

      const projected = projectEntries(home, store, "s-proj", store.entriesAfter("s-proj", 0));
      const jobEntry = projected.find((e) => e.id === "cm-0");
      const prEntry = projected.find((e) => e.id === "cm-1");
      assert.equal(jobEntry?.kind, "trigger");
      assert.equal(jobEntry?.intent, "job");
      assert.equal(jobEntry?.name, "Background command");
      assert.deepEqual(jobEntry?.details, {
        kind: "job",
        jobs: [{ id: "j1", description: "build", outcome: "exited with 0", exitCode: 0, failed: false }],
        failed: false,
      });
      assert.equal(prEntry?.kind, "trigger");
      assert.equal(prEntry?.intent, "pr_follow");
      assert.equal(prEntry?.name, "PR follow-up");
      assert.deepEqual(prEntry?.details, {
        kind: "pr_follow",
        prNumbers: [42],
        failedChecks: 1,
        hasConflict: false,
        commentCount: 0,
        summaryBody: "CI failed",
      });
      pump.dispose();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("commits PrFollower pendingRound when late boot sync delivers it and never clobbers delivered() during async checkSession", async () => {
    const dir = scratch("pump-pr-races");
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const T0 = Date.UTC(2026, 10, 1, 10);
    const prUrl = "https://github.com/acme/app/pull/88";
    try {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s-pr-race",
        kind: "session",
        cwd: dir,
        title: "PR Race",
        status: "ready",
        branch: "me/pr-race",
        workspaces: [{ repo: dir, name: "app", path: dir, git: true, worktree: true, branch: "me/pr-race", base: "origin/main", primary: true }],
      });
      const row = store.conversation("s-pr-race")!;
      let failing = false;
      let releaseSnap: (() => void) | undefined;
      let holdSnap = false;

      const makeFollower = () =>
        new PrFollower({
          home,
          store,
          host: { lastTurnActor: () => undefined },
          setPrSummary: () => undefined,
          now: () => T0 + 20 * 60_000,
          findPr: async () => ({ number: 88, url: prUrl, state: "OPEN", draft: false }),
          snapshot: async () => {
            if (holdSnap) {
              await new Promise<void>((resolve) => {
                releaseSnap = resolve;
              });
            }
            return {
              number: 88,
              url: prUrl,
              state: "OPEN",
              head: "sha1",
              mergeable: "MERGEABLE",
              reviewDecision: "REVIEW_REQUIRED",
              viewer: "me",
              author: "me",
              createdAt: 0,
              complete: true,
              checks: [{ name: "ci / lint", result: failing ? "FAILURE" : "SUCCESS", url: "https://example.com/run/88", at: T0 }],
              threads: [],
              reviews: [],
              comments: [],
            };
          },
        });

      const pr1 = makeFollower();
      // Following is opt-in: its person turned it on.
      pr1.setEnabled("s-pr-race", true);
      await pr1.checkSession(row, []);
      failing = true;
      await pr1.checkSession(row, []);
      const claim1 = pr1.claim("s-pr-race");
      assert.ok(claim1 && claim1.ids.length === 1);

      // 1. Crash-before-SQLite-sync: boot reconcile releases claimedRound -> pendingRound, then late JSONL sync calls delivered().
      const pr2 = makeFollower();
      pr2.reconcileOnBoot();
      assert.equal(pr2.pending("s-pr-race"), true);
      pr2.delivered("s-pr-race", claim1.ids);
      assert.equal(pr2.pending("s-pr-race"), false, "delivered() must commit matching pendingRound and prevent duplicate wake");

      // 2. Concurrent checkSession while claimedRound delivers mid-snapshot must NOT overwrite freshly committed seen keys!
      const pr3 = makeFollower();
      // Reset state to simulate a fresh failure round in flight while checkSession awaits GitHub.
      store.kvSet("pr-follow:s-pr-race", JSON.stringify({ on: true, prs: { [prUrl]: { ids: [], head: "sha1", headAt: T0 } }, wakes: [] }));
      await pr3.checkSession(row, []);
      const claim2 = pr3.claim("s-pr-race");
      assert.ok(claim2);
      holdSnap = true;
      const inFlightCheck = pr3.checkSession(row, []);
      await Promise.resolve();
      await Promise.resolve();
      // While checkSession is awaiting snapshot(), the claimed round lands and commits `ci / lint`!
      pr3.delivered("s-pr-race", claim2.ids);
      releaseSnap?.();
      await inFlightCheck;
      assert.equal(pr3.pending("s-pr-race"), false, "checkSession must assess against fresh post-await state and not re-publish committed feedback");
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles send_message_error backoff, repoke during #waking, 0ms readyInMs boundary, and handleWakeClaim throw rollback", async () => {
    const scheduled: Array<{ id: string; delay: number }> = [];
    const slotScans: Array<{ userId: string; exclude?: string }> = [];
    let starting = false;
    let wakeCalls = 0;
    let resolveWake: ((ran: boolean) => void) | undefined;
    let throwOnRecord = false;
    let flakyReady = false;

    const gate = new WakeGate({
      isArchived: () => false,
      awaitingOwnerInput: () => false,
      isRunning: () => starting,
      isBusy: () => starting,
    });
    const jobsSrc = makeMemorySource("job", "gooko-job");
    // Source that reports pending()=false on first check and readyInMs()=0 (1ms clock boundary simulation).
    const boundarySrc: BackgroundSource = {
      intent: "pr_follow",
      pending: () => flakyReady,
      readyInMs: () => (flakyReady ? 0 : undefined),
      claim: () => undefined,
      delivered: () => undefined,
      release: () => undefined,
    };

    const pump = new BackgroundPump({
      gate,
      isBusyForClaim: () => false,
      beginBackgroundRun: () => {
        starting = true;
        return true;
      },
      cancelBackgroundRunIfStarting: (id) => {
        starting = false;
        slotScans.push({ userId: TEST_USER, exclude: id });
      },
      recordCommand: () => {
        if (throwOnRecord) throw new Error("disk full");
      },
      wakePi: () => {
        wakeCalls += 1;
        return new Promise<boolean>((resolve) => {
          resolveWake = resolve;
        });
      },
      sessionOwnerOf: (id) => (id === "s1" ? TEST_USER : undefined),
      isStopped: () => false,
      retryMs: 100,
      scheduleTimers: false,
      onScheduleTimer: (id, delay) => scheduled.push({ id, delay }),
    })
      .register(jobsSrc)
      .register(boundarySrc);

    // 1. handleWakeClaim throw rolls back claimed items and clears startingRun.
    jobsSrc.enqueue("main_u1", "j-throw");
    throwOnRecord = true;
    assert.throws(() => pump.handleWakeClaim("main_u1", true), /disk full/);
    throwOnRecord = false;
    assert.equal(starting, false, "throw in recordCommand must clear startingRun");
    assert.equal(jobsSrc.pending("main_u1"), true, "throw in recordCommand must release claimed job");

    // 2. send_message_error on non-session (`main_u1`) arms exponential backoff (never strands!) and on session excludes self from slotFreed.
    const claimed = pump.handleWakeClaim("main_u1", true);
    assert.equal(claimed.messages.length, 1);
    pump.releaseUnpersisted("main_u1", "send_message_error");
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0]?.id, "main_u1");
    assert.equal(scheduled[0]?.delay, 100);
    // Second consecutive failure doubles backoff to 200ms.
    pump.handleWakeClaim("main_u1", true);
    pump.releaseUnpersisted("main_u1", "send_message_error");
    assert.equal(scheduled[1]?.delay, 200);
    assert.equal(slotScans[slotScans.length - 1]?.exclude, "main_u1");

    // 3. New work arriving while `#waking` triggers `#repoke` when in-flight wakePi finishes empty.
    jobsSrc.enqueue("s1", "j-repoke");
    pump.poke("s1");
    assert.equal(wakeCalls, 1);
    // While wake #1 is in flight, a second job arrives -> sets #repoke.
    jobsSrc.enqueue("s1", "j-repoke-2");
    pump.poke("s1");
    assert.equal(wakeCalls, 1);
    // Wake #1 resolves true without claiming anything -> #repoke immediately triggers wake #2!
    resolveWake?.(true);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(wakeCalls, 2);
    resolveWake?.(true);
    await Promise.resolve();

    // 4. 1ms clock-boundary (`pending()=false` while `readyInMs()=0`) schedules timer instead of dropping.
    flakyReady = false;
    const zeroBoundaryPump = new BackgroundPump({
      gate,
      isBusyForClaim: () => false,
      beginBackgroundRun: () => true,
      cancelBackgroundRunIfStarting: () => undefined,
      recordCommand: () => undefined,
      wakePi: async () => true,
      sessionOwnerOf: () => undefined,
      isStopped: () => false,
      scheduleTimers: false,
      onScheduleTimer: (id, delay) => scheduled.push({ id, delay }),
    }).register({
      intent: "job",
      pending: () => false,
      readyInMs: () => 0,
      claim: () => undefined,
      delivered: () => undefined,
      release: () => undefined,
    });
    const beforeLen = scheduled.length;
    zeroBoundaryPump.poke("s-edge");
    assert.equal(scheduled.length, beforeLen + 1);
    assert.deepEqual(scheduled[scheduled.length - 1], { id: "s-edge", delay: 0 });
    zeroBoundaryPump.dispose();
    pump.dispose();
  });

  it("formats NotesBackgroundSource wake prompt with CARDS_SHOWN + local time and demotes owner-overtaken notes", () => {
    const dir = scratch("pump-notes-source");
    const store = testStore(join(dir, "app.sqlite"));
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
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s-overtaken",
        kind: "session",
        cwd: dir,
        title: "Overtaken",
        status: "ready",
      });
      let beforeClaimCalls = 0;
      const notes = new NotesBackgroundSource({
        store,
        isRunning: () => false,
        waitingForBatch: () => false,
        onBeforeClaim: () => {
          beforeClaimCalls += 1;
        },
        onNotesDelivered: () => undefined,
        debounceMs: 0,
      });

      // 1. Null-subject action note is detected by hasUnclaimedActionNotes and formatted with wake header + current time.
      store.addNote(TEST_MAIN, "System maintenance notice", undefined, "action");
      assert.equal(notes.pending(TEST_MAIN), true);
      const claim1 = notes.claim(TEST_MAIN);
      assert.ok(claim1);
      assert.match(claim1.content, /Background updates requiring your attention \(current time:/);
      assert.equal(beforeClaimCalls, 1);
      notes.delivered(TEST_MAIN, claim1.ids);

      // 2. Card-carrying note appends CARDS_SHOWN guidance so the assistant does not repeat the card.
      store.appendEntries("s-overtaken", [
        { id: "a-1", type: "message", message: { role: "assistant", content: [{ type: "text", text: "Built cleanly." }], stopReason: "stop" } } as {
          id: string;
        },
      ]);
      store.addNote(TEST_MAIN, 'Session "Overtaken" (s-overtaken) stopped.', "s-overtaken", "action", {
        kind: "session",
        conversationId: "s-overtaken",
        title: "Overtaken",
        state: "done",
        fromSeq: 0,
        toSeq: store.lastSeq("s-overtaken"),
      });
      const claim2 = notes.claim(TEST_MAIN);
      assert.ok(claim2);
      assert.match(claim2.content, /Do not repeat or summarize it/);
      assert.equal(beforeClaimCalls, 2);
      notes.delivered(TEST_MAIN, claim2.ids);

      // 3. Owner-overtaken action note: takeNotes downgrades to info in SQLite, does NOT call onBeforeClaim, and pending() becomes false!
      store.addNote(TEST_MAIN, 'Session "Overtaken" (s-overtaken) stopped. Waiting.', "s-overtaken", "action");
      store.appendEntries("s-overtaken", [
        {
          id: "u-later",
          type: "message",
          timestamp: new Date(Date.now() + 5_000).toISOString(),
          message: { role: "user", content: [{ type: "text", text: "I took over directly" }] },
        } as { id: string },
      ]);
      assert.equal(notes.pending(TEST_MAIN), true);
      const emptyClaim = notes.claim(TEST_MAIN);
      assert.equal(emptyClaim, undefined);
      assert.equal(beforeClaimCalls, 2, "empty wake claim must not clear batch tracking");
      assert.equal(notes.pending(TEST_MAIN), false, "owner-overtaken action note must be demoted so pump stops re-poking");
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("notes whose wake failed wait for no batch the second time", () => {
    const dir = scratch("pump-notes-release");
    const store = testStore(join(dir, "app.sqlite"));
    try {
      store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: TEST_MAIN, kind: "main", cwd: dir, title: "Main", status: "ready" });
      const notes = new NotesBackgroundSource({
        store,
        isRunning: () => false,
        waitingForBatch: () => true,
        onBeforeClaim: () => undefined,
        onNotesDelivered: () => undefined,
        debounceMs: 0,
      });
      store.addNote(TEST_MAIN, "Session stopped on an error.", "s1", "action");
      notes.noteArrived(TEST_MAIN, { urgent: true });
      const claim = notes.claim(TEST_MAIN);
      assert.ok(claim);
      notes.release(TEST_MAIN, claim.ids);
      assert.equal(notes.pending(TEST_MAIN), true);
      // The person writes before the retry and reads them on their turn; a later result waits for its batch as usual.
      notes.delivered(TEST_MAIN, claim.ids);
      store.addNote(TEST_MAIN, "Session stopped.", "s2", "action");
      assert.equal(notes.pending(TEST_MAIN), false);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ConversationHost rejects unready Pi in beginBackgroundRun, never swallows repeat send_message errors, and records system actor", async () => {
    const dir = scratch("pump-host-integration");
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const scriptPath = join(dir, "scripted-pi.mjs");
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(sessionFile, "");
    writeFileSync(
      scriptPath,
      [
        'import { createInterface } from "node:readline";',
        `const SESSION_FILE = ${JSON.stringify(sessionFile)};`,
        "const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
        'createInterface({ input: process.stdin }).on("line", (line) => {',
        "  const msg = JSON.parse(line);",
        '  if (msg.type === "get_state") return out({ type: "response", id: msg.id, command: "get_state", success: true, data: { sessionFile: SESSION_FILE, isStreaming: false, isCompacting: false, model: { provider: "t", id: "m" }, thinkingLevel: "low" } });',
        '  if (msg.type === "get_entries") return out({ type: "response", id: msg.id, command: "get_entries", success: true, data: { entries: [] } });',
        '  if (msg.type === "prompt" && msg.message === "/gooko-wake") {',
        '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "handled" } });',
        '    out({ type: "extension_error", extensionPath: "gooko-bridge", event: "send_message", error: "same _prepareRun error" });',
        "    return;",
        "  }",
        '  if (msg.type === "prompt" && msg.message === "/trigger-bg-turn") {',
        '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "handled" } });',
        '    out({ type: "agent_start" });',
        '    out({ type: "agent_settled", aborted: false });',
        "    return;",
        "  }",
        '  out({ type: "response", id: msg.id, command: msg.type, success: true, data: {} });',
        "});",
      ].join("\n"),
    );

    const releases: string[] = [];
    const settledActors: string[][] = [];
    const host = new ConversationHost(home, store, {
      model: "t/m",
      prepare: async (_argv, env) => ({ argv: [process.execPath, scriptPath], env }),
    });
    host.setHooks({
      backgroundRelease: (id, reason) => releases.push(`${id}:${reason}`),
      settled: (_row, run) => settledActors.push(run.actors.map((a) => a.kind)),
    });

    try {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s-host",
        kind: "session",
        cwd: dir,
        title: "Host",
        status: "ready",
      });
      store.setSessionFile("s-host", sessionFile);

      // 1. Before Pi is started/ready, beginBackgroundRun MUST return undefined (guards exit-before-stdout-data race).
      assert.equal(host.beginBackgroundRun("s-host"), undefined);

      // Boot Pi via internal call, then verify TWO consecutive identical `extension_error(event: "send_message")`
      // events BOTH trigger `backgroundRelease` and clear `startingRun` (never swallowed by dedupeExtensionErrors!).
      assert.equal(await host.internal("s-host", "/gooko-wake"), true);
      for (let i = 0; i < 40 && releases.length < 1; i += 1) await new Promise((r) => setTimeout(r, 15));
      assert.equal(releases.length, 1);
      assert.equal(releases[0], "s-host:send_message_error");

      const bgRunId1 = host.beginBackgroundRun("s-host");
      assert.ok(bgRunId1);
      assert.equal(host.isRunning("s-host"), true);
      assert.equal(await host.internal("s-host", "/gooko-wake"), true);
      for (let i = 0; i < 40 && (releases.length < 2 || host.isRunning("s-host")); i += 1) await new Promise((r) => setTimeout(r, 15));
      assert.equal(releases.length, 2, "repeat identical send_message error must NOT be swallowed");
      assert.equal(host.isRunning("s-host"), false, "repeat send_message error must still clear startingRun");

      // 2. Successful background turn (`beginBackgroundRun` + command bound to run_id + `agent_start` + `agent_settled`) records `{ kind: "system" }` actor!
      const bgRunId2 = host.beginBackgroundRun("s-host");
      assert.ok(bgRunId2);
      store.recordCommand("bg-cmd-2", "s-host", { type: "prompt", message: "job done" }, { origin: "system", intent: "job", runId: bgRunId2 });
      store.setCommandState("bg-cmd-2", "sent", undefined, "started");
      assert.equal(await host.internal("s-host", "/trigger-bg-turn"), true);
      for (let i = 0; i < 40 && settledActors.length < 1; i += 1) await new Promise((r) => setTimeout(r, 15));
      assert.deepEqual(settledActors, [["system"]]);
      assert.equal(host.lastTurnActor("s-host")?.kind, "system");
    } finally {
      await host.drainAll();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
