// The judge of the move from Pi's child process to pi-durable: each scenario drives a whole Gooko (test/e2e/prompt-lab.ts:
// the real server object, real agent processes, a stand-in for the model's API) through its public surface and writes down
// what came of it (transcript.ts). `golden/` holds what the Pi child of 0.4.2 did, and what is right instead where that
// was a fault mended since. A scenario passes when the engine in the tree does the same, apart from the differences
// listed with a reason in accepted.ts.
//
//   node --test test/parity/*.test.ts                      compare with the recordings
//   PARITY=record node --test test/parity/<area>.test.ts   write them (from the engine they are the record of, or for a mended fault)
//   PARITY_OUT=/tmp/x …                                    also write what was seen this time, to diff by hand
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ClientContext, Command, ServerMessage } from "../../src/protocol.ts";
import { type LabOptions, type PromptLab, promptLab } from "../e2e/prompt-lab.ts";
import type { WireReply, WireRequest } from "../fixtures/mock-anthropic.ts";
import { accepted } from "./accepted.ts";
import { differences, Normalizer, requestsOf, systemOf, watchedOf } from "./transcript.ts";

const GOLDEN = fileURLToPath(new URL("golden/", import.meta.url));
/** Where this copy of Gooko is: its skills' paths are in every system prompt. */
export const REPO = fileURLToPath(new URL("../..", import.meta.url)).replace(/\/$/, "");

export interface Stage extends PromptLab {
  readonly client: ClientContext;
  /** A coding session in the lab's project, ready to be written in. */
  session(title?: string): Promise<string>;
  /** Sends a command as the person's device does; the answer. */
  send(conversation: string, command: Command, key?: string): Promise<ServerMessage>;
  /** Begins to write down what a watcher of the conversation sees (done for every one a scenario names first). */
  watch(conversation: string): readonly ServerMessage[];
  /** How many frames of this live type the watcher has. */
  seen(conversation: string, type: string): number;
  until(ready: () => boolean, what: string, ms?: number): Promise<void>;
  /** Resolves when the conversation settled `times` more turns than when it was called, after `action`. */
  settles(conversation: string, action: () => Promise<unknown>, times?: number, ms?: number): Promise<void>;
  /** The next answers, in order, for this conversation's requests (then the scripted ones again). */
  plan(conversation: string, replies: readonly (WireReply | string | undefined)[]): void;
  /** Something the scenario found out that belongs in the record. */
  note(name: string, value: unknown): void;
  readonly requests: (conversation: string) => WireRequest[];
  /** The system prompt of a request in full, its lines. */
  readonly system: (request: WireRequest | undefined) => string[];
}

export interface ScenarioOptions extends LabOptions {
  readonly timeout?: number;
  /** Left out of the recording where it is not what the scenario is about, or depends on the machine. */
  readonly without?: readonly ("live" | "requests" | "entries")[];
}

