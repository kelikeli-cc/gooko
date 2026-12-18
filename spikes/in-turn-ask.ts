// The first check of an in-turn `ask_user`, on a real `pi --mode rpc` with the zero-quota scripted provider:
// a tool that waits on a host dialog (an in-turn ask_user) and what Pi does around it.
//   node spikes/in-turn-ask.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { type DialogRequest, PiProcess } from "../src/pi/rpc.ts";

type DialogAnswer = { value: string } | { cancelled: true };

import { check, summary } from "./lib.ts";

const fixture = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const SCRIPTED = fixture("../test/fixtures/scripted-provider-ext.ts");
const SPIKE = fixture("./in-turn-ask-ext.ts");

interface Open {
  readonly request: DialogRequest;
  readonly seen: { leafRole?: string; ownCallInLeaf: boolean; toolCalls: number; hasText: boolean };
  answer(status: string): void;
}

async function start() {
  const root = mkdtempSync(join(tmpdir(), "gooko-in-turn-ask-"));
  const events: JsonAgentSessionEvent[] = [];
  const open: Open[] = [];
  const pi = new PiProcess({
    args: ["--no-approve", "--session-dir", root, "-e", SCRIPTED, "-e", SPIKE, "--provider", "gooko-scripted", "--model", "default"],
    cwd: root,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, LANG: "en_US.UTF-8", PI_CODING_AGENT_DIR: join(root, "agent") },
    onDialog: (request) =>
      new Promise<DialogAnswer>((resolve) => {
        const payload = JSON.parse((request as { placeholder?: string }).placeholder ?? "{}") as { seen: Open["seen"] };
        open.push({ request, seen: payload.seen, answer: (status) => resolve({ value: JSON.stringify({ status }) }) });
      }),
  });
  pi.onEvent((event) => {
    if (event.type !== "extension_error") events.push(event);
  });
  await pi.start();
  const until = async (ready: () => boolean, what: string, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!ready()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const count = (type: string, since = 0) => events.slice(since).filter((event) => event.type === type).length;
  /** The assistant messages Pi finished since `since`: what the model was asked for, in order. */
  const replies = (since = 0) =>
    events.slice(since).flatMap((event) => {
      if (event.type !== "message_end" || event.message.role !== "assistant") return [];
      const content = event.message.content as { type: string; text?: string; name?: string }[];
      return [content.map((part) => (part.type === "text" ? part.text : `call:${part.name}`)).join(" ")];
    });
  return { pi, events, open, until, count, replies };
}

const ASK = '[TOOLJSON:wait_ask:{"mode":"x"}]';

const s = await start();
try {
  // 1. The dialog has no timeout of its own: it is still open after 8 s, and the run has not been judged stuck.
  let mark = s.events.length;
  await s.pi.send({ type: "prompt", message: ASK });
  await s.until(() => s.open.length === 1, "the dialog");
  check("the dialog carries no timeout", (s.open[0]!.request as { timeout?: number }).timeout === undefined);
  check(
    "the tool sees its own assistant message as the leaf, with the sibling count",
    s.open[0]!.seen.leafRole === "assistant" && s.open[0]!.seen.ownCallInLeaf && s.open[0]!.seen.toolCalls === 1,
    JSON.stringify(s.open[0]!.seen),
  );
  await new Promise((r) => setTimeout(r, 8_000));
  check("still waiting after 8 s, no agent_end", s.count("agent_end", mark) === 0);
  s.open[0]!.answer("answered");
  await s.until(() => s.count("agent_end", mark) === 1, "the run to end");
  check(
    "answered: the turn goes on and ends once",
    JSON.stringify(s.replies(mark)) === JSON.stringify(["call:wait_ask", "tool-done"]),
    JSON.stringify(s.replies(mark)),
  );

  // 2. superseded + terminate with a follow_up queued: no model call on the tool result; the follow-up comes next, same run.
  for (const mode of ["follow_up", "steer"] as const) {
    mark = s.events.length;
    const before = s.open.length;
    await s.pi.send({ type: "prompt", message: ASK });
    await s.until(() => s.open.length === before + 1, "the dialog");
    await s.pi.send({ type: "prompt", message: `owner typed ALPHA (${mode})`, streamingBehavior: mode === "steer" ? "steer" : "followUp" });
    await new Promise((r) => setTimeout(r, 300));
    s.open.at(-1)!.answer("superseded");
    await s.until(() => s.count("agent_end", mark) >= 1, "the run to end");
    await new Promise((r) => setTimeout(r, 500));
    check(
      `superseded + terminate, queued ${mode}: the next request is the owner's message, in the same run`,
      JSON.stringify(s.replies(mark)) === JSON.stringify(["call:wait_ask", "ALPHA"]) && s.count("agent_end", mark) === 1 && s.count("agent_start", mark) === 1,
      `${JSON.stringify(s.replies(mark))} runs=${s.count("agent_start", mark)}`,
    );
  }

  // 3. Stop while the dialog is open: the run ends; the late dialog answer is harmless.
  mark = s.events.length;
  const before = s.open.length;
  await s.pi.send({ type: "prompt", message: ASK });
  await s.until(() => s.open.length === before + 1, "the dialog");
  // Without the tool's signal on the dialog, Pi does not answer `abort` until the host answers the dialog.
  await s.pi.send({ type: "abort" }, 5_000);
  const ended = await s
    .until(() => s.count("agent_end", mark) === 1, "the run to end after abort", 5_000)
    .then(() => true)
    .catch(() => false);
  check("abort with the dialog open ends the run without an answer", ended, `replies=${JSON.stringify(s.replies(mark))}`);
  if (!ended) {
    s.open.at(-1)!.answer("cancelled");
    await s.until(() => s.count("agent_end", mark) === 1, "the run to end after the answer");
    check("…the run ends once the host answers the dialog", true);
  } else {
    s.open.at(-1)!.answer("cancelled");
  }
  await new Promise((r) => setTimeout(r, 300));
  mark = s.events.length;
  await s.pi.send({ type: "prompt", message: "ALPHA after" });
  await s.until(() => s.count("agent_end", mark) === 1, "a next run");
  check("Pi takes a next prompt after that", JSON.stringify(s.replies(mark)) === JSON.stringify(["ALPHA"]), JSON.stringify(s.replies(mark)));
} catch (error) {
  check("spike ran to the end", false, String(error));
} finally {
  await s.pi.stop();
  summary();
  process.exit(process.exitCode ?? 0);
}
