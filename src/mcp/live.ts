// MCP changes reaching the conversations that use them, without opening a new conversation.
//
// - A change to a person's servers (an assistant's `save_mcp_server`, Settings) renews the Pi child of each of their
//   conversations: now when idle, after the turn when running (ConversationHost.recycle). Pi reads `mcp.json` and the
//   per-role `--exclude-tools` only at launch, and `/reload` would refresh the first but not the second.
// - The conversation that made the change and still needs the server is woken once its new child is up, to go on.
// - A sign-in Pi asks for (a refused call, or a server just set up with its own OAuth client) shows as a card above
//   the composer; once the person signs in, the card goes and the conversation that wanted the server is woken. A
//   sign-in needs no restart: a running child uses new credentials on its next turn.
import type { ConversationHost } from "../conversations.ts";
import type { GookoHome } from "../home.ts";
import { McpLoginManager } from "../mcp.ts";
import { personPiDir } from "../people.ts";
import type { McpServerConfig, McpSignInNotice } from "../protocol.ts";
import { loadPersonSettings } from "../settings.ts";
import type { ConversationRow, Store } from "../store.ts";
import { signInRequestsOf } from "./agent.ts";
import { listLayeredMcp } from "./layers.ts";

export interface McpLiveHooks {
  /** The person's conversations whose Pi child loads their MCP servers (routine runs excepted: they end on their own). */
  readonly conversationsOf: (userIds: readonly string[]) => readonly string[];
  /** Relaunches it now when idle, after the turn when running; a message queued meanwhile reaches the new child. */
  readonly recycle: (id: string) => Promise<unknown>;
  /** Whether the conversation has this server (its person's, on, and in its role): a card and a wake only for that. */
  readonly knows: (id: string, server: string) => boolean;
  /** It will not go on after all (the card was closed, the server removed): a delegated assistant reports that. */
  readonly gaveUp: (id: string, server: string) => void;
  readonly broadcast: (id: string, notices: readonly McpSignInNotice[]) => void;
  /** A note that starts a turn, in a conversation that reads notes (a person's Gooko or assistant); others are left. */
  readonly wake: (id: string, subject: string, text: string) => void;
  readonly userOf: (id: string) => string | undefined;
  readonly now?: () => number;
}

const resumeNote = (server: string) =>
  `The MCP connection "${server}" is live: this conversation has a new process and its tools work now. Go on with what needed it; if nothing does, tell your person in one sentence that it is ready.`;
const signedInNote = (server: string) =>
  `The MCP connection "${server}" is signed in and ready. Go on with what was left undone without it; if nothing was, tell your person in one sentence.`;

export class McpLive {
  /** The person's OAuth sign-ins to their servers (`pi mcp login`), started from Settings or a card. */
  readonly login = new McpLoginManager();
  readonly #hooks: McpLiveHooks;
  readonly #notices = new Map<string, Map<string, McpSignInNotice>>();
  /** Conversations to wake once their new child is up (after the turn that changed a server). */
  readonly #resume = new Map<string, string>();
  /** Conversations to wake once the person signs in to a server (they were using it, or set it up to use it). */
  readonly #afterSignIn = new Map<string, Set<string>>();
  /** Conversations whose turn that asked for a server has not settled yet: a sign-in meanwhile wakes them after it. */
  readonly #open = new Set<string>();
  /** Of those, the ones signed in meanwhile: their wake says so. */
  readonly #signedIn = new Map<string, string>();

  constructor(hooks: McpLiveHooks) {
    this.#hooks = hooks;
  }

