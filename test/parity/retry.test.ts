// The provider fails: which failures are tried again, what the person sees meanwhile, and what is left when it stays down.
import assert from "node:assert/strict";
import type { RetryStatus } from "../../src/protocol.ts";
import type { WireReply } from "../fixtures/mock-anthropic.ts";
import { idle, release, runs, settled, shown, started, streamed, waiting, waitingCall } from "./control.ts";
import { type Stage, scenario } from "./parity.ts";

const OVERLOADED: WireReply = { status: 529, error: { type: "overloaded_error", message: "Overloaded" } };
const BROKEN: WireReply = { status: 500, error: { type: "api_error", message: "Internal server error" } };
const LONG = (tag: string) => `${tag} ${"lorem ipsum dolor sit amet ".repeat(1500)}`;
const TOO_LONG: WireReply = { status: 400, error: { type: "invalid_request_error", message: "prompt is too long: 1213462 tokens > 1000000 maximum" } };

/** The retries an app was shown, each once, and whether it was told they are over. */
function retries(lab: Stage, id: string) {
  const states = lab.watch(id).flatMap((frame) => (frame.t === "state" ? [frame.state.retry] : []));
  const seen: Omit<RetryStatus, "at" | "delayMs">[] = [];
  for (const retry of states) if (retry && !seen.some((one) => one.attempt === retry.attempt)) seen.push(retry);
  return { seen, over: states.at(-1) === undefined };
}

const waitsToRetry = (lab: Stage, id: string) =>
  lab.until(() => lab.watch(id).findLast((frame) => frame.t === "state")?.state.retry !== undefined, "the wait to show");

for (const [name, failure] of [
  ["overloaded", OVERLOADED],
  ["server-error", BROKEN],
  ["rate-limited", { status: 429, error: { type: "rate_limit_error", message: "This request would exceed your rate limit" }, headers: { "retry-after": "1" } }],
  ["cut-mid-answer", { text: ["Half of an answer", ""], gapMs: 300, cut: true }],
  ["cut-after-thinking", { thinking: "Let me think", text: ["I will", ""], gapMs: 300, cut: true }],
] as const satisfies readonly (readonly [string, WireReply])[]) {
  scenario(`retry/${name}-then-fine`, {}, async (lab) => {
    const id = await lab.session();
    lab.plan(id, [failure, { text: "Here it is." }]);
    await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
    lab.note("retries shown", retries(lab, id));
    assert.ok(retries(lab, id).over);
    assert.equal(lab.requests(id).length, 2);
    await lab.settles(id, () => lab.send(id, { type: "prompt", message: "and on" }));
    lab.note("the person sees", shown(lab, id));
  });
}

scenario("retry/when-the-provider-names-the-wait", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ status: 429, error: { type: "rate_limit_error", message: "Slow down" }, headers: { "retry-after": "4" } }, { text: "Here it is." }]);
  const at: number[] = [];
  const reply = lab.api.reply!;
  lab.api.reply = (request) => {
    at.push(Date.now());
    return reply(request);
  };
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
  lab.note("waited as long as the provider asked", at[1]! - at[0]! >= 3_900);
});

// A subscription that is used up says so for hours: the failure is shown at once, not after tries that fail too.
scenario("retry/when-the-provider-names-a-long-wait", { without: ["live"] }, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ status: 429, error: { type: "rate_limit_error", message: "Used up" }, headers: { "retry-after": "7200" } }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
  assert.equal(lab.requests(id).length, 1);
  assert.deepEqual(retries(lab, id).seen, []);
  lab.note("the person sees", shown(lab, id));
});

scenario("retry/twice-with-a-tool-before", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ calls: [waitingCall("once")] }, OVERLOADED, BROKEN, { text: "Done after all." }]);
  await lab.send(id, { type: "prompt", message: "run it" });
  await started(lab, id, "once");
  const before = lab.seen(id, "agent_settled");
  release(lab, id, "once");
  await settled(lab, id, before);
  assert.equal(runs(lab, id, "once"), 1, "the command is not run again");
  lab.note("retries shown", retries(lab, id));
});

