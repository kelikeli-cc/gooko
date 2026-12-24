// The end of a turn: the second read of a coding session's work before it settles, and the line and buttons `wrap_up`
// puts under the last reply.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SETTLE_CHECK_SYSTEM_PROMPT } from "../../extensions/settle-check.ts";
import type { ScriptedCall, WireReply } from "../fixtures/mock-anthropic.ts";
import { systemText } from "../fixtures/mock-anthropic.ts";
import { dock, gate, idle, inFolder, settled, shown, status, waiting } from "./control.ts";
import { type Stage, scenario } from "./parity.ts";

const ON = { settings: { settleCheck: { enabled: true } } };
const WRITE: ScriptedCall = { name: "write", input: { path: "notes.txt", content: "hello\n" } };

const checks = (lab: Stage, id: string) => lab.requests(id).filter((request) => systemText(request).includes(SETTLE_CHECK_SYSTEM_PROMPT)).length;

/** A turn that writes a file and says it is done; `verdict` answers the check, `more` what comes after it. */
async function checked(lab: Stage, id: string, verdict: WireReply | string, ...more: (WireReply | string)[]) {
  lab.plan(id, [{ calls: [WRITE] }, "It is done and tested.", verdict, ...more]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "write the file and test it" }));
}

scenario("settle/check-says-ok", ON, async (lab) => {
  const id = await lab.session();
  await checked(lab, id, "VERDICT: ok");
  assert.equal(checks(lab, id), 1);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "thanks" }));
});

scenario("settle/check-has-a-concern", ON, async (lab) => {
  const id = await lab.session();
  await checked(lab, id, "VERDICT: concern\n- No test ran after the write.\n- The file is not checked.", "You are right, I tested it now.");
  assert.equal(checks(lab, id), 1, "what it says after the note is not checked again");
  assert.ok(shown(lab, id).at(-1)?.includes("You are right"));
  assert.ok(JSON.stringify(lab.requests(id).at(-1)?.body.messages).includes("No test ran after the write"));
});

scenario("settle/check-finds-a-blocker-and-more-work-follows", ON, async (lab) => {
  const id = await lab.session();
  const again: ScriptedCall = { name: "bash", input: { command: "echo x >> notes.txt" } };
  await checked(lab, id, "VERDICT: blocker\n1. The file is wrong.", { text: "Fixing it.", calls: [again] }, "Fixed.");
  assert.equal(checks(lab, id), 1);
  assert.equal(readFileSync(inFolder(lab, id, "notes.txt"), "utf8"), "hello\nx\n");
});

for (const [name, verdict] of [
  ["check-cannot-be-read", "It all looks fine to me!"],
  ["check-has-a-concern-without-a-point", "VERDICT: concern"],
  ["check-is-refused-by-the-provider", { status: 400, error: { type: "invalid_request_error", message: "mock: no" } }],
  ["check-is-cut-off", { text: "VERDICT: concern\n- half a poi", stop: "max_tokens" }],
] as const satisfies readonly (readonly [string, WireReply | string])[]) {
  scenario(`settle/${name}`, ON, async (lab) => {
    const id = await lab.session();
    await checked(lab, id, verdict);
    assert.equal(lab.requests(id).length, 3, "the session settles as it would have");
  });
}

scenario("settle/not-checked", ON, async (lab) => {
  const id = await lab.session();
  // Only read; ended by a tool; stopped; refused by the provider: nothing claims to be done.
  lab.plan(id, [{ calls: [{ name: "read", input: { path: "AGENTS.md" } }] }, "It says to run the linter."]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "what are the rules?" }));
  lab.plan(id, [{ calls: [WRITE] }, { text: "Look at it?", calls: [{ name: "wrap_up", input: { todo: "Look at the file" } }] }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "write it, then wrap up" }));
  lab.plan(id, [{ calls: [WRITE] }, { status: 400, error: { type: "invalid_request_error", message: "mock: no" } }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "write it again" }));
  lab.plan(id, [{ calls: [WRITE] }, { text: ["Nearly", " done"], hold: new Promise(() => {}) }]);
  const from = lab.requests(id).length;
  await lab.send(id, { type: "prompt", message: "and again" });
  await lab.until(() => lab.requests(id).length === from + 2, "the last answer to start");
  await lab.settles(id, () => lab.send(id, { type: "abort" }));
  assert.equal(checks(lab, id), 0);
});

scenario("settle/not-checked-when-off", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [WRITE] }, "It is done and tested."]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "write the file and test it" }));
  assert.equal(lab.requests(id).length, 2);
});

scenario("settle/stopped-during-the-check", ON, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [WRITE] }, "It is done and tested.", { text: ["VERDICT: concern", "\n- too late"], hold: new Promise(() => {}) }]);
  await lab.send(id, { type: "prompt", message: "write the file and test it" });
  await lab.until(() => checks(lab, id) === 1, "the check to start");
  const at = Date.now();
  await lab.send(id, { type: "abort" });
  await idle(lab, id);
  assert.ok(Date.now() - at < 20_000, "Stop does not wait for the check");
  assert.equal(lab.requests(id).length, 3);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "go on" }));
});