  notices(id: string): McpSignInNotice[] {
    const waiting = this.#afterSignIn.get(id);
    return [...(this.#notices.get(id)?.values() ?? [])].map((notice) => (waiting?.has(notice.server) ? { ...notice, resumes: true } : notice));
  }

  /** The servers of these people changed: each of their conversations relaunches with them. */
  renew(userIds: readonly string[]): void {
    for (const id of this.#hooks.conversationsOf(userIds)) void this.#hooks.recycle(id).catch(() => undefined);
  }

  /**
   * A conversation saved one of its person's servers. `resume`: it wants the server for the task at hand, so it is woken
   * when it can use it (after this turn, or after the sign-in the server still needs).
   */
  saved(id: string, server: string, options: { readonly resume: boolean; readonly needsSignIn: boolean }): void {
    this.#open.add(id);
    if (options.resume && options.needsSignIn) this.#want(id, server);
    else if (options.resume) this.#resume.set(id, server);
    if (options.needsSignIn) this.#addNotice(id, server);
  }

  /** A probe found these servers asking for a sign-in: a card, nothing woken (the conversation was only looking). */
  signInAsked(id: string, servers: readonly string[]): void {
    for (const server of servers) this.#addNotice(id, server);
  }

  /** Pi refused calls to these servers until the person signs in (seen in a stored tool result). */
  signInRefused(id: string, servers: readonly string[]): void {
    this.#open.add(id);
    for (const server of servers) {
      this.#want(id, server);
      this.#addNotice(id, server);
    }
  }

  /** Entries a conversation just stored: a tool result where Pi refused a server for want of a sign-in shows a card. */
  stored(row: Pick<ConversationRow, "id" | "kind">, entries: readonly unknown[]): void {
    if (row.kind === "run") return;
    for (const entry of entries) {
      const servers = signInRequestsOf(entry).filter((server) => this.#hooks.knows(row.id, server));
      // A coding session reads no notes: a card for it, without the promise to go on.
      if (servers.length > 0 && row.kind === "session") this.signInAsked(row.id, servers);
      else if (servers.length > 0) this.signInRefused(row.id, servers);
    }
  }

  /**
   * The conversation's turn settled: it is woken in its new child (the recycle it was marked for comes right after
   * this). True while it is to go on (now, or after a sign-in), so a delegated assistant does not report done yet; a
   * stopped turn is not taken further.
   */
  settled(id: string, aborted = false): boolean {
    this.#open.delete(id);
    const server = this.#resume.get(id);
    const signedIn = server !== undefined && server === this.#signedIn.get(id);
    this.#resume.delete(id);
    this.#signedIn.delete(id);
    if (aborted) {
      this.#afterSignIn.delete(id);
      return false;
    }
    if (server === undefined) return this.#afterSignIn.has(id);
    const text = signedIn ? signedInNote(server) : resumeNote(server);
    setTimeout(() => this.#wake(id, server, text), 0).unref?.();
    return true;
  }

  /** A server of these people was removed or turned off: its cards, and what waited for it, go. */
  forget(userIds: readonly string[], server: string): void {
    for (const id of new Set([...this.#notices.keys(), ...this.#afterSignIn.keys(), ...this.#resume.keys()])) {
      const user = this.#hooks.userOf(id);
      if (!user || !userIds.includes(user)) continue;
      if (this.#resume.get(id) === server && !this.#open.has(id)) this.#resume.delete(id);
      this.dismiss(id, server);
    }
  }

  /** The person signed in to a server: its cards go, and the conversations waiting for it go on. */
  signedIn(userId: string, server: string): void {
    for (const [id, notices] of this.#notices) {
      if (!notices.has(server) || this.#hooks.userOf(id) !== userId) continue;
      notices.delete(server);
      if (notices.size === 0) this.#notices.delete(id);
      this.#hooks.broadcast(id, this.notices(id));
    }
    for (const [id, servers] of this.#afterSignIn) {
      if (!servers.has(server) || this.#hooks.userOf(id) !== userId) continue;
      servers.delete(server);
      if (servers.size === 0) this.#afterSignIn.delete(id);
      // Still in the turn that asked for it: woken when that settles, in the child it relaunches.
      if (this.#open.has(id)) {
        this.#resume.set(id, server);
        this.#signedIn.set(id, server);
      } else this.#wake(id, server, signedInNote(server));
    }
  }

  /** The person closed the card: no sign-in now, and nothing waits for one. */
  dismiss(id: string, server: string): void {
    const notices = this.#notices.get(id);
    const had = notices?.delete(server) ?? false;
    if (notices?.size === 0) this.#notices.delete(id);
    const wanted = this.#afterSignIn.get(id);
    const waited = wanted?.delete(server) ?? false;
    if (wanted?.size === 0) this.#afterSignIn.delete(id);
    if (had) this.#hooks.broadcast(id, this.notices(id));
    // Its turn is over and nothing else of it is pending: it stops here.
    if (waited && !this.#open.has(id) && !this.#afterSignIn.has(id) && !this.#resume.has(id)) this.#hooks.gaveUp(id, server);
  }

  /** Woken only while the server is still the person's (it may have gone since). */
  #wake(id: string, server: string, text: string): void {
    if (this.#hooks.knows(id, server)) this.#hooks.wake(id, `mcp:${server}`, text);
    else this.#hooks.gaveUp(id, server);
  }

  #addNotice(id: string, server: string): void {
    let notices = this.#notices.get(id);
    if (notices?.has(server)) return;
    if (!notices) {
      notices = new Map();
      this.#notices.set(id, notices);
    }
    notices.set(server, { server, at: (this.#hooks.now ?? Date.now)() });
    this.#hooks.broadcast(id, this.notices(id));
  }

  #want(id: string, server: string): void {
    let servers = this.#afterSignIn.get(id);
    if (!servers) {
      servers = new Set();
      this.#afterSignIn.set(id, servers);
    }
    servers.add(server);
  }
}

/**
 * Gooko's MCP live state on its store and conversations: notes wake a person's Gooko or assistants (`noteTo`, and
 * one that delegated to an assistant hears when it stops), and a finished sign-in (by its Pi directory) is the person's.
 */
export function createMcpLive(
  home: Pick<GookoHome, "root">,
  store: Store,
  host: ConversationHost,
  noteTo: (id: string, subject: string, text: string) => void,
): McpLive {
  const servers = (userId: string) => listLayeredMcp(home, userId, loadPersonSettings(home, userId).mcpScopes);
  const live = new McpLive({
    conversationsOf: (userIds) =>
      store
        .listActiveConversations()
        .filter((row) => row.kind !== "run" && userIds.includes(row.userId))
        .map((row) => row.id),
    recycle: (id) => host.recycle(id),
    knows: (id, server) => {
      const row = store.conversation(id);
      const role = (s: McpServerConfig) => (row?.kind === "session" ? s.scopes.session : row?.kind === "run" ? s.scopes.run : s.scopes.main);
      return row !== undefined && servers(row.userId).some((s) => s.name === server && s.enabled && role(s));
    },
    gaveUp: (id, server) => {
      const row = store.conversation(id);
      if (!row?.followUp || row.ownerConversation === id) return;
      store.setFollowUp(id, false);
      noteTo(
        row.ownerConversation,
        id,
        `Assistant "${row.title}" (${id}) did not go on with the delegated task: the MCP connection "${server}" it needs is not signed in, or was deleted`,
      );
    },
    broadcast: (id) => host.broadcastDock(id),
    wake: (id, subject, text) => {
      const kind = store.conversation(id)?.kind;
      if (kind === "main" || kind === "assistant") noteTo(id, subject, text);
    },
    userOf: (id) => store.conversation(id)?.userId,
  });
  // Pi's login exits 0 without signing in when the server lets it connect anyway: only a stored sign-in counts.
  live.login.onSignedIn = (piDir, server) => {
    const person = store.accounts.listUsers().find((u) => personPiDir(home, u.id) === piDir);
    if (person && servers(person.id).some((s) => s.name === server && s.hasOAuthToken)) live.signedIn(person.id, server);
  };
  return live;
}
