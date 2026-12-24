// An `ask_user` card that waits inside its turn: the tool call holds
// until its person answers, and the answer is the call's result, so the turn goes on. It waits at most `ASK_WAIT_MS`;
// then, or when the server drains or holds, it is parked: the call returns what it always returned
// (`awaiting_owner_response`) and the card stays open. When the question is all there is left to do the agent keeps the
// call open in its store (src/agent/rests.ts): the turn is over for everyone, its process may end, and the answer goes
// on with it, however late (`answers` of a `prompt`). The call then asks here again and gets the answer from the record. Otherwise
// the call ends, and the answer starts a new turn.
//
// With `keepWorking` nothing waits: the call returns at once (`asked`) and the agent goes on with what does not depend
// on the answer. The answer is a message: steered into the turn that runs, else the start of a new one. Several such
// cards may be open; a message its person writes to the turn meanwhile leaves them open, as it may be of something
// else, and the agent takes them back (`questions: []`) when it was the answer.
//
// Only which call waits in a running turn, and how to answer it, lives here, in memory: a restart leaves no call
// waiting, so every open card is a parked one. The card itself is the attention row; whatever resolves it (typing
// instead, Stop, archiving) lets the call go through `AttentionStore`'s resolved listener.

import { type AttentionRow, type AttentionStore, keepsWorking } from "./attention/store.ts";
import type { ConversationHost } from "./conversations.ts";
import type { AnswerItem, Command, PendingDecisionFact, PendingDecisionQuestion, ServerMessage } from "./protocol.ts";
import { CONFIRMATION_FACT_CHARS, normalizeAskQuestions } from "./shared/ask-questions.ts";
import { DAY_MS } from "./shared/step-time.ts";
import type { ConversationRow, Store } from "./store.ts";

/** What an in-turn `ask_user` call gets back. */
export type AskOutcome =
  | { readonly status: "answered"; readonly answers: readonly AnswerItem[]; readonly note?: string }
  /** Its person wrote instead: their message is what the model reads next. */
  | { readonly status: "superseded" }
  /** Parked: the turn ends, the card stays open. */
  | { readonly status: "awaiting_owner_response" }
  /** The agent goes on without it: the answer comes as a message. */
  | { readonly status: "asked" }
  /** Stopped, archived, or its Pi is gone: nobody reads the result. */
  | { readonly status: "cancelled" };

/** The person writing (`chat`, `handover`): a card waiting in the turn gives way to it. */
export const personWrites = (input: { readonly origin?: string; readonly intent?: string }): boolean =>
  input.origin === "owner" && (input.intent === "chat" || input.intent === "handover");

/** Most prompt caches keep a few minutes: past that, going on in this turn costs what a new one does. */
export const ASK_WAIT_MS = 5 * 60_000;
/** Time for whoever is looking at the screen to answer before the card is pushed. */
export const ASK_PUSH_GRACE_MS = 20_000;

interface Waiting {
  readonly callId: string;
  readonly settle: (outcome: AskOutcome) => void;
  readonly timers: readonly (NodeJS.Timeout | undefined)[];
}

export interface InTurnAsksOptions {
  readonly waitMs?: number;
  readonly pushGraceMs?: number;
  /** A card started or stopped waiting in its turn: its conversation's dock and status change. */
  readonly changed: (conversationId: string) => void;
  /** The card is still open after the grace: time to tell its person (once per card). */
  readonly pushDue?: (conversationId: string, callId: string) => void;
}

export class InTurnAsks {
  readonly #waits = new Map<string, Waiting>();
  readonly #options: InTurnAsksOptions;

