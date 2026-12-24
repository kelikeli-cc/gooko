// What the control-flow scenarios share: an answer held in the middle, a tool that waits for a file, the dock as an app
// has it now, and whether a process of the turn is still there.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Dock, ProjectedEntry, ServerMessage } from "../../src/protocol.ts";
import type { ScriptedCall, WireReply } from "../fixtures/mock-anthropic.ts";
import type { Stage } from "./parity.ts";

export interface Gate {
  readonly opened: Promise<void>;
  open(): void;
}

export function gate(): Gate {
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

type Live = { readonly type: string } & Record<string, unknown>;

/** The live events of a type the watcher got, from frame `from` on. */
export const lives = (lab: Stage, id: string, type: string, from = 0): Live[] =>
  lab
    .watch(id)
    .slice(from)
    .flatMap((frame) => (frame.t === "live" && (frame.event as Live).type === type ? [frame.event as Live] : []));

/** What a watching app read as it streamed, from frame `from` on. */
export const streamed = (lab: Stage, id: string, from = 0): string =>
  lives(lab, id, "message_update", from)
    .map((event) => (event.assistantMessageEvent as { delta?: string }).delta ?? "")
    .join("");

/** The dock an app shows now. */
export const dock = (lab: Stage, id: string): Dock | undefined => lives(lab, id, "gooko_dock").at(-1)?.dock as Dock | undefined;

/** What waits behind the turn, as mode and text. */
export const waiting = (lab: Stage, id: string): string[] => (dock(lab, id)?.queue ?? []).map((item) => `${item.mode}: ${item.text}`);

export const queued = (lab: Stage, id: string, text: string) => {
  const item = dock(lab, id)?.queue.find((one) => one.text.startsWith(text));
  if (!item) throw new Error(`nothing queued that starts with "${text}": ${waiting(lab, id).join(" | ")}`);
  return item.id;
};

/** The conversation's messages as kind and first words, the ones nobody sees left out. */
export function shown(lab: Stage, id: string): string[] {
  const words = (entry: ProjectedEntry): string => {
    if (entry.kind === "assistant") return entry.parts.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join(" ");
    return "text" in entry && typeof entry.text === "string" ? entry.text : "";
  };
  return lab.host
    .history(id, Number.MAX_SAFE_INTEGER, 200)
    .filter((entry) => entry.kind !== "hidden")
    .map((entry) => `${entry.kind}: ${words(entry).slice(0, 80)}`);
}

/** The status of an answer to a command, as a test asserts it. */
/** The person's messages that no agent got, as their devices see them. */
export function unsent(lab: Stage, id: string): { readonly mode: string; readonly text: string }[] {
  const snapshot = lab.host.snapshot(id);
  return snapshot.t === "snapshot" ? (snapshot.unsent ?? []).map(({ mode, text }) => ({ mode, text })) : [];
}

export const status = (message: ServerMessage): string => (message.t === "ack" ? message.status : message.t);

/** Starts a turn whose answer stops after its first words until the gate opens. */
export async function midAnswer(lab: Stage, id: string, message: string, reply: WireReply = {}): Promise<Gate> {
  const held = gate();
  const from = lab.watch(id).length;
  const words = `Working on ${message.slice(0, 20)}`;
  lab.plan(id, [{ text: [words, ", done."], ...reply, hold: held.opened }]);
  await lab.send(id, { type: "prompt", message });
  await lab.until(() => streamed(lab, id, from).includes(words), "the answer to start");
  return held;
}

/** A bash call that says it started, then waits for `release(name)`: `<name>.ran` gets a line each time it runs. */
export const waitingCall = (name: string, after = `echo ${name} finished`): ScriptedCall => ({
  name: "bash",
  input: { command: `echo x >> ${name}.ran; echo $$ > ${name}.pid; until [ -f ${name}.go ]; do sleep 0.05; done; ${after}` },
});

export const inFolder = (lab: Stage, id: string, file: string) => join(lab.store.conversation(id)!.cwd, file);

export const release = (lab: Stage, id: string, name: string) => writeFileSync(inFolder(lab, id, `${name}.go`), "");

/** How often the command of `waitingCall(name)` ran. */
export const runs = (lab: Stage, id: string, name: string): number => {
  const file = inFolder(lab, id, `${name}.ran`);
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0;
};

/** The process of a command that wrote its `$$` to `<name>.pid`; waits for it to have started. */
export async function started(lab: Stage, id: string, name: string): Promise<number> {
  const file = inFolder(lab, id, `${name}.pid`);
  await lab.until(() => existsSync(file) && readFileSync(file, "utf8").trim() !== "", `the command ${name} to start`);
  return Number(readFileSync(file, "utf8"));
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    // One that ended but was not collected yet still answers.
    return !/^State:\s+Z/m.test(existsSync(`/proc/${pid}/status`) ? readFileSync(`/proc/${pid}/status`, "utf8") : "");
  } catch {
    return false;
  }
}

/** Whether the process ends within a while. */
export async function gone(pid: number, ms = 5_000): Promise<boolean> {
  for (const end = Date.now() + ms; alive(pid); await new Promise((resolve) => setTimeout(resolve, 20))) if (Date.now() > end) return false;
  return true;
}

/** Resolves once nothing runs, waits or settles in the conversation. */
export const idle = (lab: Stage, id: string) => lab.until(() => !lab.host.isBusy(id), `${id} to be idle`);

/** Resolves once `times` turns more than now have settled there and nothing goes on. */
export const settled = (lab: Stage, id: string, before: number, ms?: number) =>
  lab.until(() => lab.seen(id, "agent_settled") > before && !lab.host.isBusy(id), `${id} to settle`, ms);

/** What the model was sent as the person's side since its last request: the texts and tool results of the newest message. */
export function lastSaid(lab: Stage, id: string): string {
  const messages = (lab.requests(id).at(-1)?.body.messages ?? []) as { role: string; content: unknown }[];
  const from = messages.findLastIndex((message) => message.role === "assistant");
  return JSON.stringify(messages.slice(from + 1).map((message) => message.content));
}

/** An `ask_user` call with one question of two choices, or with the questions given; `how`: its other parameters. */
export const askCall = (questions?: readonly object[], how: { keepWorking?: true } = {}): ScriptedCall => ({
  name: "ask_user",
  input: { ...how, questions: questions ?? [{ question: "Which branch?", options: [{ label: "main" }, { label: "dev" }] }] },
});

/** Waits for a card (`inTurn`: in the running turn, else once the turn is over) and gives its id. */
export async function card(lab: Stage, id: string, inTurn = true): Promise<string> {
  const open = () => dock(lab, id)?.attention.find((item) => (inTurn ? item.kind === "question" && item.inTurn : !(item.kind === "question" && item.inTurn)));
  await lab.until(() => open() !== undefined && (inTurn || !lab.host.isBusy(id)), "the card to show");
  return open()!.id;
}

export const DEV = [{ question: "Which branch?", answer: "dev" }];