scenario("retry/until-it-gives-up", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [OVERLOADED, OVERLOADED, OVERLOADED, OVERLOADED]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
  lab.note("retries shown", retries(lab, id));
  lab.note("requests made", lab.requests(id).length);
  assert.equal(lab.store.conversation(id)?.unread, true);
  lab.note("the person sees", shown(lab, id));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "again" }));
  lab.note("and then", shown(lab, id));
});

for (const [name, status, type, message] of [
  ["a-bad-request", 400, "invalid_request_error", "messages.0: not like this"],
  ["a-rejected-key", 401, "authentication_error", "invalid x-api-key"],
  ["a-forbidden-model", 403, "permission_error", "Your account may not use this model"],
  ["an-unknown-model", 404, "not_found_error", "model: claude-sonnet-5-5"],
  ["an-empty-account", 400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API"],
] as const) {
  scenario(`retry/not-for-${name}`, {}, async (lab) => {
    const id = await lab.session();
    lab.plan(id, [{ status, error: { type, message } }]);
    await lab.settles(id, () => lab.send(id, { type: "prompt", message: "try" }));
    assert.equal(lab.requests(id).length, 1);
    assert.deepEqual(retries(lab, id).seen, []);
    await lab.settles(id, () => lab.send(id, { type: "prompt", message: "again" }));
  });
}

scenario("retry/messages-written-during-the-wait", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [OVERLOADED, { text: "Here it is." }, { text: "And that." }]);
  await lab.send(id, { type: "prompt", message: "try" });
  await waitsToRetry(lab, id);
  const before = lab.seen(id, "agent_settled");
  lab.note("a follow-up", await lab.send(id, { type: "follow_up", message: "later" }));
  lab.note("a steer", await lab.send(id, { type: "steer", message: "now" }));
  lab.note("waiting", waiting(lab, id));
  await settled(lab, id, before);
  await idle(lab, id);
  lab.note("the person sees", shown(lab, id));
});

scenario("retry/a-longer-answer-comes-after-half-of-one", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [{ text: ["One, ", "two", ""], gapMs: 200, cut: true }, { text: "One, two, three." }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "count" }));
  lab.note("streamed", streamed(lab, id));
  assert.equal(shown(lab, id).filter((line) => line.includes("One, two, three.")).length, 1);
});

scenario("retry/context-too-long-is-compacted", {}, async (lab) => {
  const id = await lab.session();
  for (const tag of ["ALPHA", "BRAVO", "CHARLIE"]) await lab.settles(id, () => lab.send(id, { type: "prompt", message: LONG(tag) }));
  lab.plan(id, [TOO_LONG, "## Goal\nLAB-SUMMARY what was said", { text: "Answered after all." }]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "one more thing" }));
  assert.ok(JSON.stringify(lab.requests(id).at(-1)?.body.messages).includes("LAB-SUMMARY"), "it goes on behind the summary");
  assert.ok(shown(lab, id).at(-1)?.includes("Answered after all."));
});

scenario("retry/context-still-too-long", {}, async (lab) => {
  const id = await lab.session();
  for (const tag of ["ALPHA", "BRAVO", "CHARLIE"]) await lab.settles(id, () => lab.send(id, { type: "prompt", message: LONG(tag) }));
  lab.plan(id, [TOO_LONG, "## Goal\nLAB-SUMMARY what was said", TOO_LONG]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "one more thing" }));
  lab.note("the person sees", shown(lab, id).slice(-3));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "and now?" }));
});

// There is nothing to compact in a conversation this short.
scenario("retry/one-message-too-long", {}, async (lab) => {
  const id = await lab.session();
  lab.plan(id, [TOO_LONG]);
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "a very long one" }));
  lab.note("the person sees", shown(lab, id));
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "a short one" }));
});
