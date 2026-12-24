// Unit & integration tests for the two-axis ProcessPhase + Run[] lifecycle, commands.run_id actor derivation,
// overlapping Run N settling / Run N+1 starting+streaming isolation, no idle flash,
// all `starting` exit paths, updateQueue run_id rebinding, #start early-throw recovery, and `only_if_running`.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { commitsSettled, saveAssistant } from "../src/assistant.ts";
import { ConversationStatusTracker } from "../src/attention/status.ts";
import {
  activeRunOf,
  beginStartingRun,
  cancelStartingRun,
  finishSettlingRun,
  hasActiveRun,
  hasSettlingRun,
  markActiveRunAborted,
  onRunAgentSettled,
  onRunAgentStart,
  type Run,
  runActorsFromCommands,
} from "../src/conversation-runs.ts";
import { ConversationHost } from "../src/conversations.ts";
import { type GookoDialogContext, handleGookoDialog } from "../src/gooko/dialog.ts";
import type { ClientContext } from "../src/protocol.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const TEST_CLIENT: ClientContext = {
  deviceId: "d1",
  userId: TEST_USER,
  role: "owner",
  deviceName: "Mac",
  isLocal: true,
  platform: "macos",
  language: "en",
  remoteAddress: "",
  connectedAt: 0,
  lastActiveAt: 0,
};

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!pred() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15));
  assert.equal(pred(), true, "timed out waiting for condition");
}

