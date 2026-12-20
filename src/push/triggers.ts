// Post-projection push notification trigger helpers called from Gooko.#settled, Gooko.#stored and routine failure hooks.
import type { ConversationHost } from "../conversations.ts";
import { lastAssistantFromEntries } from "../gooko/helpers.ts";
import type { GookoHome } from "../home.ts";
import { say } from "../local-text.ts";
import type { ClientPresenceState } from "../protocol.ts";
import { clientUiLanguage } from "../reply-language.ts";
import { stripGookoComments } from "../shared/gooko-comments.ts";
import type { ConversationRow, Store } from "../store.ts";
import type { SecretVaults } from "../vault/vaults.ts";
import { type NoticeSources, pushEvent } from "./notice.ts";
import { isDesktopPlatform } from "./routing.ts";
import { type ClientPresenceSnapshot, type PushClientPresence, PushService } from "./service.ts";

const PRESENCE_STATES = new Set<ClientPresenceState>(["focused", "present", "away"]);

export function parsePresenceState(value: unknown): ClientPresenceState | undefined {
  return typeof value === "string" && PRESENCE_STATES.has(value as ClientPresenceState) ? (value as ClientPresenceState) : undefined;
}

/** The presence a `hello` reports. A connection that reports none (a script, a test) is `away`: it takes no part in routing. */
export function resolveInitialPresence(message?: { readonly state?: ClientPresenceState; readonly conversationId?: string }): {
  readonly state: ClientPresenceState;
  readonly activeConversationId: string | null;
} {
  const state: ClientPresenceState = message?.state ?? "away";
  const activeConversationId = state === "focused" && message?.conversationId ? message.conversationId : null;
  return { state, activeConversationId };
}

/** Applies a `set_client_state` RPC payload. */
export function applyClientStateParams(
  target: { state: ClientPresenceState; activeConversationId: string | null; canNotify: boolean },
  params: Readonly<Record<string, unknown>>,
): { readonly stateChanged: boolean; readonly state: ClientPresenceState } {
  const prevState = target.state;
  const nextState = parsePresenceState(params.state);
  if (!nextState) throw new Error("state must be focused, present, or away");
  const conversationId = typeof params.conversationId === "string" && params.conversationId.length <= 200 ? params.conversationId.trim() : "";
  target.state = nextState;
  target.activeConversationId = nextState === "focused" && conversationId ? conversationId : null;
  if (typeof params.canNotify === "boolean") target.canNotify = params.canNotify;
  return { stateChanged: prevState !== nextState, state: nextState };
}

/**
 * Each of the person's devices as push routing sees it: the freshest socket per device. With `agentAloneAtHost` (only
 * computer control has used the host Mac lately, src/host-activity.ts) the host's own Gooko app counts as `away`: its
 * `present` comes from the agent's input, not from someone at it.
 */
export function snapshotPresenceForUser(
  live: Iterable<{
    readonly userId: string;
    readonly deviceId: string;
    readonly platform: ClientPresenceSnapshot["platform"];
    readonly state: ClientPresenceState;
    readonly activeConversationId: string | null;
    readonly canNotify: boolean;
    readonly isLocal?: boolean;
    readonly connectedAt?: number;
    readonly lastActiveAt?: number;
  }>,
  userId: string,
  agentAloneAtHost = false,
): ClientPresenceSnapshot[] {
  const byDevice = new Map<
    string,
    {
      readonly snapshot: ClientPresenceSnapshot;
      readonly lastActiveAt: number;
      readonly connectedAt: number;
    }
  >();
  for (const ctx of live) {
    if (ctx.userId !== userId) continue;
    const lastActiveAt = ctx.lastActiveAt ?? 0;
    const connectedAt = ctx.connectedAt ?? 0;
    const prev = byDevice.get(ctx.deviceId);
    if (prev && (prev.lastActiveAt > lastActiveAt || (prev.lastActiveAt === lastActiveAt && prev.connectedAt > connectedAt))) continue;
    const nobodyThere = agentAloneAtHost && ctx.isLocal === true && isDesktopPlatform(ctx.platform);
    byDevice.set(ctx.deviceId, {
      snapshot: {
        deviceId: ctx.deviceId,
        platform: ctx.platform,
        state: nobodyThere ? "away" : ctx.state,
        conversationId: nobodyThere ? null : ctx.activeConversationId,
        canNotify: ctx.canNotify,
        ...(ctx.isLocal ? { isLocal: true } : {}),
      },
      lastActiveAt,
      connectedAt,
    });
  }
  return [...byDevice.values()].map((entry) => entry.snapshot);
}

