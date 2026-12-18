// Real Pi E2E for the line under a turn's last reply: a reply
// written before `wrap_up` ends the turn there; a call made alone comes before the closing message. Either way the turn
// shows no step for it, keeps its to-do on the reply and offers its quick replies in the dock
// (broadcast when the turn ends, R3); a tap answers it once, however many devices tap.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Dock, ProjectedEntry } from "../../src/protocol.ts";
import { realPi } from "./harness.ts";

/** The stored messages' roles after the first user message (Pi's own setting entries and system note before it aside). */
const talk = (shape: string[]) => shape.slice(shape.indexOf("message:user"));

// The delay lets the prompt be stored mid-turn, so nothing else broadcasts the dock when the turn ends.
const WRAP = '[DELAY:1500][SAY:Done with P0. Go on?][TOOLJSON:wrap_up:{"todo":"看看 PR","replies":[{"label":"继续 P1"},{"label":"先停一下"}]}]';

test("real Pi E2E wrap_up: the turn ends on it, the dock offers its replies, and one tap answers them", { timeout: 90_000 }, async () => {
  const pi = await realPi("wrap-up");
  const { host, conv } = pi;
  const docks = () => pi.live<{ type: "gooko_dock"; dock: Dock }>("gooko_dock").map((event) => event.dock);
  try {
    assert.equal((await host.command("w1", conv, { type: "prompt", message: WRAP })).t, "ack");
    await pi.until(() => docks().at(-1)?.next !== undefined, "the dock to offer the replies");
    const next = docks().at(-1)!.next!;
    assert.deepEqual(next.replies, ["继续 P1", "先停一下"]);
    // One model request: the call ended the turn.
    assert.deepEqual(talk(pi.shape()), ["message:user", "message:assistant", "message:toolResult"]);

    const shown = host.history(conv, Number.MAX_SAFE_INTEGER).filter((entry) => entry.kind !== "hidden");
    const reply = shown.find((entry): entry is Extract<ProjectedEntry, { kind: "assistant" }> => entry.kind === "assistant");
    assert.ok(reply);
    assert.equal(reply.todo, "看看 PR");
    assert.deepEqual(
      reply.parts.map((part) => part.type),
      ["text"],
    );
    assert.equal(reply.expectingTools, undefined);
    assert.ok(!shown.some((entry) => entry.kind === "tool_result"), "the call's result is not shown");
    // Nor a step while it ran.
    assert.ok(!pi.live<{ toolName?: string }>("tool_execution_start").some((event) => event.toolName === "wrap_up"));

    // Two devices tap at once: the first is sent, the second is told it was answered.
    const [first, second] = await Promise.all([
      host.command("tap-a", conv, { type: "prompt", message: next.replies[0]!, next: next.callId }),
      host.command("tap-b", conv, { type: "prompt", message: next.replies[0]!, next: next.callId }),
    ]);
    assert.equal(first.t === "ack" && first.status, "accepted");
    assert.deepEqual(second, { t: "ack", key: "tap-b", status: "failed", error: "This has already been answered." });
    await pi.until(() => talk(pi.shape()).length === 5 && pi.live("agent_settled").length >= 2, "the reply to the tap");
    assert.equal(docks().at(-1)?.next, undefined);
    assert.equal(pi.shape().filter((shape) => shape === "message:user").length, 2);
  } finally {
    await pi.close();
  }
});

test("real Pi E2E wrap_up: called alone, the turn goes on to the closing message, which carries the line", { timeout: 90_000 }, async () => {
  const pi = await realPi("wrap-up-first");
  const { host, conv } = pi;
  const docks = () => pi.live<{ type: "gooko_dock"; dock: Dock }>("gooko_dock").map((event) => event.dock);
  try {
    const first = '[TOOLJSON:wrap_up:{"todo":"看看","replies":[{"label":"继续"}]}]';
    assert.equal((await host.command("w1", conv, { type: "prompt", message: first })).t, "ack");
    await pi.until(() => pi.live("agent_settled").length > 0 && pi.shape().at(-1) === "message:assistant", "the turn to go on and end");
    // The call, its result, then the closing message (the scripted reply after a tool result).
    assert.deepEqual(talk(pi.shape()), ["message:user", "message:assistant", "message:toolResult", "message:assistant"]);
    const shown = host.history(conv, Number.MAX_SAFE_INTEGER).filter((entry) => entry.kind !== "hidden");
    assert.deepEqual(
      shown.map((entry) => entry.kind),
      ["user", "assistant"],
    );
    const reply = shown[1] as Extract<ProjectedEntry, { kind: "assistant" }>;
    assert.ok(reply.parts.some((part) => part.type === "text"));
    assert.equal(reply.todo, "看看");
    await pi.until(() => docks().at(-1)?.next !== undefined, "the dock to offer the reply");
    assert.deepEqual(docks().at(-1)?.next?.replies, ["继续"]);
  } finally {
    await pi.close();
  }
});
