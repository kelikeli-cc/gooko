// What the layer above the conversation host plugs in (src/conversations.ts): its options, a child's launch, hooks.

import type { AgentSetup } from "./agent/channel.ts";
import type { AgentProcessOptions } from "./agent/process.ts";
import type { LocalText } from "./client-errors.ts";
import type { CommandActor, SettledRun } from "./conversation-fit.ts";
import type { Command, ConversationInfo, DockNotice } from "./protocol.ts";
import type { ConversationRow } from "./store.ts";

export interface HostOptions {
  readonly model: string;
  readonly env?: Record<string, string>;
  /** An idle conversation's Pi process is stopped after this long (default 30 min; main/assistant 65 min via longTermIdleMs). */
  readonly idleMs?: number;
  readonly longTermIdleMs?: number;
  /** Pi processes alive at once; the least recently used idle one is stopped to make room (default 8). */
  readonly maxProcesses?: number;
  /** Each person's sessions running at once (other conversations do not count; default 3). A message over it waits its turn. */
  readonly maxRunningSessions?: number;
  /** Wraps the child's command line (`AgentProcessOptions.prepare`); tests run a scripted child through it. */
  readonly prepare?: AgentProcessOptions["prepare"];
  /** How long Stop waits for each of Pi's answers (default: 30 s for the queue, 120 s for the abort); tests shorten it. */
  readonly stopTimeoutMs?: number;
  /** How long a message waits out one compaction before it is given up (default 15 min); tests shorten it. */
  readonly compactionWaitMs?: number;
  /** How long an `ask_user` card waits in its turn before it is parked, and before it is pushed (src/conversation-asks.ts). */
  readonly askWaitMs?: number;
  readonly askPushGraceMs?: number;
}

/** How a conversation's agent is started: what it loads, the appended system prompt, extra environment. */
export interface Launch {
  readonly agent: AgentSetup;
  readonly appendSystemPrompt: string;
  readonly env?: Record<string, string>;
}

/** What the layer above the host (Gooko: main conversation, sessions) plugs in. */
export interface HostHooks {
  launch?(row: ConversationRow): Promise<Launch>;
  /** Optional guard invoked before admitting a command; return an error string to reject it. */
  beforeCommand?(id: string, command: Command, actor: CommandActor): LocalText | undefined;
  /** A finished session whose folder was put away is written in: it is set up again in the background, or why it cannot be. */
  revive?(id: string): LocalText | undefined;
  /** A session being put away: ends once it is marked archived, or is not going to be (what is sent meanwhile keeps its order). */
  closing?(id: string): Promise<unknown> | undefined;
  /** A message the conversation's person typed themselves on one of their devices was admitted. */
  ownMessage?(row: ConversationRow, message: string): void;
  /** What one of Gooko's extensions asks the server (`host`, extensions/host.ts). */
  dialog?(row: ConversationRow, method: string, payload: unknown, signal: AbortSignal): Promise<unknown>;
  /**
   * A run of the conversation settled and everything it stored was projected. `fromSeq`: the projection's last seq when
   * the run started; `aborted` from Pi; `actors` / `abortedBy` identify who drove or stopped this run.
   */
  settled?(row: ConversationRow, run: SettledRun): void;
  /** Entries newly copied into the projection. */
  stored?(row: ConversationRow, entries: readonly unknown[]): void;
  /** Optional in-memory status overlay (cached PR badge, active setup stage, running jobs) attached to ConversationInfo. */
  enrich?(row: ConversationRow): Partial<Pick<ConversationInfo, "pr" | "setupStage" | "avatar" | "runningJobs" | "pendingJobs">> | undefined;
  /** Persistent non-blocking notices (routine secrets, MCP sign-ins) docked above the composer. */
  dockNotices?(id: string): readonly DockNotice[];
  /** Called when a conversation's running state transitions (for status tracking). */
  runningChanged?(id: string): void;
  /** Called on background delivery release events (`send_message_error`, `settled`, `exit`). */
  backgroundRelease?(id: string, reason: "send_message_error" | "settled" | "exit"): void;
  /** Called whenever a session of `userId` gives up a concurrency slot so `BackgroundPump` can scan waiting sessions. */
  slotFreed?(userId: string, excludeConversationId?: string): void;
  /** An `ask_user` card waiting in its turn is still open after a grace: its person is told now, not at the turn's end. */
  askPushDue?(id: string, callId: string): void;
}