export function createPushService(home: GookoHome, store: Store, secrets: SecretVaults, getPresence: () => PushClientPresence): PushService {
  return new PushService({
    home,
    store,
    serverVault: secrets.server(),
    presence: {
      devicesForUser: (u) => getPresence().devicesForUser(u),
      notifyDesktop: (deviceId, notification) => getPresence().notifyDesktop?.(deviceId, notification),
    },
  });
}

export function notifyPushForFailureStreak(
  push: PushService,
  sources: Pick<NoticeSources, "home" | "store">,
  schedule: { readonly userId: string; readonly name: string },
  target: string,
  summary: string,
): void {
  const event = pushEvent(sources, schedule.userId, target, { title: schedule.name, body: summary.slice(0, 240), kind: "routine" });
  void push.notify(event).catch(() => undefined);
}

function cleanBody(raw: string | undefined): string {
  if (!raw) return "";
  return stripGookoComments(raw, { unclosed: true })
    .replace(/^\[主动跟进[^\]]*\][^\n]*(?:\r?\n+|$)/, "")
    .replace(/```[\s\S]*?```/g, "[code]")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Below this, a reply's first paragraph is only a lead-in ("Three things changed:") and the next one comes with it. */
const LEAD_IN_CHARS = 40;

/**
 * What a reply's notification says: its opening, not the whole reply flattened into one line. The first paragraph,
 * with the next one when the first only leads into it; the rest is one tap away.
 */
export function replyPreview(raw: string | undefined): string {
  if (!raw) return "";
  const paragraphs = stripGookoComments(raw, { unclosed: true })
    .replace(/```[\s\S]*?```/g, "[code]")
    .split(/\r?\n\s*\r?\n/)
    .map(cleanBody)
    .filter(Boolean);
  const [first = "", second] = paragraphs;
  return second && first.length < LEAD_IN_CHARS ? `${first} ${second}` : first;
}

/** Dispatches an encrypted iOS push after a conversation turn settles and its entries are in SQLite. */
export function notifyPushForSettled(options: {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "lastClient">;
  readonly push: PushService;
  readonly row: ConversationRow;
  readonly run: { readonly fromSeq: number; readonly actors: readonly { readonly kind: string }[] };
  readonly manualAbort: boolean;
  readonly continuing: boolean;
  readonly pendingSecret?: { readonly name: string; readonly label?: string };
}): void {
  const { home, store, host, push, row, run, manualAbort, continuing } = options;
  const pendingSecret = options.pendingSecret ?? store.attention.firstOpenSecret(row.id);
  const { fromSeq, actors } = run;
  // Cards pushed while this turn waited on them (`notifyPushForInTurnAsk`): taken now, whatever ends the turn.
  const pushedAsks = continuing ? undefined : pushedAsksOf(push).get(row.id);
  if (!continuing) pushedAsksOf(push).delete(row.id);
  if (continuing || row.kind === "run") return;
  // Marked with mark_time_sensitive this turn; a turn its person stopped drops the mark (they are right there).
  const marked = push.timeSensitiveReplies.take(row.id);
  if (manualAbort) return;

  // The turn ended on a card pushed while it waited (parked): its person heard of it already. One answered in the turn
  // says nothing about the reply the turn ended on, which is pushed as usual. An emergency no card of this turn carried
  // is raised all the same: the person was told of the card, not that it cannot wait.
  const open = store.attention.openItems(row.id);
  const told = (item: { readonly kind: string; readonly id: string }) => item.kind === "question" && pushedAsks?.has(item.id) === true;
  const emergencyTold = [...(pushedAsks?.values() ?? [])].some(Boolean);
  if (open.some(told) && open.every(told) && !pendingSecret && (!marked || emergencyTold)) return;

  const recent = store.entries(row.id, 30);
  const last = lastAssistantFromEntries(recent, fromSeq);
  const questions = store.attention.questionSummaries(row.id);
  const hasPendingUpdate = store.attention.openKinds(row.id).includes("update");
  const sources: NoticeSources = { home, store, host };
  const subject = `turn:${fromSeq}`;

  if (row.kind === "main" || row.kind === "assistant") {
    // Delegated specialist turns that are about to wake the owner conversation would double-notify; let the owner notify
    // (an emergency goes out now all the same).
    if (row.followUp && row.ownerConversation !== row.id && !marked) return;
    const textBody = replyPreview(last?.text);
    const hasAsk = questions.length > 0 || hasPendingUpdate || Boolean(pendingSecret);
    const lang = clientUiLanguage(store, row.userId);
    const secretLabel = pendingSecret?.label || pendingSecret?.name;
    const waitText = secretLabel
      ? say(lang, `Waiting for secret “${secretLabel}”`, `等待授权密钥「${secretLabel}」`)
      : hasPendingUpdate
        ? say(lang, "Waiting for your update confirmation", "等待你确认服务端更新")
        : say(lang, "Waiting for your decision", "等待你的确认");
    // A turn that ended in an error left no words: say so, instead of leaving the person to find it stopped.
    const failedText = last?.error ? say(lang, "The reply did not finish", "这次回复没有完成") : "";
    const body = hasAsk && !textBody ? cleanBody(questions[0]) || waitText : textBody || failedText;
    if (!body) return;
    const event = pushEvent(sources, row.userId, row.id, { body, kind: hasAsk ? "ask_user" : "reply", subject, turn: { actors, marked } });
    void push.notify(event).catch(() => undefined);
    return;
  }

  if (row.kind === "session") {
    if (questions.length === 0 && !pendingSecret) return;
    const lang = clientUiLanguage(store, row.userId);
    const secretLabel = pendingSecret?.label || pendingSecret?.name;
    const body =
      cleanBody(questions[0]) ||
      (secretLabel
        ? say(lang, `Waiting for secret “${secretLabel}”`, `等待授权密钥「${secretLabel}」`)
        : say(lang, "Waiting for your decision", "等待你的确认"));
    const event = pushEvent(sources, row.userId, row.id, { body, kind: "ask_user", subject, turn: { actors, marked } });
    void push.notify(event).catch(() => undefined);
  }
}