function writeScriptedPi(scriptPath: string, sessionFile: string): void {
  writeFileSync(
    scriptPath,
    [
      'import { createInterface } from "node:readline";',
      `const SESSION_FILE = ${JSON.stringify(sessionFile)};`,
      "let streaming = false;",
      "let entrySeq = 0;",
      "const entries = [];",
      "let steeringQueue = [];",
      "let followUpQueue = [];",
      "let holdNextGetEntries = false;",
      "let heldGetEntries = [];",
      "let settleOnClearQueue = false;",
      "let pendingSlowPrompt = null;",
      "const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
      "const flushHeldEntries = () => {",
      "  for (const req of heldGetEntries.splice(0)) {",
      '    out({ type: "response", id: req.id, command: "get_entries", success: true, data: { entries: [...entries] } });',
      "  }",
      "};",
      'createInterface({ input: process.stdin }).on("line", (line) => {',
      "  const msg = JSON.parse(line);",
      '  if (msg.type === "get_state") {',
      '    return out({ type: "response", id: msg.id, command: "get_state", success: true, data: { sessionFile: SESSION_FILE, isStreaming: streaming, isCompacting: false, model: { provider: "t", id: "m" }, thinkingLevel: "low" } });',
      "  }",
      '  if (msg.type === "get_entries") {',
      "    if (holdNextGetEntries) {",
      "      holdNextGetEntries = false;",
      "      heldGetEntries.push(msg);",
      "      return;",
      "    }",
      '    return out({ type: "response", id: msg.id, command: "get_entries", success: true, data: { entries: [...entries] } });',
      "  }",
      '  if (msg.type === "clear_queue") {',
      "    const s = steeringQueue;",
      "    const f = followUpQueue;",
      "    steeringQueue = [];",
      "    followUpQueue = [];",
      "    if (settleOnClearQueue && streaming) {",
      "      settleOnClearQueue = false;",
      "      streaming = false;",
      '      out({ type: "agent_settled", aborted: false });',
      "    }",
      '    return out({ type: "response", id: msg.id, command: "clear_queue", success: true, data: { steering: s, followUp: f } });',
      "  }",
      '  if (msg.type === "abort") {',
      '    out({ type: "response", id: msg.id, command: "abort", success: true, data: {} });',
      "    if (pendingSlowPrompt) {",
      "      const p = pendingSlowPrompt;",
      "      pendingSlowPrompt = null;",
      '      out({ type: "response", id: p.id, command: "prompt", success: false, error: "aborted" });',
      "    }",
      "    if (streaming) {",
      "      streaming = false;",
      '      out({ type: "agent_settled", aborted: true });',
      "    }",
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message === "/release-sync") {',
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "handled" } });',
      "    flushHeldEntries();",
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message === "/emit-bg-error") {',
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "handled" } });',
      '    out({ type: "extension_error", extensionPath: "gooko-bridge", event: "send_message", error: "bg failed" });',
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message === "/finish-run") {',
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "handled" } });',
      "    if (streaming) {",
      "      streaming = false;",
      '      out({ type: "agent_settled", aborted: false });',
      "    }",
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message === "/compact-cycle") {',
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "handled" } });',
      '    out({ type: "compaction_start", reason: "auto" });',
      '    setTimeout(() => out({ type: "compaction_end" }), 20);',
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message.includes("REFUSE_ME")) {',
      '    return out({ type: "response", id: msg.id, command: "prompt", success: false, error: "model refused" });',
      "  }",
      '  if (msg.type === "prompt" && msg.message.includes("DIRECT_SETTLE")) {',
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "started" } });',
      '    out({ type: "agent_settled", aborted: false });',
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message.includes("HOLD_UNTIL_ABORT")) {',
      "    pendingSlowPrompt = msg;",
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message.includes("SLOW_CLAIM_BG")) {',
      "    // Emit send_message extension_error WHILE prompt RPC is still in flight, then start & settle!",
      '    out({ type: "extension_error", extensionPath: "gooko-bridge", event: "send_message", error: "bg lost race" });',
      "    setTimeout(() => {",
      "      streaming = true;",
      '      out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "started" } });',
      '      out({ type: "agent_start" });',
      "      setTimeout(() => {",
      "        streaming = false;",
      '        out({ type: "agent_settled", aborted: false });',
      "      }, 25);",
      "    }, 25);",
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message.includes("OVERLAP_RUN1")) {',
      "    streaming = true;",
      "    holdNextGetEntries = true;",
      '    entries.push({ id: "e-" + (++entrySeq), type: "message", message: { role: "assistant", content: [{ type: "text", text: "Run 1 reply" }], stopReason: "stop" } });',
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "started" } });',
      '    out({ type: "agent_start" });',
      "    setTimeout(() => {",
      "      streaming = false;",
      '      out({ type: "agent_settled", aborted: false });',
      "    }, 20);",
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message.includes("OVERLAP_RUN2")) {',
      "    streaming = true;",
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "started" } });',
      '    out({ type: "agent_start" });',
      '    out({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Run 2 live draft" } });',
      "    // Release Run 1's held get_entries WHILE Run 2 is actively streaming!",
      "    setTimeout(() => flushHeldEntries(), 20);",
      "    setTimeout(() => {",
      "      streaming = false;",
      '      out({ type: "agent_settled", aborted: false });',
      "    }, 80);",
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message.includes("SETTLE_THEN_START")) {',
      "    // Sent during a run: that run settles (its sync held) and only later does Pi answer that this one started a new run.",
      "    streaming = false;",
      "    holdNextGetEntries = true;",
      '    out({ type: "agent_settled", aborted: false });',
      "    setTimeout(() => {",
      "      streaming = true;",
      '      out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "started" } });',
      '      out({ type: "agent_start" });',
      "      flushHeldEntries();",
      "    }, 1000);",
      "    return;",
      "  }",
      '  if (msg.type === "prompt" && msg.message.includes("HOLD_STREAMING")) {',
      '    if (msg.message.includes("SETTLE_ON_CLEAR")) settleOnClearQueue = true;',
      "    streaming = true;",
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "started" } });',
      '    out({ type: "agent_start" });',
      "    return;",
      "  }",
      '  if (msg.type === "prompt") {',
      "    if (streaming) {",
      '      if (msg.streamingBehavior === "steer") steeringQueue.push(msg.message);',
      "      else followUpQueue.push(msg.message);",
      '      out({ type: "queue_update", steering: [...steeringQueue], followUp: [...followUpQueue] });',
      '      return out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "queued" } });',
      "    }",
      "    streaming = true;",
      '    out({ type: "response", id: msg.id, command: "prompt", success: true, data: { disposition: "started" } });',
      '    out({ type: "agent_start" });',
      "    setTimeout(() => {",
      "      streaming = false;",
      '      out({ type: "agent_settled", aborted: false });',
      "    }, 25);",
      "    return;",
      "  }",
      '  out({ type: "response", id: msg.id, command: msg.type, success: true, data: {} });',
      "});",
    ].join("\n"),
  );
}