scenario("settle/a-message-during-the-check", ON, async (lab) => {
  const id = await lab.session();
  const verdict = gate();
  lab.plan(id, [{ calls: [WRITE] }, "It is done and tested.", { text: ["VERDICT: concern", "\n- No test ran."], hold: verdict.opened }]);
  await lab.send(id, { type: "prompt", message: "write the file and test it" });
  await lab.until(() => checks(lab, id) === 1, "the check to start");
  const before = lab.seen(id, "agent_settled");
  lab.note("ack", await lab.send(id, { type: "follow_up", message: "one more thing" }));
  lab.note("waiting", waiting(lab, id));
  verdict.open();
  await settled(lab, id, before);
  lab.note("the person sees", shown(lab, id));
  assert.equal(shown(lab, id).filter((line) => line === "user: one more thing").length, 1);
});

// --- wrap_up ----------------------------------------------------------------------------------------------------------

const REPLIES = { todo: "Check the PR", replies: [{ label: "Go on with P1" }, { label: "Pause" }] };
const wrap = (input: object = REPLIES): ScriptedCall => ({ name: "wrap_up", input: input as never });
const offered = async (lab: Stage, id: string) => {
  await lab.until(() => dock(lab, id)?.next !== undefined && !lab.host.isBusy(id), "the replies to be offered");
  return dock(lab, id)!.next!;
};

scenario("settle/wrap-up-under-a-reply", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: "P0 is done. Go on?", calls: [wrap()] }, "Going on."]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "do P0" }));
  assert.equal(lab.requests(id).length, 1, "the call ends the turn");
  const next = await offered(lab, id);
  assert.deepEqual(next.replies, ["Go on with P1", "Pause"]);
  // Two devices tap at once: one is sent, the other is told it was answered.
  await lab.settles(id, async () => {
    const tap = { type: "prompt" as const, message: next.replies[0]!, next: next.callId };
    const acks = await Promise.all([lab.send(id, tap, "tap-a"), lab.send(id, tap, "tap-b")]);
    lab.note("taps", acks);
    assert.deepEqual(acks.map(status), ["accepted", "failed"]);
  });
  assert.equal(dock(lab, id)?.next, undefined);
  lab.note("tapped later", await lab.send(id, { type: "prompt", message: next.replies[1]!, next: next.callId }));
});

scenario("settle/wrap-up-before-the-reply", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [wrap()] }, "P0 is done. Shall I go on?"]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "do P0" }));
  assert.equal(lab.requests(id).length, 2);
  const next = await offered(lab, id);
  // Written past instead of tapped: the buttons go.
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "something else" }));
  assert.equal(dock(lab, id)?.next, undefined);
  lab.note("tapped after something else was said", await lab.send(id, { type: "prompt", message: next.replies[0]!, next: next.callId }));
});

scenario("settle/wrap-up-with-a-todo-alone", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [wrap({ todo: "看看 PR" })] }, "写好了。"]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "写一下" }));
  assert.equal(dock(lab, id)?.next, undefined);
});

scenario("settle/wrap-up-that-does-not-stand", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [
    { calls: [wrap({})] },
    { calls: [wrap({ todo: "x".repeat(60) })] },
    { calls: [wrap({ replies: [{ label: "Yes" }, { label: "Yes" }] })] },
    { text: "Two at once.", calls: [{ name: "bash", input: { command: "echo hi" } }, wrap()] },
    "I give up on the buttons.",
  ]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "wrap up badly" }));
  assert.equal(dock(lab, id)?.next, undefined);
});

scenario("settle/replies-still-offered-after-a-restart", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: "Go on?", calls: [wrap()] }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "do P0" }));
  const next = await offered(lab, id);
  await lab.restart(id);
  const snapshot = lab.host.snapshot(id);
  assert.deepEqual(snapshot.t === "snapshot" && snapshot.draft.dock?.next, next);
  await lab.settles(id, async () => lab.note("tapped", await lab.send(id, { type: "prompt", message: next.replies[1]!, next: next.callId })));
});

scenario("settle/a-message-behind-a-wrap-up", {}, async (lab) => {
  const id = await lab.session();
  const held = gate();
  lab.plan(id, [{ text: ["Go on", "?"], hold: held.opened, calls: [wrap()] }, "Then this."]);
  await lab.send(id, { type: "prompt", message: "do P0" });
  await lab.until(() => lab.seen(id, "message_update") > 0, "the answer to start");
  await lab.send(id, { type: "follow_up", message: "I wrote already" });
  const before = lab.seen(id, "agent_settled");
  held.open();
  await settled(lab, id, before);
  assert.equal(dock(lab, id)?.next, undefined);
});
