// Scroll lab: the real Conversation in a real Chromium (scripts/scroll-lab.mjs runs it in a hidden Electron window), a
// made-up history, turns replayed the way the host streams them, and what the reader sees checked at every step. Each
// scenario runs on a fresh page (`?sc=<name>`) and leaves `window.LAB_RESULT`; the runner serves the requests a page
// can't do itself (a real wheel gesture, a window resize, a screenshot) through `window.LAB_REQ`.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "streamdown/styles.css";
import "../index.css";
import type { DraftToolCall, FileObject, MessageQuote, ProjectedEntry, QueuedMessage } from "../../../../src/protocol.ts";
import { GookoClient } from "../client.ts";
import type { ConversationView } from "../clientTypes.ts";
import { Select } from "../components/ui/Select.tsx";
import { fileResolver } from "../files/resolver.ts";
import { Conversation, type ConversationHandle } from "../views/Conversation.tsx";
import { QuoteActionsContext } from "../views/conversation/quoting.ts";
import type { SendingMessage } from "../views/conversation/sendingEcho.ts";
import { labConversation } from "./fixture.ts";

// Deterministic mock FileTransport for scrollLab so `gooko://files/<id>` images decode instantaneously in Chromium.
const LAB_IMG_SVG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="steelblue"/><text x="40" y="80" fill="white" font-size="36">Lab Image</text></svg>',
)}`;
fileResolver.setTransport({
  fileUrl: () => LAB_IMG_SVG,
  fsUrl: () => LAB_IMG_SVG,
  conversationFilesUrl: () => "",
});

type Entry = ProjectedEntry;
type V = ConversationView;
interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}
interface LabRequest {
  readonly snap?: string;
  readonly resize?: readonly [number, number];
  readonly scroll?: number;
}
declare global {
  interface Window {
    LAB_RESULT?: { name: string; checks: Check[]; info?: unknown };
    LAB_ERROR?: string;
    LAB_REQ?: LabRequest | null;
    LAB_ACK?: number;
  }
}
window.addEventListener("error", (e) => {
  // Chromium reports a benign loop when an observer's callback resizes what it observes.
  if (!String(e.message).includes("ResizeObserver loop")) window.LAB_ERROR = String(e.error?.stack ?? e.message);
});

const noop = () => {};
// A real client that never connects: the conversation reads it (status, media, the history it would ask for) as it would
// in the app, and nothing it sends goes anywhere.
const client = new GookoClient();

const LAB = labConversation();
let setView: (f: (v: V) => V) => void = noop;
let setSending: (s: SendingMessage[]) => void = noop;
let setSteers: (s: QueuedMessage[]) => void = noop;
let setJump: (j: { seq: number; nonce: number } | undefined) => void = noop;
let current: V;
const convRef: { current: ConversationHandle | null } = { current: null };

function Harness({ initial }: { initial: V }) {
  const [v, sv] = useState(initial);
  const [sending, ss] = useState<SendingMessage[]>([]);
  const [steers, st] = useState<QueuedMessage[]>([]);
  const [jump, sj] = useState<{ seq: number; nonce: number } | undefined>(undefined);
  current = v;
  setView = sv;
  setSending = ss;
  setSteers = st;
  setJump = sj;
  return (
    <Conversation
      id="lab"
      kind="assistant"
      view={v}
      client={client}
      sending={sending}
      pendingSteers={steers}
      jumpSeq={jump?.seq}
      jumpNonce={jump?.nonce}
      conversationRef={convRef}
      onQuickReply={async () => true}
    />
  );
}

const root = createRoot(document.getElementById("root")!);
const raf = () => new Promise<number>((r) => requestAnimationFrame(r));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const frames = async (n = 3) => {
  for (let i = 0; i < n; i++) await raf();
};
const box = () => document.querySelector<HTMLElement>("[data-chat-scroll]")!;
const dist = () => Math.round(box().scrollHeight - box().scrollTop - box().clientHeight);
const boxTop = () => box().getBoundingClientRect().top;
const topOf = (el: Element | null | undefined) => (el ? +(el.getBoundingClientRect().top - boxTop()).toFixed(1) : null);
const row = (id: string) => box().querySelector(`[data-row-id="${id}"]`);
const rows = () => [...box().querySelectorAll<HTMLElement>("[data-row-id]")];
const lastRow = () => rows().at(-1)!;
/** The first row whose content shows below the top of the view, and where its top is. */
function firstVisible(): { id: string; off: number } {
  const top = boxTop();
  for (const r of rows()) {
    const rect = r.getBoundingClientRect();
    if (rect.bottom > top + 1) return { id: r.getAttribute("data-row-id")!, off: +(rect.top - top).toFixed(1) };
  }
  throw new Error("no row on screen");
}
const driftOf = (was: { id: string; off: number }) => {
  const now = topOf(row(was.id));
  return now === null ? Number.POSITIVE_INFINITY : Math.abs(now - was.off);
};

async function request(req: LabRequest) {
  const before = window.LAB_ACK ?? 0;
  window.LAB_REQ = req;
  while ((window.LAB_ACK ?? 0) === before) await sleep(30);
  await frames(3);
}
/** A screenshot for `--shots` (a no-op without it). */
const snap = (name: string) => request({ snap: name });
/** The reader scrolls by `dy` (negative: up) with a real wheel gesture through the browser's input pipeline. */
async function readerScroll(dy: number) {
  await request({ scroll: Math.round(dy) });
  await sleep(60);
}

const viewOf = (entries: Entry[], total = entries.length): V => ({
  loaded: true,
  entries,
  total,
  state: { running: false, streaming: false },
  draft: { parts: [] },
  interrupted: [],
  loadingHistory: false,
});
async function mount(entries: Entry[], opts: { total?: number; settle?: number } = {}) {
  flushSync(() => root.render(<Harness initial={viewOf(entries, opts.total)} />));
  await frames(2);
  await sleep(opts.settle ?? 1200);
}
async function unmount() {
  flushSync(() => root.render(<></>));
  await frames(2);
}
async function apply(f: (v: V) => V, wait = 3) {
  flushSync(() => setView(f));
  await frames(wait);
}

interface Step {
  readonly tags: readonly string[];
  readonly f: (v: V) => V;
}
/**
 * A turn as the host streams it: the owner's message lands, each reply streams in and is stored, its tools run until
 * their results are stored, and the run ends (`settle`). Tags name the moments scenarios act at.
 */
function turnSteps(turn: Entry[]): Step[] {
  const steps: Step[] = [];
  const [user, ...rest] = turn;
  steps.push({
    tags: ["user"],
    f: (v) => ({ ...v, entries: [...v.entries, user!], total: v.total + 1, state: { running: true, streaming: true }, draft: { parts: [] } }),
  });
  const results = rest.filter((e) => e.kind === "tool_result").length;
  let resultsSeen = 0;
  let tools: DraftToolCall[] = [];
  for (const e of rest) {
    if (e.kind === "assistant") {
      const texts = e.parts.filter((p) => p.type === "text" || p.type === "thinking") as { type: "text" | "thinking"; text: string }[];
      texts.forEach((p, pi) => {
        for (const frac of [0.15, 0.4, 0.7, 1]) {
          const blocks = texts
            .slice(0, pi + 1)
            .map((q, qi) => ({ type: q.type, text: qi < pi ? q.text : q.text.slice(0, Math.ceil(q.text.length * frac)), done: qi < pi }));
          const t = tools;
          const tag = p.type === "text" ? `answer:${Math.round(frac * 100)}` : `thinking:${Math.round(frac * 100)}`;
          steps.push({ tags: [tag], f: (v) => ({ ...v, draft: { parts: [...t, ...blocks] } }) });
        }
      });
      for (const p of e.parts)
        if (p.type === "tool_call")
          tools = [...tools, { type: "tool_call", callId: p.callId, name: p.name, args: p.args, step: p.step, startedAt: Date.now() }];
      const t = tools;
      steps.push({ tags: ["stored"], f: (v) => ({ ...v, entries: [...v.entries, e], total: v.total + 1, draft: { parts: t } }) });
    } else if (e.kind === "tool_result") {
      tools = tools.filter((tool) => tool.callId !== e.callId);
      const t = tools;
      resultsSeen += 1;
      const tags = [`result:${resultsSeen}`, ...(resultsSeen === results ? ["last-result"] : [])];
      steps.push({ tags, f: (v) => ({ ...v, entries: [...v.entries, e], total: v.total + 1, draft: { parts: t } }) });
    } else {
      steps.push({ tags: [e.kind], f: (v) => ({ ...v, entries: [...v.entries, e], total: v.total + 1 }) });
    }
  }
  steps.push({ tags: ["settle"], f: (v) => ({ ...v, state: { running: false, streaming: false }, draft: { parts: [] } }) });
  return steps;
}

/** Sends the turn's message the way the composer does when idle: drawn at once, then down to the bottom. */
async function sendEcho(turn: Entry[]) {
  const user = turn[0] as Extract<Entry, { kind: "user" }>;
  flushSync(() => setSending([{ key: `k-${user.seq}`, conversation: "lab", text: user.text, afterSeq: current.entries.at(-1)!.seq, queuedIds: [] }]));
  convRef.current?.scrollToBottom();
  await frames(4);
}

interface StepLog {
  readonly tags: readonly string[];
  readonly dist: number;
}
/** Replays a turn; `at[tag]` runs after the step with that tag. Returns the bottom distance after every step. */
async function replay(turn: Entry[], at: Record<string, () => Promise<void>> = {}): Promise<StepLog[]> {
  const steps = turnSteps(turn);
  const missing = Object.keys(at).filter((tag) => !steps.some((s) => s.tags.includes(tag)));
  if (missing.length) throw new Error(`no step tagged ${missing.join(", ")}`);
  const log: StepLog[] = [];
  for (const step of steps) {
    if (step.tags.includes("user")) flushSync(() => setSending([]));
    await apply(step.f);
    if (step.tags.includes("settle")) await sleep(450); // fold transitions
    log.push({ tags: step.tags, dist: dist() });
    for (const tag of step.tags) await at[tag]?.();
  }
  return log;
}

const checks: Check[] = [];
/** Details a scenario leaves for a failure report. */
let info: unknown;
function atMost(name: string, value: number, limit: number) {
  checks.push({ name, ok: value <= limit, detail: `${Number.isFinite(value) ? +value.toFixed(1) : value} (limit ${limit})` });
}
function atLeast(name: string, value: number, limit: number) {
  checks.push({ name, ok: value >= limit, detail: `${+value.toFixed(1)} (at least ${limit})` });
}
function truthy(name: string, ok: boolean, detail = "") {
  checks.push({ name, ok, detail });
}
const maxOf = (xs: number[]) => xs.reduce((a, b) => Math.max(a, b), 0);
/** Following the bottom: within 2px after every step (the glide after a send has landed before the stream starts). */
const BOTTOM = 2;
/** Holding a place: what the reader looks at moves less than a pixel. */
const HOLD = 1;

const scenarios: Record<string, () => Promise<unknown>> = {
  /** Sent, then left alone: it follows the reply to its end and stays there. */
  async sentAndIdle() {
    await mount(LAB.history);
    atMost("opens at the bottom", dist(), BOTTOM);
    await sendEcho(LAB.turn);
    await sleep(1000);
    const log = await replay(LAB.turn);
    atMost("follows every step", maxOf(log.map((s) => s.dist)), BOTTOM);
    await sleep(500);
    await snap("settled");
    atMost("at the bottom after it settles", dist(), BOTTOM);
  },

  /** Sent, then went up to read earlier messages: what they read stays put through the stream and the fold. */
  async sentThenReadEarlier() {
    await mount(LAB.history);
    await sendEcho(LAB.turn);
    await sleep(1000);
    let was: { id: string; off: number } | undefined;
    const drifts: number[] = [];
    await replay(LAB.turn, {
      "thinking:40": async () => {
        if (was) return;
        await readerScroll(-1500);
        was = firstVisible();
      },
      stored: async () => void (was && drifts.push(driftOf(was))),
      "answer:70": async () => void (was && drifts.push(driftOf(was))),
      settle: async () => void (was && drifts.push(driftOf(was))),
    });
    truthy("scrolled up", Boolean(was));
    atMost("the row read never moves", maxOf(drifts), HOLD);
    atLeast("still away from the bottom", dist(), 500);
  },

  /** Scrolled up a little, watching the open steps, when the answer starts: the steps close below the reader's place. */
  async watchingStepsClose() {
    await mount(LAB.history);
    await sendEcho(LAB.turn);
    await sleep(1000);
    let prev: { id: string; off: number } | undefined;
    let headOpen: string | null = null;
    const drifts: Record<string, number> = {};
    await replay(LAB.turn, {
      "last-result": async () => {
        await readerScroll(-120);
        headOpen = lastRow().querySelector("button[aria-expanded='true']")?.getAttribute("aria-expanded") ?? null;
        const all = rows();
        const p = all.at(-2)!;
        prev = { id: p.getAttribute("data-row-id")!, off: topOf(p)! };
      },
      "answer:15": async () => {
        await sleep(300);
        if (prev) drifts.answerStarts = driftOf(prev);
        await snap("steps-closed");
      },
      settle: async () => {
        if (prev) drifts.settled = driftOf(prev);
      },
    });
    truthy("steps were open on screen", headOpen === "true", `${headOpen}`);
    atMost("nothing above moves as they close", drifts.answerStarts ?? Number.POSITIVE_INFINITY, HOLD);
    atMost("nothing above moves as the turn folds", drifts.settled ?? Number.POSITIVE_INFINITY, HOLD);
  },

  /** Reading the start of the answer, the steps above it, when the turn folds: the answer stays where it is. */
  async readingAnswerFolds() {
    let away = 0;
    await mount(LAB.history);
    await sendEcho(LAB.turn);
    await sleep(1000);
    let para: Element | null = null;
    let before: number | null = null;
    await replay(LAB.turn, {
      "answer:100": async () => {
        // Up off the bottom, the steps and the start of the answer still on screen.
        await readerScroll(-150);
        away = dist();
        para = lastRow().querySelector("[data-final-answer] p");
        before = topOf(para);
      },
    });
    await sleep(300);
    await snap("folded");
    const now = para && (para as Element).isConnected ? para : lastRow().querySelector("[data-final-answer] p");
    atLeast("reader was off the bottom", away, 100);
    truthy("reader was on the answer", before !== null && before > 0 && before < box().clientHeight, `${before}`);
    atMost("the answer stays put", before === null ? Number.POSITIVE_INFINITY : Math.abs((topOf(now) ?? 1e9) - before), HOLD);
  },

  /** A past turn's steps opened by the owner, then a new message: the click keeps its place, the steps stay open. */
  async openedStepsThenSend() {
    await mount(LAB.history);
    const heads = rows()
      .flatMap((r) => [...r.querySelectorAll<HTMLElement>("button[aria-expanded='false']")])
      .filter((h) => topOf(h)! > 60 && topOf(h)! < box().clientHeight - 60);
    truthy("a closed process on screen", heads.length > 0, `${heads.length}`);
    const head = heads.at(-1)!;
    const rowId = head.closest("[data-row-id]")!.getAttribute("data-row-id")!;
    const label = head.textContent;
    const t0 = topOf(head)!;
    head.click();
    await sleep(600);
    atMost("the clicked head stays under the pointer", Math.abs(topOf(head)! - t0), HOLD);
    await sendEcho(LAB.turn);
    await sleep(1000);
    const log = await replay(LAB.turn);
    atMost("follows the reply", maxOf(log.map((s) => s.dist)), BOTTOM);
    const again = [...(row(rowId)?.querySelectorAll("button[aria-expanded]") ?? [])].find((b) => b.textContent === label);
    truthy("the opened steps are still open", again?.getAttribute("aria-expanded") === "true", `${again?.getAttribute("aria-expanded")}`);
  },

  /** Opening and closing a past turn's steps while reading up there: the head clicked stays under the pointer. */
  async toggleWhileReading() {
    await mount(LAB.history);
    await readerScroll(-2500);
    const head = rows()
      .flatMap((r) => [...r.querySelectorAll<HTMLElement>("button[aria-expanded='false']")])
      .find((h) => topOf(h)! > 60 && topOf(h)! < box().clientHeight - 100);
    truthy("a closed process on screen", Boolean(head));
    if (!head) return;
    const t0 = topOf(head)!;
    head.click();
    await sleep(600);
    atMost("open: the head stays", Math.abs(topOf(head)! - t0), HOLD);
    head.click();
    await sleep(600);
    atMost("close: the head stays", Math.abs(topOf(head)! - t0), HOLD);
    atLeast("still reading up there", dist(), 1000);
  },

  /** Reading earlier messages, then sends: it glides to the bottom and follows the reply. */
  async sendWhileReading() {
    await mount(LAB.history);
    await readerScroll(-2200);
    atLeast("was reading up", dist(), 1500);
    await sendEcho(LAB.turn);
    await sleep(1100);
    atMost("glided to the bottom", dist(), BOTTOM);
    const log = await replay(LAB.turn);
    atMost("follows the reply", maxOf(log.map((s) => s.dist)), BOTTOM);
  },

  /** Goes up during the reply, then the jump-to-bottom button: back down, following again to the end. */
  async upThenJumpButton() {
    await mount(LAB.history);
    await sendEcho(LAB.turn);
    await sleep(1000);
    let was: { id: string; off: number } | undefined;
    const drifts: number[] = [];
    let back = -1;
    const after: number[] = [];
    await replay(LAB.turn, {
      "result:1": async () => {
        await readerScroll(-900);
        was = firstVisible();
      },
      "result:2": async () => void (was && drifts.push(driftOf(was))),
      "result:3": async () => {
        if (was) drifts.push(driftOf(was));
        was = undefined;
        convRef.current?.scrollToBottom();
        await sleep(1100);
        back = dist();
      },
      "answer:70": async () => void after.push(dist()),
      settle: async () => void after.push(dist()),
    });
    atMost("up there, the row read stays", maxOf(drifts), HOLD);
    atMost("the button brings it down", back, BOTTOM);
    atMost("then follows the reply", maxOf(after), BOTTOM);
  },

  /** Another message while the reply is running: it queues (no echo), the running turn stays one live turn. */
  async sendDuringRun() {
    await mount(LAB.history);
    await sendEcho(LAB.turn);
    await sleep(1000);
    const turnId = LAB.turn.find((e) => e.kind === "assistant")!.id;
    const inTurn: boolean[] = [];
    const log = await replay(LAB.turn, {
      "result:2": async () => {
        flushSync(() => setSteers([{ id: "q1", mode: "steer", text: "Also check the settings page.", createdAt: Date.now() }]));
        convRef.current?.scrollToBottom();
        await sleep(1000);
      },
      "answer:40": async () => {
        const text = (LAB.turn.at(-1) as Extract<Entry, { kind: "assistant" }>).parts.find((p) => p.type === "text") as { text: string };
        inTurn.push(Boolean(row(turnId)?.textContent?.includes(text.text.split("\n\n")[1]!.slice(0, 20))));
      },
    });
    truthy("the streaming answer stays in its turn", inTurn.length > 0 && inTurn.every(Boolean), JSON.stringify(inTurn));
    atMost("follows the reply", maxOf(log.slice(log.findIndex((s) => s.tags.includes("result:2"))).map((s) => s.dist)), BOTTOM);
  },

  /** Idle, sends, and the new turn's stream arrives before its message is stored: it is drawn below the message. */
  async newTurnBeforeMessageLands() {
    await mount(LAB.history);
    await sendEcho(LAB.turn);
    await apply((v) => ({ ...v, state: { running: true, streaming: true }, draft: { parts: [{ type: "text", text: "Starting on it now." }] } }));
    await sleep(200);
    await snap("stream-below-message");
    const bubble = [...box().querySelectorAll("*")].find((el) => el.children.length === 0 && el.textContent === (LAB.turn[0] as { text: string }).text);
    const draft = [...box().querySelectorAll("p")].find((p) => p.textContent?.includes("Starting on it now."));
    truthy("the message is drawn", Boolean(bubble));
    truthy("the new stream is below it", Boolean(bubble && draft && topOf(draft)! > topOf(bubble)!), `${topOf(bubble)} / ${topOf(draft)}`);
    truthy("not inside the previous turn", !lastRow().textContent?.includes("Starting on it now."));
  },

  /** Stopped mid-reply: at the bottom it stays at the bottom; reading above, nothing moves. */
  async stoppedMidway() {
    for (const reading of [false, true]) {
      await unmount();
      await mount(LAB.history, { settle: 800 });
      await sendEcho(LAB.turn);
      await sleep(1000);
      flushSync(() => setSending([]));
      const steps = turnSteps(LAB.turn);
      const cut = steps.findIndex((s) => s.tags.includes("result:2"));
      for (const s of steps.slice(0, cut + 1)) await apply(s.f);
      await sleep(300);
      const was = reading ? (await readerScroll(-700), firstVisible()) : undefined;
      await apply((v) => ({ ...v, state: { running: false, streaming: false }, draft: { parts: [] } }));
      await sleep(500);
      if (was) atMost("reading: nothing moves", driftOf(was), HOLD);
      else atMost("at the bottom: stays there", dist(), BOTTOM);
    }
  },

  /** Two messages in a row at the bottom. */
  async twoInARow() {
    await mount(LAB.history);
    await sendEcho(LAB.turn);
    await sleep(1000);
    const a = await replay(LAB.turn);
    await sendEcho(LAB.turn2);
    await sleep(1000);
    const b = await replay(LAB.turn2);
    atMost("first follows", maxOf(a.map((s) => s.dist)), BOTTOM);
    atMost("second follows", maxOf(b.map((s) => s.dist)), BOTTOM);
  },

  /** Leaves and comes back: at the bottom it opens at the bottom; reading higher it opens on the same row, also after
   *  the reply went on while away. */
  async leaveAndReturn() {
    await mount(LAB.history);
    await unmount();
    await mount(LAB.history, { settle: 800 });
    atMost("back at the bottom", dist(), BOTTOM);
    await readerScroll(-1800);
    const was = firstVisible();
    await unmount();
    await mount(LAB.history, { settle: 800 });
    atMost("back on the same row", driftOf(was), HOLD);
    await unmount();
    await mount([...LAB.history, ...LAB.turn], { settle: 800 });
    atMost("back on the same row after more arrived", driftOf(was), HOLD);
  },

  /** Resizes the window while reading (the text wraps again): the row read stays at the top. */
  async resizeWhileReading() {
    await mount([...LAB.history, ...LAB.turn]);
    await readerScroll(-1500);
    const was = firstVisible();
    const h0 = box().scrollHeight;
    await request({ resize: [560, 820] });
    await sleep(300);
    atLeast("the text wrapped again", box().scrollHeight - h0, 100);
    atMost("narrow: the row stays", driftOf(was), HOLD);
    await request({ resize: [1180, 820] });
    await sleep(300);
    atMost("wide again: the row stays", driftOf(was), HOLD);
  },

  /** The last reply offers quick replies, and the owner types a message instead: the buttons go and the live line
   *  shows as the message is drawn, so neither the run starting nor the message landing moves it afterwards. */
  async quickRepliesThenSend() {
    const history = LAB.history.slice();
    const last = history.at(-1) as Extract<Entry, { kind: "assistant" }>;
    history[history.length - 1] = {
      ...last,
      parts: [{ type: "text", text: "Which one: the steadier one, or the cheaper one to try first?" }],
      todo: "Pick one",
    };
    const dock = {
      queue: [],
      handoff: [],
      notes: [],
      attention: [],
      notices: [],
      next: { callId: "wrap-1", replies: ["The steadier one", "The cheaper one"] },
    };
    // The agent's Pi stays up between turns: `running` says so, not that a turn runs.
    flushSync(() => root.render(<Harness initial={{ ...viewOf(history), state: { running: true, streaming: false }, draft: { parts: [], dock } }} />));
    await frames(2);
    await sleep(1200);
    const lastId = rows().at(-1)!.getAttribute("data-row-id")!;
    const buttons = () => [...(row(lastId)?.querySelectorAll("button") ?? [])].filter((b) => b.textContent?.startsWith("The ")).length;
    truthy("the replies are offered", buttons() === 2, `${buttons()}`);
    const text = "Neither, tell me more.";
    const message = () => [...box().querySelectorAll("*")].find((el) => el.children.length === 0 && el.textContent === text);
    const live = () => [...box().querySelectorAll("*")].some((el) => el.children.length === 0 && el.textContent === "思考中");
    flushSync(() => setSending([{ key: "k-typed", conversation: "lab", text, afterSeq: current.entries.at(-1)!.seq, queuedIds: [] }]));
    convRef.current?.scrollToBottom();
    truthy("the buttons go as the message is drawn", buttons() === 0, `${buttons()}`);
    truthy("the live line shows with it", live());
    await sleep(1000);
    await snap("sent");
    const drawn = topOf(message());
    // The host: the run starts (the dock drops its replies), then the message is stored.
    await apply((v) => ({ ...v, state: { running: true, streaming: true }, draft: { parts: [], dock: { ...dock, next: undefined } } }));
    await sleep(200);
    const started = topOf(message());
    const seq = current.entries.at(-1)!.seq + 1;
    flushSync(() => setSending([]));
    await apply((v) => ({ ...v, entries: [...v.entries, { seq, id: `lab-${seq}`, timestamp: Date.now(), kind: "user", text }], total: v.total + 1 }));
    await sleep(200);
    atMost("the run starting does not move the message", Math.abs((started ?? 1e9) - (drawn ?? 0)), HOLD);
    atMost("the message landing does not move it", Math.abs((topOf(message()) ?? 1e9) - (drawn ?? 0)), HOLD);
    atMost("at the bottom", dist(), BOTTOM);
  },

  /** Jumps to an older message (a search result): it lands centered on it. */
  async jumpToMessage() {
    await mount([...LAB.history, ...LAB.turn, ...LAB.turn2]);
    const target = LAB.history.filter((e) => e.kind === "user")[2]!;
    flushSync(() => setJump({ seq: target.seq, nonce: 1 }));
    await sleep(1400);
    const el = box().querySelector(`[data-item-id="${target.id}"]`);
    const r = el?.getBoundingClientRect();
    truthy("the message is there", Boolean(r));
    if (r) atMost("centered", Math.abs(topOf(el)! - (box().clientHeight - r.height) / 2), 2);
  },

  /** Something above grows (a picture arriving) at the bottom and while reading. */
  async growAbove() {
    await mount(LAB.history);
    const grow = (r: HTMLElement) => {
      const pad = document.createElement("div");
      pad.style.height = "320px";
      r.prepend(pad);
    };
    grow(rows().at(-3)!);
    await sleep(150);
    atMost("at the bottom: stays there", dist(), BOTTOM);
    await readerScroll(-2000);
    const was = firstVisible();
    grow(
      rows()
        .filter((r) => r.getBoundingClientRect().bottom < boxTop() - 50)
        .at(-1)!,
    );
    await sleep(150);
    atMost("reading: the row stays", driftOf(was), HOLD);
  },

  /** An older page from the host arrives while reading near the top, and at the very top (where Chromium won't anchor). */
  async olderPageArrives() {
    for (const atTop of [false, true]) {
      await unmount();
      const all = LAB.history;
      await mount(all.slice(40), { total: all.length, settle: 900 });
      // To the top: past it, so it rests at exactly 0 the way a wheel leaves it.
      await readerScroll(atTop ? -(box().scrollTop + 200) : -(box().scrollTop - 400));
      const was = firstVisible();
      const topBefore = box().scrollTop;
      await apply((v) => ({ ...v, entries: all, total: all.length }), 4);
      await sleep(300);
      atMost(atTop ? "at the top: the row stays" : "near the top: the row stays", driftOf(was), HOLD);
      if (atTop) atMost("was at the very top", topBefore, 0);
    }
  },

  /** A long conversation opened again renders its last pages, at the bottom; going up shows the rest in place. */
  async longConversationReopens() {
    const long = labConversation(40);
    const all = [...long.history, ...long.turn, ...long.turn2];
    await mount(all);
    atMost("opens at the bottom", dist(), BOTTOM);
    const first = rows().length;
    const drifts: number[] = [];
    for (let i = 0; i < 4; i++) {
      await readerScroll(-(box().scrollTop + 200));
      const was = firstVisible();
      await sleep(400);
      drifts.push(driftOf(was));
    }
    truthy("rendered only part of it at first", first < rows().length, `${first} -> ${rows().length}`);
    atMost("each step up keeps the row read", maxOf(drifts), HOLD);
  },

  /** Delayed `entry_updated` swaps a deferred file link into an archived image (changing row height) without jumping or duplicating rows. */
  async entryUpdatedMediaHeight() {
    const fileId = "a".repeat(64);
    const fileIdAbove = "b".repeat(64);
    const makeImgFile = (id: string, name: string): FileObject => ({
      id,
      name,
      mediaType: "image/png",
      size: 64_000,
      width: 800,
      height: 600,
      sourcePath: `/Users/me/Code/app/${name}`,
    });
    const history = LAB.history.map((e) => e);
    const assistants = history.filter((e): e is Extract<Entry, { kind: "assistant" }> => e.kind === "assistant" && e.parts.some((p) => p.type === "text"));
    const targetTail = assistants.at(-1)!;
    const targetAbove = assistants.at(-10)!;
    await mount(history);
    const initialRowCount = rows().length;
    atMost("opens at the bottom", dist(), BOTTOM);

    // 1) In-place `entry_updated` near the bottom (height grows as image appears): stays pinned, no duplicate rows.
    const updatedTail: Entry = {
      ...targetTail,
      parts: [...targetTail.parts, { type: "text", text: `\n\n![Report](gooko://files/${fileId})` }],
      files: { [fileId]: makeImgFile(fileId, "report.png") },
      embeddedFileIds: [fileId],
    };
    await apply(
      (v) => ({
        ...v,
        mediaRev: (v.mediaRev ?? 0) + 1,
        entries: v.entries.map((e) => (e.seq === targetTail.seq ? updatedTail : e)),
      }),
      4,
    );
    await sleep(200);
    truthy("no duplicate row added", rows().length === initialRowCount, `${initialRowCount} -> ${rows().length}`);
    atMost("at the bottom: stays pinned after entry_updated", dist(), BOTTOM);

    // 2) Scroll up so `targetAbove` is above the viewport, then update it in-place with an image.
    await readerScroll(-1600);
    const was = firstVisible();
    const updatedAbove: Entry = {
      ...targetAbove,
      parts: [...targetAbove.parts, { type: "text", text: `\n\n![Older shot](gooko://files/${fileIdAbove})` }],
      files: { [fileIdAbove]: makeImgFile(fileIdAbove, "older.png") },
      embeddedFileIds: [fileIdAbove],
    };
    await apply(
      (v) => ({
        ...v,
        mediaRev: (v.mediaRev ?? 0) + 1,
        entries: v.entries.map((e) => (e.seq === targetAbove.seq ? updatedAbove : e)),
      }),
      4,
    );
    await sleep(200);
    atMost("reading below updated row: stays anchored", driftOf(was), HOLD);
  },

  /** Opens a select at the foot of the window (first-run setup's language): the window itself stays where it is. The
   *  list takes focus before it is placed, which pulled the whole page up to it for one frame. */
  async selectAtTheFoot() {
    const options = ["a", "b", "c"].map((value) => ({ value, label: value }));
    flushSync(() =>
      root.render(
        <div style={{ display: "flex", height: "100%", alignItems: "flex-end" }}>
          <Select options={options} value="b" onChange={noop} aria-label="lab" />
        </div>,
      ),
    );
    await sleep(300);
    let moved = 0;
    const onScroll = (event: Event) => {
      if (event.target === document) moved += 1;
    };
    document.addEventListener("scroll", onScroll, true);
    const trigger = document.querySelector<HTMLElement>("[role=combobox]")!;
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await sleep(500);
    document.removeEventListener("scroll", onScroll, true);
    truthy("the list opened", document.querySelectorAll("[role=option]").length === options.length, "");
    atMost("the window did not scroll", moved, 0);
  },

  /** Text selected in a message offers to quote it, over the selection; words of two messages, or of none, do not. */
  async quoteSelection() {
    const quotes: MessageQuote[] = [];
    flushSync(() =>
      root.render(
        <QuoteActionsContext value={{ quote: (quote) => quotes.push(quote) }}>
          <Harness initial={viewOf(LAB.history)} />
        </QuoteActionsContext>,
      ),
    );
    await sleep(1200);
    const button = () => document.querySelector<HTMLElement>("[data-quote-toolbar]:not([data-ending-style]) button");
    const answers = [...box().querySelectorAll<HTMLElement>("[data-final-answer]")];
    const answer = answers.at(-1)!;
    const paragraph = answer.querySelector("p")!;
    paragraph.scrollIntoView({ block: "center" });
    // As a triple click leaves it: the end is at the start of the block after.
    const after = document.createRange();
    after.selectNodeContents(paragraph);
    after.setEnd(paragraph.nextElementSibling!, 0);
    const select = async (range: Range | undefined) => {
      getSelection()!.removeAllRanges();
      if (range) getSelection()!.addRange(range);
      await sleep(400);
    };
    await select(after);
    const shown = button()?.getBoundingClientRect();
    const words = paragraph.getBoundingClientRect();
    truthy("offered over the selection", Boolean(shown && shown.bottom <= words.top && shown.bottom > words.top - 40), JSON.stringify([shown, words]));
    button()?.click();
    await sleep(400);
    const entry = LAB.history.findLast((e) => e.kind === "assistant");
    truthy(
      "the quote is those words, and leads back to the answer",
      quotes[0]?.text === paragraph.textContent && quotes[0]?.seq === entry?.seq,
      JSON.stringify(quotes),
    );
    truthy("the selection and its button are gone", getSelection()!.isCollapsed && !button(), "");
    const across = document.createRange();
    across.setStart(answers.at(-2)!, 0);
    across.setEnd(answer, 1);
    await select(across);
    truthy("not offered across two messages", !button(), "");
  },
};

void (async () => {
  const name = new URLSearchParams(location.search).get("sc") ?? "";
  if (name === "__list") {
    window.LAB_RESULT = { name, checks: [], info: Object.keys(scenarios) };
    return;
  }
  try {
    const run = scenarios[name];
    if (!run) throw new Error(`no scenario ${name}`);
    await run();
    window.LAB_RESULT = { name, checks, info };
  } catch (e) {
    window.LAB_ERROR = String((e as Error)?.stack ?? e);
  }
})();