describe("Run state machine, commands.run_id actors, ConversationHost overlap & only_if_running", () => {
  it("derives settlement actors and decisionAnswerContinuation purely from commands.run_id (excluding cancelled/failed/interrupted)", () => {
    const dir = scratch("runs-run-actors");
    const store = testStore(join(dir, "app.sqlite"));
    try {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s1",
        kind: "session",
        cwd: dir,
        title: "S1",
        status: "ready",
      });

      // 1. Answer only -> owner(continuation: true), decisionAnswerContinuation = true.
      store.recordCommand("k-ans", "s1", { type: "answer", request: "q1", answers: [] }, { origin: "owner", intent: "answer", runId: "run_a" });
      store.setCommandState("k-ans", "sent", undefined, "started");
      assert.deepEqual(runActorsFromCommands(store.commandsForRun("run_a")), {
        actors: [{ kind: "owner", continuation: true }],
        decisionAnswerContinuation: true,
      });

      // 2. Secret resume -> owner(continuation: true), decisionAnswerContinuation = true.
      store.recordCommand("k-sec", "s1", { type: "prompt", message: "authorized" }, { origin: "system", intent: "secret_resume", runId: "run_b" });
      store.setCommandState("k-sec", "sent", undefined, "started");
      assert.deepEqual(runActorsFromCommands(store.commandsForRun("run_b")), {
        actors: [{ kind: "owner", continuation: true }],
        decisionAnswerContinuation: true,
      });

      // 3. Answer + plain owner chat in the SAME run -> plain owner overrides continuation, decisionAnswerContinuation = false.
      store.recordCommand("k-chat", "s1", { type: "follow_up", message: "actually change scope" }, { origin: "owner", intent: "chat", runId: "run_a" });
      store.setCommandState("k-chat", "sent", undefined, "queued");
      assert.deepEqual(runActorsFromCommands(store.commandsForRun("run_a")), {
        actors: [{ kind: "owner" }],
        decisionAnswerContinuation: false,
      });

      // 4. Cancelled and interrupted commands are excluded from commandsForRun!
      store.setCommandState("k-chat", "cancelled");
      assert.deepEqual(runActorsFromCommands(store.commandsForRun("run_a")), {
        actors: [{ kind: "owner", continuation: true }],
        decisionAnswerContinuation: true,
      });
      store.setCommandState("k-chat", "interrupted");
      assert.deepEqual(runActorsFromCommands(store.commandsForRun("run_a")), {
        actors: [{ kind: "owner", continuation: true }],
        decisionAnswerContinuation: true,
      });

      // 5. Peer assistant + background job -> distinct actors, decisionAnswerContinuation = false.
      store.recordCommand("k-peer", "s1", { type: "prompt", message: "do it" }, { origin: `assistant:${TEST_MAIN}`, intent: "peer", runId: "run_c" });
      store.recordCommand("k-job", "s1", { type: "prompt", message: "job ok" }, { origin: "system", intent: "job", runId: "run_c" });
      store.setCommandState("k-peer", "sent", undefined, "started");
      store.setCommandState("k-job", "sent", undefined, "started");
      assert.deepEqual(runActorsFromCommands(store.commandsForRun("run_c")), {
        actors: [{ kind: "assistant", conversationId: TEST_MAIN }, { kind: "system" }],
        decisionAnswerContinuation: false,
      });
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces at most one starting/streaming Run while permitting concurrent settling runs", () => {
    const runs: Run[] = [];
    const r1 = beginStartingRun(runs, "prompt", 10, "r1");
    assert.ok(r1);
    assert.equal(beginStartingRun(runs, "background", 10, "r-dup"), undefined);
    const s1 = onRunAgentStart(runs, 10);
    assert.equal(s1.run.id, "r1");
    assert.equal(s1.firstStart, true);
    const s1Retry = onRunAgentStart(runs, 12);
    assert.equal(s1Retry.run.id, "r1");
    assert.equal(s1Retry.firstStart, false);
    assert.equal(runs.length, 1);

    markActiveRunAborted(runs, { kind: "owner" });
    const settled1 = onRunAgentSettled(runs, ["k1"]);
    assert.equal(settled1?.id, "r1");
    assert.equal(settled1?.phase, "settling");
    assert.equal(hasSettlingRun(runs), true);
    assert.equal(hasActiveRun(runs), false);

    const r2 = beginStartingRun(runs, "prompt", 15, "r2");
    assert.ok(r2);
    assert.equal(r2.abortedBy, undefined, "Run 2 must not inherit Run 1's abortedBy");
    assert.equal(activeRunOf(runs)?.id, "r2");

    assert.equal(finishSettlingRun(runs, "r1")?.id, "r1");
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.id, "r2");
    assert.equal(cancelStartingRun(runs, { id: "r2" })?.id, "r2");
    assert.equal(runs.length, 0);
  });

  it("isolates true Run 1 settling / Run 2 streaming overlap, avoids same-chunk handoff leak, handles bgStarting claim, Stop during starting, and #start recovery", async () => {
    const dir = scratch("runs-host-overlap");
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const scriptPath = join(dir, "fake-agent.mjs");
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(sessionFile, "");
    writeScriptedPi(scriptPath, sessionFile);

    let failLaunchOnce = true;
    const settledRuns: Array<{ actors: string[]; aborted: boolean }> = [];
    const runningTransitions: boolean[] = [];
    const host = new ConversationHost(home, store, {
      model: "t/m",
      prepare: async (_argv, env) => ({ argv: [process.execPath, scriptPath], env }),
    });
    host.setHooks({
      launch: async () => {
        if (failLaunchOnce) {
          failLaunchOnce = false;
          throw new Error("simulated early launch failure");
        }
        return { agent: {}, env: {}, appendSystemPrompt: "" };
      },
      runningChanged: (id) => runningTransitions.push(host.isRunning(id)),
      settled: (_row, run) =>
        settledRuns.push({ actors: run.actors.map((a) => (a.kind === "assistant" ? `assistant:${a.conversationId}` : a.kind)), aborted: run.aborted }),
    });

    try {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s-runs",
        kind: "session",
        cwd: dir,
        title: "Session",
        status: "ready",
      });
      store.setSessionFile("s-runs", sessionFile);

      // 0. Early #start throw before the agent's process spawns MUST NOT leak `process: "starting"` (`isBusy` returns to false).
      const earlyFail = await host.command("k-early-fail", "s-runs", { type: "prompt", message: "first" }, undefined, { kind: "owner" });
      assert.equal(earlyFail.t, "ack");
      assert.equal(earlyFail.status, "failed");
      assert.equal(host.isBusy("s-runs"), false, "early #start failure must reset ProcessPhase to none");

      // 1. Prompt refused by Pi -> starting run exits cleanly and clears run_id.
      const refused = await host.command("k-refuse", "s-runs", { type: "prompt", message: "REFUSE_ME" }, undefined, { kind: "owner" });
      assert.equal(refused.t, "ack");
      assert.equal(refused.status, "failed");
      assert.equal(host.isRunning("s-runs"), false);
      assert.equal(host.isBusy("s-runs"), false);
      assert.equal(store.commandMetaBatch(["k-refuse"]).get("k-refuse")?.runId, null);

      // 2. Direct same-chunk response(started) + agent_settled -> exits starting AND does NOT leak handoff (`isBusy === false`)!
      const direct = await host.command("k-direct", "s-runs", { type: "prompt", message: "DIRECT_SETTLE" }, undefined, { kind: "owner" });
      assert.equal(direct.t, "ack");
      assert.equal(direct.status, "accepted");
      await waitFor(() => settledRuns.length >= 1 && !host.isBusy("s-runs"));
      assert.equal(host.isRunning("s-runs"), false);
      assert.equal(host.isBusy("s-runs"), false, "same-chunk response(started)+agent_settled must not leak handoff");
      assert.deepEqual(settledRuns[0]?.actors, ["owner"]);

      // 3. TRUE overlap: Run 1 enters `settling` (held at `get_entries`), Run 2 starts & streams `text_delta`,
      //    then Run 1's `get_entries` resolves WHILE Run 2 is still streaming!
      //    Verify Run 2's live draft survives Run 1's assistant-entry sync, Run 1 & Run 2 get isolated actors,
      //    and `runningTransitions` stays true once Run 2 begins!
      const r1Ack = await host.command(
        "k-run1",
        "s-runs",
        { type: "prompt", message: "OVERLAP_RUN1" },
        undefined,
        { kind: "assistant", conversationId: TEST_MAIN },
        false,
        { origin: `assistant:${TEST_MAIN}`, intent: "peer" },
      );
      assert.equal(r1Ack.t, "ack");
      assert.equal(r1Ack.status, "accepted");
      // Wait until Run 1 has left `streaming` (`isRunning` false) while STILL `settling` (`isBusy` true, `settledRuns.length === 1`).
      await waitFor(() => !host.isRunning("s-runs") && host.isBusy("s-runs"));
      assert.equal(settledRuns.length, 1, "Run 1 must still be in settling (held at get_entries)");

      runningTransitions.length = 0;
      const r2Ack = await host.command("k-run2", "s-runs", { type: "prompt", message: "OVERLAP_RUN2" }, undefined, { kind: "owner" });
      assert.equal(r2Ack.t, "ack");
      assert.equal(r2Ack.status, "accepted");
      // Wait for Run 1's held sync to finish WHILE Run 2 is still actively streaming!
      await waitFor(() => settledRuns.length >= 2);
      assert.equal(host.isRunning("s-runs"), true, "Run 2 must still be streaming when Run 1 finishes settling");
      const midSnap = host.snapshot("s-runs");
      assert.equal(midSnap.t, "snapshot");
      assert.ok(
        midSnap.draft.parts.some((b) => b.type === "text" && b.text.includes("Run 2 live draft")),
        "Run 1 settling sync must NOT wipe Run 2's live draft",
      );
      assert.equal(
        runningTransitions.every((v) => v === true),
        true,
        `Run 2 must never flash idle during Run 1 settle: ${JSON.stringify(runningTransitions)}`,
      );
      await waitFor(() => settledRuns.length >= 3 && !host.isBusy("s-runs"));
      assert.deepEqual(settledRuns[1]?.actors, [`assistant:${TEST_MAIN}`]);
      assert.deepEqual(settledRuns[2]?.actors, ["owner"]);
      assert.equal(host.lastTurnActor("s-runs")?.kind, "owner");

      // 4. Concurrent user prompt during `bgStarting` + `send_message_error` -> prompt claims the run without dropping `isRunning`!
      const bgId = host.beginBackgroundRun("s-runs");
      assert.ok(bgId);
      assert.equal(host.isRunning("s-runs"), true);
      runningTransitions.length = 0;
      const claimAck = await host.command("k-claim-bg", "s-runs", { type: "prompt", message: "SLOW_CLAIM_BG" }, undefined, { kind: "owner" });
      assert.equal(claimAck.t, "ack");
      assert.equal(claimAck.status, "accepted");
      assert.equal(
        runningTransitions.every((v) => v === true),
        true,
        "send_message_error during in-flight prompt must promote bg run instead of flashing idle",
      );
      await waitFor(() => settledRuns.length >= 4 && !host.isBusy("s-runs"));
      assert.deepEqual(settledRuns[3]?.actors, ["owner"]);

      // 5. Stop during `starting` (before prompt response arrives) -> exits `starting` cleanly!
      const holdPromise = host.command("k-hold-abort", "s-runs", { type: "prompt", message: "HOLD_UNTIL_ABORT" }, undefined, { kind: "owner" });
      await waitFor(() => host.isRunning("s-runs"));
      const abortAck = await host.command("k-abort-starting", "s-runs", { type: "abort" }, undefined, { kind: "owner" });
      assert.equal(abortAck.t, "ack");
      assert.equal(abortAck.status, "accepted");
      const holdRes = await holdPromise;
      assert.equal(holdRes.t, "ack");
      assert.equal(holdRes.status, "failed");
      await waitFor(() => !host.isRunning("s-runs") && !host.isBusy("s-runs"));

      // 6. ProcessPhase compacting -> ready cycle does not stick busy.
      assert.equal(await host.internal("s-runs", "/compact-cycle"), true);
      await waitFor(() => !host.isBusy("s-runs"));
    } finally {
      await host.drainAll();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tracks isOwnerDriving accurately and rebinds commands.run_id across updateQueue delete & mid-mutation start", async () => {
    const dir = scratch("runs-owner-and-queue");
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const scriptPath = join(dir, "fake-agent.mjs");
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(sessionFile, "");
    writeScriptedPi(scriptPath, sessionFile);

    const settledRuns: Array<{ actors: string[]; continuation: boolean }> = [];
    const host = new ConversationHost(home, store, {
      model: "t/m",
      prepare: async (_argv, env) => ({ argv: [process.execPath, scriptPath], env }),
    });
    host.setHooks({
      settled: (_row, run) =>
        settledRuns.push({
          actors: run.actors.map((a) => (a.kind === "assistant" ? `assistant:${a.conversationId}` : a.kind)),
          continuation: Boolean(run.decisionAnswerContinuation),
        }),
    });

    try {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s-q",
        kind: "session",
        cwd: dir,
        title: "Queue Session",
        status: "ready",
      });
      store.setSessionFile("s-q", sessionFile);

      // 1. Assistant peer starts Run 1 -> isOwnerDriving is false!
      assert.equal(host.isOwnerDriving("s-q"), false);
      const run1 = await host.command(
        "k-peer-1",
        "s-q",
        { type: "prompt", message: "HOLD_STREAMING" },
        undefined,
        { kind: "assistant", conversationId: TEST_MAIN },
        false,
        { origin: `assistant:${TEST_MAIN}`, intent: "peer" },
      );
      assert.equal(run1.t, "ack");
      assert.equal(run1.status, "accepted");
      assert.equal(host.isOwnerDriving("s-q"), false);

      // 2. Owner queues a follow-up into Run 1 -> isOwnerDriving becomes true, then deleting it via updateQueue turns it back to false!
      const qOwner = await host.command("k-q-owner", "s-q", { type: "follow_up", message: "owner follow up" }, TEST_CLIENT, { kind: "owner" });
      assert.equal(qOwner.t, "ack");
      assert.equal(qOwner.status, "accepted");
      assert.equal(host.isOwnerDriving("s-q"), true);
      const snapWithQ = host.snapshot("s-q");
      assert.equal(snapWithQ.t, "snapshot");
      const qItem = snapWithQ.draft.dock?.queue.find((q) => q.text === "owner follow up");
      assert.ok(qItem);
      const delRes = await host.updateQueue("s-q", { action: "delete", itemId: qItem.id });
      assert.equal(delRes.ok, true);
      assert.equal(delRes.alreadySent, false);
      assert.equal(host.isOwnerDriving("s-q"), false, "deleted owner follow-up must no longer count as owner driving");

      assert.equal(await host.internal("s-q", "/finish-run"), true);
      await waitFor(() => settledRuns.length >= 1 && !host.isBusy("s-q"));
      assert.deepEqual(settledRuns[0]?.actors, [`assistant:${TEST_MAIN}`]);

      // 3. Answer continuation run -> isOwnerDriving is false (owner only answered a card, not taking over).
      store.attention.open({
        id: "call-1",
        conversationId: "s-q",
        kind: "question",
        payload: {
          callId: "call-1",
          questions: [{ id: "call-1:0", callId: "call-1", index: 0, question: "Ok?", kind: "approval", multiSelect: false, options: [] }],
        },
      });
      const ansRun = await host.command(
        "k-ans-run",
        "s-q",
        { type: "answer", request: "call-1", answers: [{ question: "Ok?", answer: "HOLD_STREAMING" }] },
        TEST_CLIENT,
        { kind: "owner", continuation: true },
      );
      assert.equal(ansRun.t, "ack");
      assert.equal(ansRun.status, "accepted");
      assert.equal(host.isOwnerDriving("s-q"), false, "answer continuation must NOT mark isOwnerDriving");
      assert.equal(await host.internal("s-q", "/finish-run"), true);
      await waitFor(() => settledRuns.length >= 2 && !host.isBusy("s-q"));
      assert.equal(settledRuns[1]?.continuation, true);

      // 4. Mid-mutation settle in updateQueue: Run 1 (assistant) settles during clear_queue, so surviving owner item
      //    starts Run 2 (`disposition: "started"`) and binds `run_id` to Run 2 (NOT Run 1)!
      await host.command(
        "k-peer-2",
        "s-q",
        { type: "prompt", message: "HOLD_STREAMING SETTLE_ON_CLEAR" },
        undefined,
        { kind: "assistant", conversationId: TEST_MAIN },
        false,
        { origin: `assistant:${TEST_MAIN}`, intent: "peer" },
      );
      await host.command("k-q-drop", "s-q", { type: "follow_up", message: "drop me" }, TEST_CLIENT, { kind: "owner" });
      await host.command("k-q-start", "s-q", { type: "follow_up", message: "start run 2" }, TEST_CLIENT, { kind: "owner" });
      const snap2 = host.snapshot("s-q");
      assert.equal(snap2.t, "snapshot");
      const dropItem = snap2.draft.dock?.queue.find((q) => q.text === "drop me");
      assert.ok(dropItem);
      const mutRes = await host.updateQueue("s-q", { action: "delete", itemId: dropItem.id });
      assert.equal(mutRes.ok, true);
      await waitFor(() => settledRuns.length >= 4 && !host.isBusy("s-q"));
      assert.deepEqual(settledRuns[2]?.actors, [`assistant:${TEST_MAIN}`], "Run 1 must NOT claim drained surviving item");
      assert.deepEqual(settledRuns[3]?.actors, ["owner"], "Run 2 started during updateQueue must settle with owner actor");
    } finally {
      await host.drainAll();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("supports optional only_if_running on send_to_session and send_to_assistant (including dispatch-time TOCTOU)", async () => {
    const dir = scratch("runs-only-if-running");
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const scriptPath = join(dir, "fake-agent.mjs");
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(sessionFile, "");
    writeScriptedPi(scriptPath, sessionFile);
    const realHost = new ConversationHost(home, store, {
      model: "t/m",
      prepare: async (_argv, env) => ({ argv: [process.execPath, scriptPath], env }),
    });
    try {
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: TEST_MAIN,
        kind: "main",
        cwd: dir,
        title: "Gooko",
        status: "ready",
      });
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: "s-target",
        kind: "session",
        cwd: dir,
        title: "Target",
        status: "ready",
        followUp: false,
      });
      store.setSessionFile("s-target", sessionFile);
      const { assistant: scout } = saveAssistant(home, { userId: TEST_USER, name: "Scout" });
      store.upsertConversation({
        userId: TEST_USER,
        ownerConversation: TEST_MAIN,
        id: scout.conversationId,
        kind: "assistant",
        cwd: dir,
        title: scout.name,
        status: "ready",
        followUp: false,
      });

      const running = new Set<string>();
      const sent: string[] = [];
      const mainRow = store.conversation(TEST_MAIN)!;
      const ctx = {
        home,
        store,
        host: {
          isRunning: (id: string) => running.has(id),
          lastClient: () => undefined,
          command: async (key: string, id: string) => {
            sent.push(id);
            return { t: "ack", key, status: "accepted", disposition: "steered" };
          },
        },
        assistants: () => [scout],
        tasks: { finishedOf: () => undefined },
      } as unknown as GookoDialogContext;

      // 1. Idle target + only_if_running=true -> returns not_running, sends nothing, leaves followUp untouched!
      const idleSession = (await handleGookoDialog(ctx, mainRow, "send_to_session", {
        session: "s-target",
        message: "check branch",
        mode: "steer",
        only_if_running: true,
      })) as { sent: boolean; reason?: string };
      assert.equal(idleSession.sent, false);
      assert.equal(idleSession.reason, "not_running");
      assert.equal(sent.length, 0);
      assert.equal(store.conversation("s-target")?.followUp, false);

      const idlePeer = (await handleGookoDialog(ctx, mainRow, "send_to_assistant", {
        assistant: "scout",
        message: "adjust scope",
        mode: "steer",
        only_if_running: true,
      })) as { sent: boolean; reason?: string; assistant?: string };
      assert.equal(idlePeer.sent, false);
      assert.equal(idlePeer.reason, "not_running");
      assert.equal(idlePeer.assistant, scout.id);
      assert.equal(sent.length, 0);
      assert.equal(store.conversation(scout.conversationId)?.followUp, false);

      // 2. Running target + only_if_running=true -> delivers normally!
      running.add("s-target").add(scout.conversationId);
      const runningSession = (await handleGookoDialog(ctx, mainRow, "send_to_session", {
        session: "s-target",
        message: "check branch",
        mode: "steer",
        only_if_running: true,
      })) as { sent: boolean; disposition?: string };
      assert.equal(runningSession.sent, true);
      assert.equal(runningSession.disposition, "steered");

      const runningPeer = (await handleGookoDialog(ctx, mainRow, "send_to_assistant", {
        assistant: "scout",
        message: "adjust scope",
        mode: "steer",
        only_if_running: true,
      })) as { sent: boolean; disposition?: string };
      assert.equal(runningPeer.sent, true);
      assert.equal(runningPeer.disposition, "steered");
      assert.deepEqual(sent, ["s-target", scout.conversationId]);

      // 3. Dispatch-time TOCTOU on real ConversationHost: target passes pre-check as "running" (simulated via host wrapper)
      //    but is actually idle inside `#deliver` -> refuses with `not_running`, never starts a turn, restores followUp!
      store.setFollowUp("s-target", false);
      const toctouCtx = {
        home,
        store,
        host: {
          isRunning: () => true, // passes initial check, but realHost.#deliver sees idle!
          lastClient: () => undefined,
          command: (...args: Parameters<ConversationHost["command"]>) => realHost.command(...args),
        },
        assistants: () => [scout],
        tasks: { finishedOf: () => undefined },
      } as unknown as GookoDialogContext;
      const toctouRes = (await handleGookoDialog(toctouCtx, mainRow, "send_to_session", {
        session: "s-target",
        message: "too late",
        mode: "steer",
        only_if_running: true,
      })) as { sent: boolean; reason?: string };
      assert.equal(toctouRes.sent, false);
      assert.equal(toctouRes.reason, "not_running");
      assert.equal(realHost.isRunning("s-target"), false);
      assert.equal(store.conversation("s-target")?.followUp, false);
    } finally {
      await realHost.drainAll();
      // Saving an assistant commits its home in the background: git still writing there would fail the removal.
      await commitsSettled();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("says when the active run opened, before the message that began it is stored, and a new run is news while running", async () => {
    // Pure: the time is the run's own, set when it opens and kept through agent_start and retries.
    const runs: Run[] = [];
    const opened = beginStartingRun(runs, "prompt", 1, "r-at", 1_000);
    assert.equal(opened?.startedAt, 1_000);
    assert.equal(onRunAgentStart(runs, 1, undefined, "r-other", 2_000).run.startedAt, 1_000);
    assert.equal(onRunAgentStart(runs, 2, undefined, "r-other", 3_000).run.startedAt, 1_000);
    assert.equal(onRunAgentStart([], 1, undefined, "r-internal", 4_000).run.startedAt, 4_000);

    // A run opening while another is still counted as running (Run N+1 promoted as Run N settles) changes the status,
    // so the conversation list goes out again with the new time.
    const tracker = new ConversationStatusTracker();
    assert.equal(tracker.recompute("c", { running: true, runStartedAt: 1_000, openAttention: [] }).changed, true);
    assert.equal(tracker.recompute("c", { running: true, runStartedAt: 1_000, openAttention: [] }).changed, false);
    assert.equal(tracker.recompute("c", { running: true, runStartedAt: 5_000, openAttention: [] }).changed, true);

    // Host: the list says when the run opened while Pi has stored nothing of it yet (the apps count from it).
    const dir = scratch("runs-run-started-at");
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const scriptPath = join(dir, "fake-agent.mjs");
    const sessionFile = join(dir, "session.jsonl");
    writeFileSync(sessionFile, "");
    writeScriptedPi(scriptPath, sessionFile);
    const host = new ConversationHost(home, store, {
      model: "t/m",
      prepare: async (_argv, env) => ({ argv: [process.execPath, scriptPath], env }),
    });
    const heard: (number | undefined)[] = [];
    host.setHooks({
      launch: async () => ({ agent: {}, env: {}, appendSystemPrompt: "" }),
      runningChanged: (id) => heard.push(host.runStartedAt(id)),
    });
    const info = () => host.list().find((c) => c.id === "s-at");
    try {
      store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "s-at", kind: "session", cwd: dir, title: "At", status: "ready" });
      store.setSessionFile("s-at", sessionFile);
      assert.equal(info()?.runStartedAt, undefined);

      const before = Date.now();
      const ack = await host.command("k-at", "s-at", { type: "prompt", message: "HOLD_STREAMING" }, undefined, { kind: "owner" });
      assert.equal(ack.t, "ack");
      assert.equal(ack.status, "accepted");
      await waitFor(() => host.isRunning("s-at"));
      const startedAt = info()?.runStartedAt;
      assert.equal(info()?.running, true);
      assert.equal(typeof startedAt, "number");
      assert.ok(startedAt! >= before && startedAt! <= Date.now(), `runStartedAt ${startedAt} outside the send`);
      assert.equal(store.lastSeq("s-at"), 0, "nothing of the run is stored yet: the apps' only start is the run's");

      assert.equal(await host.internal("s-at", "/finish-run"), true);
      await waitFor(() => !host.isRunning("s-at"));
      assert.equal(info()?.runStartedAt, undefined);

      // A message sent during a run whose Pi answer comes after that run settled: Run N+1 opens at once,
      // and the apps hear its time then, not once Run N's sync is through or at Run N+1's agent_start a second later.
      await host.command("k-at-n", "s-at", { type: "prompt", message: "HOLD_STREAMING" }, undefined, { kind: "owner" });
      await waitFor(() => host.isRunning("s-at"));
      const runN = host.runStartedAt("s-at");
      assert.equal(typeof runN, "number");
      heard.length = 0;
      await new Promise((r) => setTimeout(r, 5));
      const next = host.command("k-at-n1", "s-at", { type: "prompt", message: "SETTLE_THEN_START" }, undefined, { kind: "owner" });
      await waitFor(() => heard.some((at) => at !== undefined && at !== runN), 700);
      assert.equal((await next).t, "ack");
      assert.equal(await host.internal("s-at", "/finish-run"), true);
      await waitFor(() => !host.isBusy("s-at"));
    } finally {
      await host.drainAll(2_000);
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