/**
 * `ask_user` cards pushed while their turn waited, by conversation, each with whether it went out as an emergency: the
 * turn's end does not push them again unless it has an emergency none of them carried.
 */
const pushedAsks = new WeakMap<object, Map<string, Map<string, boolean>>>();
function pushedAsksOf(push: PushService): Map<string, Map<string, boolean>> {
  const map = pushedAsks.get(push) ?? new Map<string, Map<string, boolean>>();
  pushedAsks.set(push, map);
  return map;
}

/**
 * An `ask_user` card still open a while after its running turn began to wait on it (src/conversation-asks.ts): its
 * person is told now, not when the turn ends. Once per card: the turn's end, after it is parked, does not push it again.
 * It is the running turn's: its initiating device when its person drove it, and an emergency when it is marked.
 */
export function notifyPushForInTurnAsk(options: {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host?: Pick<ConversationHost, "lastClient" | "runningActors">;
  readonly push: PushService;
  readonly row: ConversationRow;
  readonly callId: string;
}): void {
  const { home, store, host, push, row, callId } = options;
  if (row.kind === "run") return;
  const item = store.attention.openItems(row.id).find((open) => open.id === callId);
  if (item?.kind !== "question") return;
  const pushed = pushedAsksOf(push).get(row.id) ?? new Map<string, boolean>();
  if (pushed.has(callId)) return;
  const first = item.payload.questions[0];
  const body = cleanBody(first?.question) || say(clientUiLanguage(store, row.userId), "Waiting for your decision", "等待你的确认");
  const sources: NoticeSources = { home, store, ...(host ? { host } : {}), marks: push.timeSensitiveReplies };
  const event = pushEvent(sources, row.userId, row.id, { body, kind: "ask_user", subject: `ask:${callId}`, turn: "running" });
  pushedAsksOf(push).set(row.id, pushed.set(callId, event.timeSensitive !== undefined));
  void push.notify(event).catch(() => undefined);
}

/** Notifies for routine results newly stored in a conversation. */
export function notifyPushForStored(options: {
  readonly home: GookoHome;
  readonly store: Store;
  readonly push: PushService;
  readonly row: ConversationRow;
  readonly runs: readonly number[];
}): void {
  const { home, store, push, row, runs } = options;
  if (row.kind !== "main" && row.kind !== "assistant") return;
  for (const runId of runs) {
    const run = store.getScheduleRun(runId);
    const body = cleanBody(run?.summary ?? run?.result ?? undefined);
    if (!body) continue;
    // A routine its person asked to hear from at once (ScheduleInfo.timeSensitive).
    const agreed = run ? store.getSchedule(run.scheduleId)?.timeSensitive === true : false;
    const event = pushEvent({ home, store }, row.userId, row.id, {
      body,
      kind: "routine",
      subject: `run:${runId}`,
      ...(agreed ? { timeSensitive: "agreed" as const } : {}),
    });
    void push.notify(event).catch(() => undefined);
  }
}