/** A whole Gooko to play on, and what was seen there so far. */
export async function openStage(name: string, options: LabOptions = {}) {
  const lab = await promptLab(name, { mcp: false, ...options });
  const frames = new Map<string, ServerMessage[]>();
  const plans = new Map<string, (WireReply | string | undefined)[]>();
  const notes: Record<string, unknown> = {};
  const normal = new Normalizer({ "<repo>": REPO, "<root>": lab.root, "<owner>": lab.owner });
  const client: ClientContext = {
    deviceId: "lab-device",
    userId: lab.owner,
    role: "owner",
    deviceName: "Lab Mac",
    isLocal: true,
    platform: "macos",
    remoteAddress: "127.0.0.1",
    connectedAt: 0,
    lastActiveAt: 0,
  };
  lab.api.reply = (request) => plans.get(request.conversation ?? "")?.shift();
  let key = 0;
  const until = async (ready: () => boolean, what: string, ms = 30_000) => {
    for (const end = Date.now() + ms; !ready(); await new Promise((resolve) => setTimeout(resolve, 20)))
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  };
  const watch = (conversation: string) => {
    const known = frames.get(conversation);
    if (known) return known;
    const list: ServerMessage[] = [];
    frames.set(conversation, list);
    lab.host.watchConversation(conversation, (frame) => list.push(frame));
    return list;
  };
  const seen = (conversation: string, type: string) =>
    watch(conversation).filter((frame) => frame.t === "live" && (frame.event as { type?: string }).type === type).length;
  const stage: Stage = {
    ...lab,
    client,
    until,
    watch,
    seen,
    session: async (title = "Lab session") => {
      const id = lab.gooko.createSession({ userId: lab.owner, project: lab.project, title, origin: "owner" });
      await until(() => lab.store.conversation(id)?.status === "ready", "the session's folder");
      watch(id);
      return id;
    },
    send: (conversation, command, as) => {
      watch(conversation);
      key += 1;
      return lab.host.command(as ?? `parity-${key}`, conversation, command, client);
    },
    settles: async (conversation, action, times = 1, ms = 60_000) => {
      const before = seen(conversation, "agent_settled");
      await action();
      await until(() => seen(conversation, "agent_settled") >= before + times && !lab.host.isBusy(conversation), `${conversation} to settle`, ms);
    },
    plan: (conversation, replies) => void plans.set(conversation, [...(plans.get(conversation) ?? []), ...replies]),
    note: (what, value) => {
      notes[what] = value;
    },
    system: (request) => (request ? systemOf(request, normal) : []),
    requests: (conversation) => lab.api.requests.filter((request) => request.conversation === conversation),
  };
  return { stage, frames, notes, normal };
}

export function scenario(name: string, options: ScenarioOptions, play: (stage: Stage) => Promise<void>): void {
  test(`parity ${name}`, { timeout: options.timeout ?? 120_000 }, async () => {
    const { stage, frames, notes, normal } = await openStage(name.replaceAll("/", "-"), options);
    try {
      await play(stage);
      await stage.quiet();
      const without = new Set(options.without ?? []);
      const conversations = Object.fromEntries(
        [...frames].map(([id, list], i) => [
          // Conversations are named by kind and order: a session's id is random.
          `${stage.store.conversation(id)?.kind ?? "gone"} ${i + 1}`,
          {
            ...(without.has("entries")
              ? {}
              : {
                  entries: stage.host
                    .history(id, Number.MAX_SAFE_INTEGER, 200)
                    // One nobody sees is the engine's own bookkeeping, or shows in the requests.
                    .filter((entry) => entry.kind !== "hidden")
                    // Its command's key is said since after the recordings: test/input-origin.test.ts has it.
                    .map((entry) => normal.value({ ...entry, seq: undefined, key: undefined })),
                }),
            ...(without.has("live") ? {} : { live: watchedOf(list, normal) }),
            ...(without.has("requests") ? {} : { requests: requestsOf(stage.requests(id), normal) }),
          },
        ]),
      );
      judge(name, JSON.parse(JSON.stringify({ notes: normal.value(notes), conversations })));
    } finally {
      await stage.close();
    }
  });
}

/** Compares a recording with the golden one of that name, or writes it. */
export function judge(name: string, actual: unknown): void {
  const file = join(GOLDEN, `${name.replaceAll("/", ".")}.json`);
  const text = `${JSON.stringify(actual, null, 2)}\n`;
  if (process.env.PARITY_OUT) {
    mkdirSync(process.env.PARITY_OUT, { recursive: true });
    writeFileSync(join(process.env.PARITY_OUT, `${name.replaceAll("/", ".")}.json`), text);
  }
  if (process.env.PARITY === "record") {
    mkdirSync(GOLDEN, { recursive: true });
    writeFileSync(file, text);
    return;
  }
  assert.ok(existsSync(file), `no recording of ${name}`);
  const found = differences(JSON.parse(readFileSync(file, "utf8")), actual);
  const open = found.filter((line) => !accepted.some((rule) => rule.scenario.test(name) && rule.difference.test(line)));
  assert.equal(open.length, 0, `${name}: ${open.length} difference(s) from the recording\n${open.map((line) => `  ${line}`).join("\n")}`);
}
