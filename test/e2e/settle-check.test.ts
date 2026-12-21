// Real Pi E2E for the settle check of a coding session (extensions/settle-check.ts) through Pi's own
// `agent_before_settle`: with it on and the checker raising a concern, the run goes back to work exactly once and the
// hidden note is stored and projected hidden; with the checker answering ok, or the setting off, the run settles as
// before. The scripted provider answers the checker's request (the one without tools) by `[SETTLE:<verdict>]` in the
// person's message.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SettleCheckConfig } from "../../extensions/settle-check.ts";
import { realPi } from "./harness.ts";

/** The stored messages' roles after the first user message (Pi's own setting entries and system note before it aside). */
const talk = (shape: string[]) => shape.slice(shape.indexOf("message:user"));

const EDIT_AND_CLAIM = (verdict: string) => `[TOOLJSON:write:{"path":"notes.txt","content":"hello\\n"}] [SETTLE:${verdict}]`;

/** Waits until the stored entries after the person's message are `expected` (they are synced after Pi settles). */
async function stored(pi: Awaited<ReturnType<typeof realPi>>, expected: readonly string[]) {
  await pi
    .until(() => pi.live("agent_settled").length > 0 && talk(pi.shape()).length >= expected.length, "the run to settle and be stored")
    .catch(() => undefined);
  // A little longer, so an entry that should not be there has time to show up.
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(talk(pi.shape()), expected);
}

/** A session whose bridge is answered `settle_check` with `config`, counting the asks. */
async function session(name: string, config: SettleCheckConfig) {
  const asked: string[] = [];
  const pi = await realPi(name, [], {
    hooks: () => ({
      dialog: async (_row, method) => {
        asked.push(method);
        return method === "settle_check" ? config : null;
      },
    }),
  });
  return { pi, asked: () => asked.filter((method) => method === "settle_check").length };
}

test("real Pi E2E settle check: a concern sends the run back to work once, behind a hidden note", { timeout: 90_000 }, async () => {
  const { pi, asked } = await session("settle-concern", { enabled: true });
  const { host, store, conv } = pi;
  try {
    assert.equal((await host.command("s1", conv, { type: "prompt", message: EDIT_AND_CLAIM("concern") })).t, "ack");
    // The write, its result, the claim, the check's cost, then the note and one more reply.
    await stored(pi, ["message:user", "message:assistant", "message:toolResult", "message:assistant", "usage:", "custom_message:", "message:assistant"]);
    assert.equal(asked(), 1, "asked once: the settle after its continuation is not checked again");
    assert.equal(pi.live("agent_settled").length, 1, "one settled run");

    const rows = store.entries(conv, 500);
    const noteRow = rows.find((row) => (row.entry as { type?: string }).type === "custom_message")!;
    const note = noteRow.entry as { customType: string; display: boolean; content: string; details: Record<string, unknown> };
    assert.equal(note.customType, "gooko-settle-check");
    assert.equal(note.display, false);
    assert.match(note.content, /- The reply says done, but no test ran after the last write\./);
    assert.deepEqual(note.details, {
      verdict: "concern",
      points: ["The reply says done, but no test ran after the last write."],
      model: "gooko-scripted/default",
    });
    const usage = rows.find((row) => (row.entry as { type?: string }).type === "usage")!.entry as { kind: string; model: string };
    assert.equal(usage.kind, "settle-check");
    assert.equal(usage.model, "default");

    // Hidden in both apps: projected as a placeholder that keeps its seq; the person sees their message, the write and two replies.
    const history = host.history(conv, Number.MAX_SAFE_INTEGER);
    assert.equal(history.find((entry) => entry.seq === noteRow.seq)?.kind, "hidden");
    assert.deepEqual(
      history.filter((entry) => entry.kind !== "hidden").map((entry) => entry.kind),
      ["user", "assistant", "tool_result", "assistant", "assistant"],
    );
    // The reply after the note answered it (the scripted model echoes the message it got).
    const last = rows.at(-1)!.entry as { message: { content: { text?: string }[] } };
    assert.match(last.message.content.map((part) => part.text ?? "").join(""), /Gooko settle check/);
  } finally {
    await pi.close();
  }
});

test("real Pi E2E settle check: ok adds nothing, and switched off it is not even asked of the model", { timeout: 90_000 }, async () => {
  const ok = await session("settle-ok", { enabled: true });
  try {
    assert.equal((await ok.pi.host.command("s1", ok.pi.conv, { type: "prompt", message: EDIT_AND_CLAIM("ok") })).t, "ack");
    await stored(ok.pi, ["message:user", "message:assistant", "message:toolResult", "message:assistant", "usage:"]);
    assert.equal(ok.asked(), 1);
  } finally {
    await ok.pi.close();
  }

  const off = await session("settle-off", { enabled: false });
  try {
    assert.equal((await off.pi.host.command("s1", off.pi.conv, { type: "prompt", message: EDIT_AND_CLAIM("concern") })).t, "ack");
    await stored(off.pi, ["message:user", "message:assistant", "message:toolResult", "message:assistant"]);
    assert.equal(off.asked(), 1, "asked the server, which said off");
  } finally {
    await off.pi.close();
  }
});