  constructor(attention: AttentionStore, options: InTurnAsksOptions) {
    this.#options = options;
    attention.addResolvedListener((row, resolution) => {
      if (this.#waits.get(row.conversationId)?.callId !== row.id) return;
      // An answer settles its call itself (`answer`), with what was answered.
      if (resolution === "answered") return;
      this.#settle(row.conversationId, resolution === "superseded" ? { status: "superseded" } : { status: "cancelled" });
    });
  }

  /** The call waiting in this conversation's turn, if one is. */
  waiting(conversationId: string): string | undefined {
    return this.#waits.get(conversationId)?.callId;
  }

  /** Holds call `callId` (its card already open) until it is answered, written past, parked or stopped. One per conversation. */
  wait(conversationId: string, callId: string): Promise<AskOutcome> {
    return new Promise<AskOutcome>((resolve) => {
      const park = setTimeout(() => this.#settle(conversationId, { status: "awaiting_owner_response" }), this.#options.waitMs ?? ASK_WAIT_MS).unref();
      this.#waits.set(conversationId, { callId, settle: resolve, timers: [park, this.pushLater(conversationId, callId)] });
      this.#options.changed(conversationId);
    });
  }

  /** Tells the person of a card if it is still open after the grace. */
  pushLater(conversationId: string, callId: string): NodeJS.Timeout | undefined {
    const { pushDue, pushGraceMs = ASK_PUSH_GRACE_MS } = this.#options;
    return pushDue && setTimeout(() => pushDue(conversationId, callId), pushGraceMs).unref();
  }

  /** Answers the waiting call; false when `callId` is not the one waiting (it was parked: the answer is a new turn). */
  answer(conversationId: string, callId: string, answers: readonly AnswerItem[], note?: string): boolean {
    if (this.#waits.get(conversationId)?.callId !== callId) return false;
    this.#settle(conversationId, { status: "answered", answers, ...(note ? { note } : {}) });
    return true;
  }

  /**
   * Takes an `answer` command (claimed and recorded) for the call waiting in the turn: the answer is that call's
   * result, not a message for Pi. The command stays in the record, bound to the run, so the turn counts its person in.
   */
  answerCommand(store: Store, runId: string | undefined, id: string, key: string, command: Extract<Command, { type: "answer" }>): ServerMessage {
    store.setCommandRunId(key, runId ?? null);
    // The call first: resolving the card recomputes the status, which must not see a wait on a closed card.
    this.answer(id, command.request, command.answers, command.note);
    store.attention.commitAnswerClaim(command.request, key);
    // "handled", like an extension's own command: delivered, though no user message stores it (reconciliation).
    store.setCommandState(key, "sent", undefined, "handled");
    return { t: "ack", key, status: "accepted" };
  }

  /** Parks the waiting calls (one conversation's, or all): the server drains or holds. */
  park(conversationId?: string): void {
    for (const id of conversationId === undefined ? [...this.#waits.keys()] : [conversationId]) {
      this.#settle(id, { status: "awaiting_owner_response" });
    }
  }

  /** The conversation's Pi is gone: nothing waits there any more (its card stays open, parked). */
  drop(conversationId: string): void {
    this.#settle(conversationId, { status: "cancelled" });
  }

  #settle(conversationId: string, outcome: AskOutcome): void {
    const waiting = this.#waits.get(conversationId);
    if (!waiting) return;
    this.#waits.delete(conversationId);
    for (const timer of waiting.timers) clearTimeout(timer);
    waiting.settle(outcome);
    this.#options.changed(conversationId);
  }
}

interface AskContext {
  readonly store: Store;
  readonly host: Pick<ConversationHost, "askWaiting" | "waitForAnswer">;
}

interface AskUserContext extends AskContext {
  readonly host: Pick<ConversationHost, "askWaiting" | "askedMeanwhile" | "isHandedOver" | "waitForAnswer">;
}

/**
 * The bridge's `ask_user`: opens the card, then waits in the turn for the answer, which is the call's result (or for
 * the card to be written past or parked). With `keepWorking` it does not wait; with no questions it takes back the
 * cards the agent went on without.
 */
export async function askUserDialog(ctx: AskUserContext, row: ConversationRow, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const callId = typeof input.callId === "string" && input.callId.trim() ? input.callId.trim() : "";
  if (!callId) throw new Error("callId is required");
  if (Array.isArray(input.questions) && input.questions.length === 0) {
    const open = ctx.store.attention.resolveConversation(row.id, "cancelled", callId, keepsWorking);
    return { ok: true, status: "withdrawn", cards: open.length };
  }
  const questions = normalizeAskQuestions(callId, Array.isArray(input.questions) ? input.questions : []);
  if (!questions?.length) throw new Error("questions must be a non-empty array of valid ask_user questions");
  const card = ctx.store.attention.get(callId);
  if (card?.conversationId === row.id) return { ok: true, id: callId, questionCount: questions.length, ...askedAgain(ctx, card) };
  if (input.keepWorking === true) {
    ctx.store.attention.open({ id: callId, conversationId: row.id, kind: "question", payload: { callId, questions, keepsWorking: true } });
    ctx.host.askedMeanwhile(row.id, callId);
    return { ok: true, id: callId, questionCount: questions.length, status: "asked" };
  }
  // One card waits at a time: a second would close the first, which its own turn still waits on.
  if (ctx.host.askWaiting(row.id)) throw new Error("A card already waits for an answer in this turn: put every question in one ask_user call (up to 4).");
  return { ok: true, id: callId, questionCount: questions.length, ...(await askInTurn(ctx, row, callId, questions)) };
}

/** What became of a card whose call asks again, because its person answered or its agent died meanwhile. */
function askedAgain({ store, host }: AskUserContext, card: AttentionRow): AskOutcome {
  if (keepsWorking(card)) return { status: "asked" };
  const claim = store.attention.claimedBy(card.id);
  // An answer that is not on its way to the agent yet may still be refused, and comes as a message of its own.
  const taken = claim !== undefined && host.isHandedOver(card.conversationId, claim) ? claim : undefined;
  const key = card.resolution === "answered" ? card.resolvedBy : taken;
  const details = key ? store.commandMetaBatch([key]).get(key)?.details : undefined;
  if (details?.kind === "answer") return { status: "answered", answers: details.answers, ...(details.note ? { note: details.note } : {}) };
  if (card.resolution === "superseded") return { status: "superseded" };
  return { status: card.resolvedAt === null ? "awaiting_owner_response" : "cancelled" };
}

/**
 * The call an `answer` command is the result of, if its turn rests on it. The answer to a card its agent goes on without
 * is always a message: that call ended with `asked`, also when its agent died before it could say so.
 */
export function answeredCall(attention: Pick<AttentionStore, "get">, command: Command): string | undefined {
  if (command.type !== "answer") return undefined;
  const card = attention.get(command.request);
  return card && keepsWorking(card) ? undefined : command.request;
}

/**
 * When the turn that rests on this very card is taken to have begun, if the command answers it: with the card, since the
 * apps leave out the time it waited. They hear of no wait over a day (src/shared/step-time.ts), so that is left out here.
 */
export function goesOnFrom(attention: Pick<AttentionStore, "get">, restsOn: string | undefined, command: Command, now = Date.now()): number | undefined {
  if (restsOn === undefined || restsOn !== answeredCall(attention, command)) return undefined;
  const askedAt = attention.get(restsOn)?.createdAt;
  return askedAt !== undefined && now - askedAt > DAY_MS ? now : askedAt;
}

/** Whether run `startedAt` asked its person something that they can still answer, and waits on it, whatever became of its agent. */
export const waitsForAnswer = (store: Store, id: string, startedAt: number): boolean =>
  store.attention.blockingRows(id).some((row) => row.kind === "question" && row.expiresAt === null && row.createdAt >= startedAt);

/** What the server asks before it does something that cannot be taken back. */
export interface Confirmation {
  readonly question: string;
  readonly context?: string;
  readonly facts?: readonly PendingDecisionFact[];
  readonly yes: string;
  readonly no: string;
  /** A second yes, that also holds from now on: `remember` keeps it. */
  readonly always?: { readonly label: string; readonly remember: () => void };
}

/**
 * Asks the person on a card, inside the call `callId`, whether to go ahead; undefined when they said yes, else what the
 * model is told. Only the exact `yes` (or `always`) with nothing added counts: more words, a skip, a message instead, Stop or no
 * answer in time all leave things as they are, and the card does not stay to be answered after its call is over.
 */
export async function confirmInTurn(ctx: AskContext, row: ConversationRow, callId: string, ask: Confirmation): Promise<Record<string, unknown> | undefined> {
  if (row.kind === "run")
    throw new Error("This needs your person's yes, and nobody is there to give it in a background run: tell them what you would do instead.");
  if (!callId) throw new Error("callId is required");
  if (ctx.host.askWaiting(row.id)) throw new Error("A card already waits for your person's answer in this turn: call this again once it is answered.");
  const { yes, no, always, ...card } = ask;
  const options = [yes, always?.label, no].flatMap((label) => label ?? []).map((label) => ({ label }));
  const questions = normalizeAskQuestions(callId, [{ ...card, options }], CONFIRMATION_FACT_CHARS);
  // It ends with its call, also when a restart takes the call away: answering it later would do nothing.
  const outcome = await askInTurn(ctx, row, callId, questions, Date.now() + ASK_WAIT_MS + ASK_PUSH_GRACE_MS);
  if (outcome.status !== "answered") ctx.store.attention.resolve(callId, "expired", "confirmation");
  if (outcome.status === "answered") {
    const [answer] = outcome.answers;
    if (answer && !answer.skipped && !outcome.note?.trim()) {
      if (answer.answer === yes) return undefined;
      if (always && answer.answer === always.label) {
        always.remember();
        return undefined;
      }
    }
    return { ok: true, done: false, status: "declined", answer: answer?.answer, ...(outcome.note ? { note: outcome.note } : {}) };
  }
  if (outcome.status !== "awaiting_owner_response") return { ok: true, done: false, status: outcome.status };
  return { ok: true, done: false, status: "unanswered", next: "Nothing was changed. Say so in one line; your person can ask for it again." };
}

/** Opens a card and waits for it in the turn. */
function askInTurn(
  ctx: AskContext,
  row: ConversationRow,
  callId: string,
  questions: readonly PendingDecisionQuestion[],
  expiresAt?: number,
): Promise<AskOutcome> {
  ctx.store.attention.open({ id: callId, conversationId: row.id, kind: "question", payload: { callId, questions }, ...(expiresAt ? { expiresAt } : {}) });
  return ctx.host.waitForAnswer(row.id, callId);
}
