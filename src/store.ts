// Gooko's application database (SQLite, node:sqlite). The projection of each conversation is Pi's own session entries,
// keyed by their stable ids, so it can always be reconciled with the session file (`get_entries since <id>`).
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { Accounts, type DeviceRow, initAccounts, type PairingResult } from "./accounts.ts";
import { initAttentionTable, SqliteAttentionBackend } from "./attention/sqlite-backend.ts";
import { AttentionStore } from "./attention/store.ts";
import { deleteDraftRecord, initDraftsTable, listDraftRecords, type SavedDraft, setDraftRecord } from "./drafts.ts";
import {
  bindCommandFileRefsToEntry,
  FilesStore,
  initFilesTables,
  insertFileRef,
  querySessionWorktreeOwners,
  setFirstAttachmentFileRefs,
  upsertFile,
} from "./files/store.ts";
import { extractCommandUserPayload } from "./files/user-entry.ts";
import { extractEntryCommandKey } from "./gooko/input-format.ts";
import { MemoryIndex } from "./memory/search-index.ts";
import { MethodUse } from "./method-use.ts";
import type {
  ConversationPrSummary,
  DraftRecord,
  FileObject,
  InputDetails,
  InputIntent,
  InputOrigin,
  PrInfo,
  ScheduleInfo,
  ScheduleRunInfo,
  ScheduleRunStatus,
  SearchResponse,
  SessionWorkspace,
} from "./protocol.ts";
import { PushStore } from "./push/store.ts";
import { finishScheduleRunRow, type ScheduleRow, takeScheduleRunDeliveryRows, writeSchedule } from "./routines/store.ts";
import { SearchIndex, type SearchQueryInput } from "./search.ts";
import { isConversationId } from "./shared/conversation-ids.ts";
import {
  cancelQueuedCommandRows,
  insertCommandRow,
  type QueuedCommandRow,
  queryCommandMetaBatch,
  queryCommandsForRun,
  queryConversationCommandMessage,
  queryInterruptedMessages,
  queryOwnerWrote,
  queryPersistedBackgroundIds,
  queryQueuedCommands,
  queryToolResultRead,
  queryUndeliveredCommands,
  setCommandRunIdRow,
  updateQueuedCommandRow,
} from "./store-commands.ts";
import {
  asRow,
  asRows,
  CONVERSATION_SELECT,
  type CommandMetaRow,
  type ConversationSql,
  DAY_FMT,
  dayOf,
  decodeFirstFiles,
  ENTRY_SELECT,
  type EntrySql,
  extractEntryUsage,
  extractPreview,
  normalizeToolDurationMs,
  resolveEntryOriginIntent,
  type ScheduleRunSql,
  type ScheduleSql,
  textOf,
  toConversation,
  today,
  toEntryRow,
  toSchedule,
  toScheduleRun,
} from "./store-format.ts";
import { applyMigrations, openableVersion } from "./store-migrations.ts";
import * as noteStore from "./store-notes.ts";
import * as windows from "./store-windows.ts";
import { TASK_COLUMNS, TaskStore } from "./tasks/store.ts";
import { Suggestions } from "./tasks/suggestions.ts";

export type Kind = "main" | "assistant" | "session" | "run";

export type Origin = "owner" | "gooko";
/** A session's setup: its worktree and dependencies are being prepared, ready, or setup failed. Archived: closed. */
export type SetupStatus = "preparing" | "ready" | "failed" | "archived";

export interface ConversationRow {
  readonly id: string;
  readonly kind: Kind;
  readonly cwd: string;
  readonly title: string;
  readonly sessionFile: string | null;
  /** The person it belongs to (src/accounts.ts); only they see it (docs/multi-user.md §4.2). */
  readonly userId: string;
  /** Who opened it: the owner, or Gooko with create_session. */
  readonly origin: Origin;
  /** Conversation that owns completion notes and follow-up wake-ups (`main_<user>` or `assistant_<user>_<slug>`). */
  readonly ownerConversation: string;
  /** Owner asked to hear back when it finishes (wakes `ownerConversation`). */
  readonly followUp: boolean;
  readonly createdAt: number;
  /** The project a session belongs to (sessions only). */
  readonly project: string | null;
  readonly branch: string | null;
  readonly base: string | null;
  readonly status: SetupStatus;
  /** Why setup failed. */
  readonly error: string | null;
  /** Other folders the session may work in (told to the agent). */
  readonly extraDirs: readonly string[];
  /** Tracked git/folder workspaces belonging to this session (multi-repo worktrees + local folders). */
  readonly workspaces: readonly SessionWorkspace[];
  /** The session's own folder holding its worktrees side by side (sessions made before that layout have none). */
  readonly sessionDir: string | null;
  /** First of the session's ports (`GOOKO_PORT`), given out the first time something needs it. */
  readonly port: number | null;
  /** provider/model and thinking level chosen for it (applied when its Pi starts). */
  readonly model: string | null;
  readonly thinking: string | null;
  /** A run finished that the owner has not looked at yet. */
  readonly unread: boolean;
  /** The first prompt when nobody is sending it any more (to resend); null while it is on its way or once sent. */
  readonly firstMessage: string | null;
  readonly firstFiles?: readonly FileObject[];
  /** Cached latest entry timestamp (ms) maintained by appendEntries, or null before any entry. */
  readonly lastActivityAt: number | null;
  /** Cached one-line preview of the newest user/assistant message maintained by appendEntries. */
  readonly lastPreview: string | null;
  readonly doneAt: number | null; // a session is a task (src/tasks/store.ts): when it was finished
}

export type { NoteDetails, NotePriority, NoteRow, RunNoteDetails } from "./store-notes.ts";

export interface EntryRow {
  readonly seq: number;
  readonly entryId: string;
  readonly entry: unknown;
  /** Originating command key when stored from a tagged command or custom message. */
  readonly commandKey?: string | null;
  /** Server-recorded origin (`owner`, `system`, `assistant:<convId>`). */
  readonly origin?: InputOrigin | null;
  /** Server-recorded intent (`chat`, `answer`, `handover`, `secret_resume`, `peer`, `job`, `pr_follow`, `notes_wake`, `greet`). */
  readonly intent?: InputIntent | null;
  /** Server-measured tool execution duration in milliseconds (persisted on `toolResult` entries). */
  readonly toolDurationMs?: number;
  /** UTF-8 byte length of the serialized entry JSON in SQLite. */
  readonly rawBytes?: number;
}

export interface CommandRecordMeta {
  readonly origin?: InputOrigin;
  readonly intent?: InputIntent;
  readonly details?: InputDetails;
  readonly runId?: string;
  readonly files?: readonly FileObject[];
}

export type { CommandMetaRow };

/**
 * pending: recorded, not yet handed to Pi. sent: Pi accepted it. delivered: its message is in Pi's session.
 * failed: Pi refused it. unknown: the child died while handing it over. interrupted: accepted but never stored by Pi
 * (shown to the owner, not replayed).
 */
export type CommandState = "pending" | "sent" | "delivered" | "failed" | "unknown" | "unconfirmed" | "interrupted" | "dismissed" | "cancelled";

export type { DeviceRow, PairingResult } from "./accounts.ts";

/** Usage rows of one person: by their conversations. */
const OF_PERSON = "conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)";

export class Store {
  readonly #db: DatabaseSync;
  readonly #accounts: Accounts;
  readonly #stmts = new Map<string, StatementSync>();
  readonly searchIndex: SearchIndex;
  #worktreesVersion = 0;
  #worktreesCache?: readonly { readonly userId: string; readonly path: string }[];
  /** Each person's memory/ files in the search index (src/memory/search-index.ts). */
  readonly memory: MemoryIndex;
  /** Registered iOS push devices (metadata only; keys/tokens are sealed in server/secrets.vault.json). */
  readonly push: PushStore;
  readonly methodUse: MethodUse;
  readonly tasks: TaskStore; // the sessions as tasks (src/tasks/tasks.ts works on it)
  readonly suggestions: Suggestions;
  readonly attention: AttentionStore;
  /** Unified content-addressed files, file_refs, and file_scans store (src/files/store.ts). */
  readonly files: FilesStore;

  #stmt(sql: string): StatementSync {
    let stmt = this.#stmts.get(sql);
    if (!stmt) {
      stmt = this.#db.prepare(sql);
      this.#stmts.set(sql, stmt);
    }
    return stmt;
  }

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    const fresh = !this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'conversations'").get();
    if (!fresh) {
      try {
        openableVersion(this.#db);
      } catch (error) {
        this.#db.close();
        throw error;
      }
    }
    // The schema as it is today. A table that already exists is changed only by an entry in src/store-migrations.ts.
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -64000;
      PRAGMA temp_store = MEMORY;
      PRAGMA mmap_size = 268435456;
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        user_id TEXT NOT NULL,
        cwd TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        session_file TEXT,
        origin TEXT NOT NULL,
        owner_conversation TEXT NOT NULL,
        follow_up INTEGER NOT NULL DEFAULT 0,
        project TEXT,
        branch TEXT,
        base TEXT,
        status TEXT NOT NULL DEFAULT 'ready',
        error TEXT,
        extra_dirs TEXT,
        workspaces TEXT,
        session_dir TEXT,
        port INTEGER,
        model TEXT,
        thinking TEXT,
        unread INTEGER NOT NULL DEFAULT 0,
        create_key TEXT,
        first_message TEXT,
        first_attachments TEXT,
        first_unsent INTEGER NOT NULL DEFAULT 0,
        last_activity_at INTEGER,
        last_preview TEXT,
        media_rev INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, ${TASK_COLUMNS}
      );
      CREATE TABLE IF NOT EXISTS entries (
        conversation_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        entry_id TEXT NOT NULL,
        entry TEXT NOT NULL,
        entry_type TEXT,
        role TEXT,
        custom_type TEXT,
        timestamp_ms INTEGER,
        command_key TEXT,
        origin TEXT,
        intent TEXT,
        tool_duration_ms INTEGER,
        PRIMARY KEY (conversation_id, seq),
        UNIQUE (conversation_id, entry_id)
      );
      CREATE TABLE IF NOT EXISTS commands (
        key TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        command TEXT NOT NULL,
        state TEXT NOT NULL,
        error TEXT,
        disposition TEXT,
        origin TEXT,
        intent TEXT,
        details TEXT,
        run_id TEXT,
        file_ids TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage (
        day TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        tokens INTEGER NOT NULL,
        cost REAL NOT NULL,
        PRIMARY KEY (day, conversation_id)
      );
      CREATE TABLE IF NOT EXISTS notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        text TEXT NOT NULL,
        subject TEXT,
        priority TEXT NOT NULL DEFAULT 'info',
        created_at INTEGER NOT NULL,
        claimed_at INTEGER,
        delivered_at INTEGER,
        details TEXT
      );
      CREATE TABLE IF NOT EXISTS kv (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL,
        cron_expr TEXT,
        run_at INTEGER,
        until_at INTEGER,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        project TEXT,
        assistant TEXT,
        prompt TEXT NOT NULL,
        precheck_script TEXT,
        model TEXT,
        thinking TEXT,
        delivery TEXT,
        notify_limit INTEGER,
        time_sensitive INTEGER,
        secrets TEXT,
        timeout_minutes INTEGER,
        edited_in TEXT,
        builtin TEXT,
        task_id TEXT,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_status TEXT,
        last_summary TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS schedule_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        schedule_id TEXT NOT NULL,
        conversation_id TEXT,
        scheduled_at INTEGER,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        manual INTEGER,
        status TEXT NOT NULL,
        summary TEXT,
        result TEXT,
        notified INTEGER NOT NULL DEFAULT 0,
        target_conversation TEXT,
        delivery_state TEXT,
        delivery_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_entries_conv_role_seq ON entries (conversation_id, entry_type, role, seq DESC);
      CREATE INDEX IF NOT EXISTS idx_entries_conv_custom_seq ON entries (conversation_id, custom_type, seq DESC) WHERE custom_type IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_schedule_runs_schedule ON schedule_runs (schedule_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_commands_conv_state ON commands (conversation_id, state, created_at);
      CREATE INDEX IF NOT EXISTS idx_notes_conv_delivered ON notes (conversation_id, delivered_at);
      CREATE INDEX IF NOT EXISTS idx_conversations_create_key ON conversations (create_key);
      CREATE INDEX IF NOT EXISTS idx_conversations_active ON conversations (status, kind, created_at);
      CREATE INDEX IF NOT EXISTS idx_conversations_active_list ON conversations (created_at) WHERE status != 'archived' AND kind != 'run';
      CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules (enabled, next_run_at);
      CREATE INDEX IF NOT EXISTS idx_schedule_runs_delivery ON schedule_runs (target_conversation, id) WHERE delivery_state IN ('pending', 'sending');
    `);
    initFilesTables(this.#db);
    initDraftsTable(this.#db);
    initAccounts(this.#db);
    initAttentionTable(this.#db);
    applyMigrations(this.#db, { fresh });
    this.#db.exec("CREATE INDEX IF NOT EXISTS idx_commands_run_id ON commands (run_id) WHERE run_id IS NOT NULL;");
    this.files = new FilesStore(this.#db);
    this.#accounts = new Accounts(this.#db);
    this.searchIndex = new SearchIndex(this.#db);
    this.memory = new MemoryIndex(this.#db);
    this.push = new PushStore(this.#db);
    this.methodUse = new MethodUse(this.#db);
    this.tasks = new TaskStore(this.#db);
    this.suggestions = new Suggestions({ db: this.#db, taskOfSource: (userId, key, since) => this.tasks.ofSource(userId, key, since) });
    this.attention = new AttentionStore(new SqliteAttentionBackend(this.#db));
  }

  /** People and devices (src/accounts.ts); the device methods below keep their old names for callers. */
  get accounts(): Accounts {
    return this.#accounts;
  }

  createPairingCode(userId: string, ttlMs?: number): string {
    return this.#accounts.createPairingCode(userId, ttlMs);
  }

  redeemPairingCode(attempted: string, deviceName: string): PairingResult {
    return this.#accounts.redeemPairingCode(attempted, deviceName);
  }

  registerDevice(deviceName: string): { device: DeviceRow; token: string } {
    return this.#accounts.registerDevice(deviceName);
  }

  deviceByToken(token: string): DeviceRow | undefined {
    return this.#accounts.deviceByToken(token);
  }

  listDevices(userId?: string): DeviceRow[] {
    return this.#accounts.listDevices(userId);
  }

  renameDevice(id: string, name: string): DeviceRow | undefined {
    return this.#accounts.renameDevice(id, name);
  }

  revokeDevice(id: string): boolean {
    return this.#accounts.revokeDevice(id);
  }

  isDeviceActive(id: string): boolean {
    return this.#accounts.isDeviceActive(id);
  }

  revokedAmong(ids: readonly string[]): string[] {
    return this.#accounts.revokedAmong(ids);
  }

  upsertConversation(row: {
    id: string;
    kind: Kind;
    cwd: string;
    title: string;
    /** Whose it is. */
    userId: string;
    origin?: Origin;
    /** Who hears when it finishes: the person's own Gooko or the assistant that opened it. */
    ownerConversation: string;
    followUp?: boolean;
    project?: string;
    branch?: string;
    base?: string;
    status?: SetupStatus;
    extraDirs?: readonly string[];
    workspaces?: readonly SessionWorkspace[];
    model?: string;
    thinking?: string;
    /** The idempotency key it was created with (a retry finds it, also after a restart). */
    createKey?: string;
    /** The first prompt, kept until it is handed to Pi (shown for resending if that never happened). */
    firstMessage?: string;
    firstFiles?: readonly FileObject[];
  }): void {
    // It names folders and goes into a PATH-like TMPDIR (src/shared/conversation-ids.ts): a bad one is a bug, said now.
    if (!isConversationId(row.id)) throw new Error(`Not a conversation id: ${JSON.stringify(row.id)}`);
    this.#db
      .prepare(
        "INSERT INTO conversations (id, kind, cwd, title, user_id, origin, owner_conversation, follow_up, project, branch, base, status, extra_dirs, workspaces, model, thinking, create_key, first_message, first_attachments, list, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET cwd = excluded.cwd, title = excluded.title",
      )
      .run(
        row.id,
        row.kind,
        row.cwd,
        row.title,
        row.userId,
        row.origin ?? "owner",
        row.ownerConversation,
        row.followUp ? 1 : 0,
        row.project ?? null,
        row.branch ?? null,
        row.base ?? null,
        row.status ?? "ready",
        row.extraDirs?.length ? JSON.stringify(row.extraDirs) : null,
        row.workspaces?.length ? JSON.stringify(row.workspaces) : null,
        row.model ?? null,
        row.thinking ?? null,
        row.createKey ?? null,
        row.firstMessage ?? (row.firstFiles?.length ? "" : null),
        row.firstFiles?.length ? JSON.stringify(row.firstFiles) : null,
        row.kind === "session" ? row.ownerConversation : null,
        Date.now(),
      );
    if (row.firstFiles?.length) setFirstAttachmentFileRefs(this.#db, row.id, row.firstFiles);
    this.#worktreesVersion += 1;
    this.#worktreesCache = undefined;
  }

  /** The conversation `userId` made with this key (a client's retry of the same create). */
  conversationByCreateKey(key: string, userId: string): ConversationRow | undefined {
    const row = asRow<ConversationSql>(this.#db.prepare(`${CONVERSATION_SELECT} WHERE create_key = ? AND user_id = ?`).get(key, userId));
    return row && toConversation(row);
  }

  /** Subjects (session ids) of notes not delivered yet (optionally restricted to actionable notes). */
  pendingNoteSubjects(conversationId: string, options: { readonly actionOnly?: boolean } = {}): string[] {
    const sql = options.actionOnly
      ? "SELECT DISTINCT subject FROM notes WHERE conversation_id = ? AND delivered_at IS NULL AND subject IS NOT NULL AND priority = 'action'"
      : "SELECT DISTINCT subject FROM notes WHERE conversation_id = ? AND delivered_at IS NULL AND subject IS NOT NULL";
    return (this.#db.prepare(sql).all(conversationId) as { subject: string }[]).map((r) => r.subject);
  }

  rawFirstPrompt(id: string): { message: string; files?: readonly FileObject[] } | undefined {
    const row = asRow<Pick<ConversationSql, "first_message" | "first_attachments">>(
      this.#stmt("SELECT first_message, first_attachments FROM conversations WHERE id = ?").get(id),
    );
    if (row?.first_message == null) return undefined;
    return { message: row.first_message, files: decodeFirstFiles(row.first_attachments) };
  }

  /** Whether a stored user message contains `text` (among the newest 500 user messages). */
  hasUserMessage(conversationId: string, text: string): boolean {
    const wanted = text.trim();
    const rows = this.#stmt("SELECT entry FROM entries WHERE conversation_id = ? AND entry_type = 'message' AND role = 'user' ORDER BY seq DESC LIMIT 500").all(
      conversationId,
    ) as { entry: string }[];
    return rows.some((row) => {
      const entry = JSON.parse(row.entry) as { message?: { content?: unknown } };
      return textOf(entry.message?.content).includes(wanted);
    });
  }

  /** Conversations that still hold an unsent/pending first prompt (avoids scanning every historical row on restart). */
  listConversationsWithFirstMessage(): { readonly id: string; readonly message: string; readonly files?: readonly FileObject[] }[] {
    const rows = this.#stmt("SELECT id, first_message, first_attachments FROM conversations WHERE first_message IS NOT NULL").all() as {
      id: string;
      first_message: string;
      first_attachments: string | null;
    }[];
    return rows.map((row) => ({
      id: row.id,
      message: row.first_message,
      files: decodeFirstFiles(row.first_attachments),
    }));
  }

  hasFirstMessage(id: string): boolean {
    return Boolean(this.#stmt("SELECT 1 FROM conversations WHERE id = ? AND first_message IS NOT NULL").get(id));
  }

  /** Whether any other active follow-up session owned by `ownerConversation` (of `among`, when given) is still preparing or awaiting its first prompt. */
  hasPendingFollowUpSession(ownerConversation: string, excludeId?: string, among?: readonly string[]): boolean {
    if (among?.length === 0) return false;
    const sql = `SELECT 1 FROM conversations WHERE kind = 'session' AND status != 'archived' AND follow_up = 1 AND owner_conversation = ? AND id != ? AND (status = 'preparing' OR (status = 'ready' AND first_message IS NOT NULL AND first_unsent = 0))${among ? ` AND id IN (${among.map(() => "?").join(",")})` : ""} LIMIT 1`;
    return Boolean(this.#db.prepare(sql).get(ownerConversation, excludeId ?? "", ...(among ?? [])));
  }

  /** Active follow-up sessions owned by `ownerConversation` (excluding archived/runs). */
  activeFollowUpSessions(ownerConversation: string, excludeId?: string): ConversationRow[] {
    return asRows<ConversationSql>(
      this.#stmt(
        `${CONVERSATION_SELECT} WHERE kind = 'session' AND status != 'archived' AND follow_up = 1 AND owner_conversation = ? AND id != ? ORDER BY created_at`,
      ).all(ownerConversation, excludeId ?? ""),
    ).map(toConversation);
  }

  /** The first prompt was handed to Pi (or replaced by something the owner sent). */
  clearFirstMessage(id: string): boolean {
    const cleared =
      this.#stmt("UPDATE conversations SET first_message = NULL, first_attachments = NULL, first_unsent = 0 WHERE id = ? AND first_message IS NOT NULL").run(id)
        .changes > 0;
    if (cleared) setFirstAttachmentFileRefs(this.#db, id, []);
    return cleared;
  }

  /** Nobody is sending the first prompt any more (given up, or the server restarted): show it for resending. */
  markFirstUnsent(id?: string): void {
    if (id) this.#stmt("UPDATE conversations SET first_unsent = 1 WHERE id = ? AND first_message IS NOT NULL").run(id);
    else this.#db.exec("UPDATE conversations SET first_unsent = 1 WHERE first_message IS NOT NULL");
  }

  /** Resumes sending the stored first prompt (clears the unsent banner so Composer does not duplicate it). */
  clearFirstUnsent(id: string): void {
    this.#stmt("UPDATE conversations SET first_unsent = 0 WHERE id = ?").run(id);
  }

  /** Notes whose carrying message is already projected (a crash between projection and delivery). */
  reconcileNotes(conversationId: string): void {
    noteStore.reconcileNoteRows(this.#db, conversationId);
  }

  setModel(id: string, model: string | null, thinking: string | null): void {
    this.#db.prepare("UPDATE conversations SET model = ?, thinking = ? WHERE id = ?").run(model, thinking, id);
  }

  setTitle(id: string, title: string): void {
    this.#db.prepare("UPDATE conversations SET title = ? WHERE id = ?").run(title, id);
  }

  setUnread(id: string, unread: boolean): boolean {
    return this.#db.prepare("UPDATE conversations SET unread = ? WHERE id = ? AND unread != ?").run(unread ? 1 : 0, id, unread ? 1 : 0).changes > 0;
  }

  setFollowUp(id: string, followUp: boolean): void {
    this.#db.prepare("UPDATE conversations SET follow_up = ? WHERE id = ?").run(followUp ? 1 : 0, id);
  }

  setOwnerConversation(id: string, ownerConversation: string): void {
    this.#db.prepare("UPDATE conversations SET owner_conversation = ? WHERE id = ?").run(ownerConversation, id);
  }

  setWorkspaces(id: string, workspaces: readonly SessionWorkspace[]): void {
    this.#db.prepare("UPDATE conversations SET workspaces = ? WHERE id = ?").run(workspaces.length ? JSON.stringify(workspaces) : null, id);
    this.#worktreesVersion += 1;
    this.#worktreesCache = undefined;
  }

  setSessionDir(id: string, dir: string | null): void {
    this.#db.prepare("UPDATE conversations SET session_dir = ? WHERE id = ?").run(dir, id);
  }

  /**
   * The first port (`GOOKO_PORT`, `span` in a row) of a session, a person's Gooko or an assistant: given out on first
   * use, the lowest block no other unarchived conversation holds, and kept until it is archived.
   */
  sessionPort(id: string, span: number, first = 42_000, blocks = 500): number | undefined {
    const row = this.#db.prepare("SELECT port, status FROM conversations WHERE id = ?").get(id) as { port: number | null; status: string } | undefined;
    if (!row) return undefined;
    const used = new Set(
      (this.#db.prepare("SELECT port FROM conversations WHERE port IS NOT NULL AND status != 'archived' AND id != ?").all(id) as { port: number }[]).map(
        (r) => r.port,
      ),
    );
    if (row.port && !used.has(row.port)) return row.port; // else it was archived and taken up again, and another holds it now
    for (let i = 0; i < blocks; i += 1) {
      const port = first + i * span;
      if (used.has(port)) continue;
      this.#db.prepare("UPDATE conversations SET port = ? WHERE id = ?").run(port, id);
      return port;
    }
    return undefined;
  }

  setExtraDirs(id: string, extraDirs: readonly string[]): void {
    this.#db.prepare("UPDATE conversations SET extra_dirs = ? WHERE id = ?").run(extraDirs.length ? JSON.stringify(extraDirs) : null, id);
  }

  /** The text of the newest user or assistant message among the last few entries (for a one-line preview). */
  lastMessageText(conversationId: string): { role: string; text: string } | undefined {
    const rows = this.#db
      .prepare(
        `SELECT e.entry, cmd.command AS cmd_json
         FROM entries e
         LEFT JOIN commands cmd ON cmd.key = e.command_key
         WHERE e.conversation_id = ?
         ORDER BY e.seq DESC
         LIMIT 12`,
      )
      .all(conversationId) as { entry: string; cmd_json: string | null }[];
    for (const row of rows) {
      const cmdMessage = row.cmd_json ? extractCommandUserPayload(row.cmd_json).message : undefined;
      const parsed = extractPreview(JSON.parse(row.entry), cmdMessage);
      if (parsed) return parsed;
    }
    return undefined;
  }

  /** Re-indexes `file_refs` entities in SearchIndex for an entry after async/sync file scanning finishes. */
  indexEntryFiles(conversationId: string, entryId: string): void {
    this.searchIndex.indexEntryFiles(conversationId, entryId);
  }

  /** Scoped clean user message for a command-keyed prompt belonging to `conversationId`. */
  commandMessageForConversation(conversationId: string, key: string): string | undefined {
    return queryConversationCommandMessage(this.#db, conversationId, key);
  }

  /** Tokens and cost recorded today (local day): everyone's, or one person's. */
  usageToday(userId?: string): { tokens: number; cost: number } {
    const sql = "SELECT COALESCE(SUM(tokens), 0) AS tokens, COALESCE(SUM(cost), 0) AS cost FROM usage WHERE day = ?";
    const row = userId ? this.#stmt(`${sql} AND ${OF_PERSON}`).get(today(), userId) : this.#stmt(sql).get(today());
    return row as { tokens: number; cost: number };
  }

  /** Daily tokens and cost for the last `days` local calendar days (oldest first): everyone's, or one person's. */
  usageRecent(days = 7, userId?: string): { day: string; tokens: number; cost: number }[] {
    const count = Math.max(1, Math.min(90, Math.floor(days)));
    const list: string[] = [];
    const now = new Date();
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      list.push(DAY_FMT.format(d));
    }
    const sql = `SELECT day, COALESCE(SUM(tokens), 0) AS tokens, COALESCE(SUM(cost), 0) AS cost FROM usage WHERE day >= ?${userId ? ` AND ${OF_PERSON}` : ""} GROUP BY day`;
    const rows = (userId ? this.#stmt(sql).all(list[0]!, userId) : this.#stmt(sql).all(list[0]!)) as { day: string; tokens: number; cost: number }[];
    const byDay = new Map(rows.map((r) => [r.day, r]));
    return list.map((day) => byDay.get(day) ?? { day, tokens: 0, cost: 0 });
  }

  setWorktree(id: string, cwd: string, branch: string): void {
    this.#stmt("UPDATE conversations SET cwd = ?, branch = ? WHERE id = ?").run(cwd, branch || null, id);
  }

  setStatus(id: string, status: SetupStatus, error: string | null = null): void {
    if (status === "archived") {
      this.#stmt("UPDATE conversations SET status = ?, error = ?, unread = 0 WHERE id = ?").run(status, error, id);
      return;
    }
    this.#stmt("UPDATE conversations SET status = ?, error = ? WHERE id = ?").run(status, error, id);
  }

  /** Atomically transitions a non-archived conversation to archived; returns false if already archived. */
  archiveConversation(id: string): boolean {
    const changed = this.#stmt("UPDATE conversations SET status = 'archived', error = NULL WHERE id = ? AND status != 'archived'").run(id).changes > 0;
    if (changed) {
      this.deleteDraft(id);
      this.files.deleteTemporaryConversationRefs(id);
    }
    return changed;
  }

  conversation(id: string): ConversationRow | undefined {
    const row = asRow<ConversationSql>(this.#stmt(`${CONVERSATION_SELECT} WHERE id = ?`).get(id));
    return row && toConversation(row);
  }

  listConversations(): ConversationRow[] {
    return asRows<ConversationSql>(this.#stmt(`${CONVERSATION_SELECT} ORDER BY created_at`).all()).map(toConversation);
  }

  /** Cached `(userId, worktreePath)` list for session access checks (avoids scanning every conversation row). */
  sessionWorktreeOwners(): { readonly version: number; readonly entries: readonly { readonly userId: string; readonly path: string }[] } {
    this.#worktreesCache ??= querySessionWorktreeOwners(this.#db);
    return { version: this.#worktreesVersion, entries: this.#worktreesCache };
  }

  /** Active UI conversations only (excludes archived sessions and ephemeral background runs). */
  listActiveConversations(): ConversationRow[] {
    return asRows<ConversationSql>(this.#stmt(`${CONVERSATION_SELECT} WHERE status != 'archived' AND kind != 'run' ORDER BY created_at`).all()).map(
      toConversation,
    );
  }

  /** A note for a conversation's next run (Gooko's main conversation hears about sessions this way). */
  addNote(conversationId: string, text: string, subject?: string, priority: noteStore.NotePriority = "info", details?: noteStore.NoteDetails): void {
    noteStore.insertNote(this.#db, conversationId, text, subject, priority, details);
  }

  /**
   * Claims the undelivered notes of a conversation, oldest first, for one hand-over. They count as delivered once the
   * message carrying them is stored (`markNotesDelivered`); a claim that was never stored (aborted, cleared, crashed)
   * expires after `expireMs` and the notes are handed over again.
   */
  claimNotes(conversationId: string, expireMs = 10 * 60_000, claim = true): noteStore.NoteRow[] {
    return noteStore.claimNoteRows(this.#db, conversationId, expireMs, claim);
  }

  setSessionFile(id: string, sessionFile: string): void {
    this.#db.prepare("UPDATE conversations SET session_file = ? WHERE id = ?").run(sessionFile, id);
  }

  markNotesDelivered(ids: readonly number[]): void {
    if (ids.length) this.#db.prepare(`UPDATE notes SET delivered_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`).run(Date.now(), ...ids);
  }
  hasUnclaimedActionNotes(conversationId: string, expireMs = 10 * 60_000): boolean {
    return noteStore.hasUnclaimedActionNoteRows(this.#db, conversationId, expireMs);
  }
  demoteNotesToInfo(ids: readonly number[]): void {
    noteStore.demoteNotesToInfoRows(this.#db, ids);
  }

  /** Undelivered notes waiting to be handed to this conversation (read-only view for client queue dock). */
  pendingNotes(conversationId: string, limit = 20) {
    return noteStore.pendingNoteRows(this.#db, conversationId, limit);
  }

  lastSeq(conversationId: string): number {
    const row = this.#stmt("SELECT seq FROM entries WHERE conversation_id = ? ORDER BY seq DESC LIMIT 1").get(conversationId) as { seq: number } | undefined;
    return row?.seq ?? 0;
  }

  lastPiEntryId(conversationId: string): string | undefined {
    const row = this.#stmt(
      "SELECT entry_id FROM entries WHERE conversation_id = ? AND entry_id NOT GLOB 'gooko:extension-error:*' ORDER BY seq DESC LIMIT 1",
    ).get(conversationId) as { entry_id: string } | undefined;
    return row?.entry_id;
  }

  /** Returns the subset of `entryIds` already persisted for `conversationId`. */
  knownEntryIds(conversationId: string, entryIds: readonly string[]): Set<string> {
    const known = new Set<string>();
    if (entryIds.length === 0) return known;
    for (let i = 0; i < entryIds.length; i += 400) {
      const slice = entryIds.slice(i, i + 400);
      const rows = this.#db
        .prepare(`SELECT entry_id FROM entries WHERE conversation_id = ? AND entry_id IN (${slice.map(() => "?").join(",")})`)
        .all(conversationId, ...slice) as { entry_id: string }[];
      for (const row of rows) known.add(row.entry_id);
    }
    return known;
  }

  /** Appends entries not seen yet (idempotent by entry id) and atomically records any externalized inline image files & command file bindings. */
  appendEntries(
    conversationId: string,
    entries: readonly { id: string }[],
    inlineFiles?: ReadonlyMap<string, readonly { readonly index: number; readonly file: FileObject }[]>,
    toolDurations?: ReadonlyMap<string, number>,
  ): EntryRow[] {
    if (entries.length === 0) return [];
    const added: EntryRow[] = [];
    const last = this.#stmt("SELECT COALESCE(MAX(seq), 0) AS seq FROM entries WHERE conversation_id = ?").get(conversationId) as { seq: number };
    let seq = last.seq;
    const insert = this.#stmt(
      "INSERT OR IGNORE INTO entries (conversation_id, seq, entry_id, entry, entry_type, role, custom_type, timestamp_ms, command_key, origin, intent, tool_duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const findCmd = this.#stmt(
      "SELECT origin, intent, command, file_ids FROM commands WHERE key = ? AND conversation_id = ? AND ((intent IS NOT NULL AND intent != 'chat') OR file_ids IS NOT NULL) AND state NOT IN ('failed', 'cancelled', 'dismissed') AND NOT EXISTS (SELECT 1 FROM entries WHERE conversation_id = ? AND command_key = ?)",
    );
    const claimedKeys = new Set<string>();
    const upsertUsage = this.#stmt(
      "INSERT INTO usage (day, conversation_id, tokens, cost) VALUES (?, ?, ?, ?) ON CONFLICT(day, conversation_id) DO UPDATE SET tokens = tokens + excluded.tokens, cost = cost + excluded.cost",
    );
    let latestAt: number | undefined;
    let latestPreview: string | undefined;
    const convKindRow = this.#stmt("SELECT kind FROM conversations WHERE id = ?").get(conversationId) as { kind: Kind } | undefined;
    const shouldIndex = convKindRow?.kind !== "run";
    this.#db.exec("BEGIN");
    try {
      for (const entry of entries) {
        const meta = entry as { type?: unknown; customType?: unknown; timestamp?: unknown; message?: { role?: unknown; toolCallId?: unknown } };
        const entryType = typeof meta.type === "string" ? meta.type : null;
        const role = typeof meta.message?.role === "string" ? meta.message.role : null;
        const callId = role === "toolResult" && typeof meta.message?.toolCallId === "string" ? meta.message.toolCallId : undefined;
        const toolDurationMs = callId ? normalizeToolDurationMs(toolDurations?.get(callId)) : undefined;
        const customType = typeof meta.customType === "string" ? meta.customType : null;
        const parsedTs = typeof meta.timestamp === "string" ? Date.parse(meta.timestamp) : Number.NaN;
        const tsMs = Number.isFinite(parsedTs) ? parsedTs : null;
        const cmdKey = extractEntryCommandKey(entry) ?? null;
        const cmdRow =
          cmdKey && !claimedKeys.has(cmdKey)
            ? (findCmd.get(cmdKey, conversationId, conversationId, cmdKey) as
                | { origin: string | null; intent: string | null; command: string; file_ids: string | null }
                | undefined)
            : undefined;
        const { origin: entryOrigin, intent: entryIntent } = resolveEntryOriginIntent(
          role,
          entryType,
          customType,
          (cmdRow?.origin as InputOrigin | null) ?? null,
          (cmdRow?.intent as InputIntent | null) ?? null,
        );
        const storedKey = cmdRow ? cmdKey : null;
        if (storedKey) claimedKeys.add(storedKey);
        const result = insert.run(
          conversationId,
          seq + 1,
          entry.id,
          JSON.stringify(entry),
          entryType,
          role,
          customType,
          tsMs,
          storedKey,
          entryOrigin,
          entryIntent,
          toolDurationMs ?? null,
        );
        if (result.changes > 0) {
          seq += 1;
          added.push({
            seq,
            entryId: entry.id,
            entry,
            ...(storedKey ? { commandKey: storedKey } : {}),
            ...(entryOrigin ? { origin: entryOrigin } : {}),
            ...(entryIntent ? { intent: entryIntent } : {}),
            ...(toolDurationMs !== undefined ? { toolDurationMs } : {}),
          });
          if (storedKey && cmdRow?.file_ids) {
            bindCommandFileRefsToEntry(this.#db, conversationId, storedKey, entry.id);
          }
          const inlineList = inlineFiles?.get(entry.id);
          if (inlineList) {
            // Skip duplicate inline frames on user messages that already bound uploaded files (e.g. video keyframes / uploaded images).
            const hasBoundUploads = Boolean(storedKey && cmdRow?.file_ids && role === "user");
            if (!hasBoundUploads) {
              const inlineRole = role === "toolResult" ? "tool_inline" : "upload";
              for (const { index, file } of inlineList) {
                upsertFile(this.#db, {
                  id: file.id,
                  sniffedType: file.mediaType,
                  size: file.size,
                  width: file.width ?? null,
                  height: file.height ?? null,
                });
                insertFileRef(this.#db, {
                  fileId: file.id,
                  conversationId,
                  entryId: entry.id,
                  role: inlineRole,
                  name: file.name,
                  mediaType: file.mediaType,
                  target: `inline:${index}`,
                });
              }
            }
          }
          const cmdMessage = cmdRow ? extractCommandUserPayload(cmdRow.command).message : undefined;
          if (shouldIndex) this.searchIndex.indexEntry(conversationId, seq, entry.id, entry, cmdMessage, { commandKey: storedKey });
          // Background usage entries (e.g. prompt cache warming) are cost bookkeeping, not conversation activity:
          // advancing last_activity_at for them reorders idle sessions and delays quiet-time hooks (pr-follow, tidy, capture).
          const ts = Date.parse((entry as { timestamp?: string }).timestamp ?? "");
          if (!Number.isNaN(ts) && entryType !== "usage") latestAt = ts;
          const preview = extractPreview(entry, cmdMessage);
          if (preview) latestPreview = preview.text;
          const usage = extractEntryUsage(entry, entryType, role);
          if (usage) upsertUsage.run(dayOf((entry as { timestamp?: string }).timestamp), conversationId, usage.tokens, usage.cost);
        }
      }
      if (latestAt !== undefined || latestPreview !== undefined) {
        this.#stmt("UPDATE conversations SET last_activity_at = COALESCE(?, last_activity_at), last_preview = COALESCE(?, last_preview) WHERE id = ?").run(
          latestAt ?? null,
          latestPreview ?? null,
          conversationId,
        );
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
    return added;
  }

  /** Persists a server-measured tool duration when `tool_execution_end` arrives after the `toolResult` row was inserted. */
  setToolDuration(conversationId: string, entryId: string, durationMs: number): boolean {
    const valid = normalizeToolDurationMs(durationMs);
    if (valid === undefined) return false;
    const res = this.#stmt("UPDATE entries SET tool_duration_ms = ? WHERE conversation_id = ? AND entry_id = ? AND tool_duration_ms IS NULL").run(
      valid,
      conversationId,
      entryId,
    );
    return Number(res.changes) > 0;
  }

  /** Looks up one stored entry by its stable Pi entry id (used by `entry_updated` broadcasts). */
  entryById(conversationId: string, entryId: string): EntryRow | undefined {
    const row = asRow<EntrySql>(this.#stmt(`${ENTRY_SELECT} WHERE conversation_id = ? AND entry_id = ?`).get(conversationId, entryId));
    return row && toEntryRow(row);
  }

  /** When the newest entry before `seq` that has a time was stored: what a message's thinking time is counted from. */
  entryTimeBefore(conversationId: string, seq: number): number | undefined {
    const row = this.#stmt("SELECT timestamp_ms FROM entries WHERE conversation_id = ? AND seq < ? AND timestamp_ms IS NOT NULL ORDER BY seq DESC LIMIT 1").get(
      conversationId,
      seq,
    ) as { timestamp_ms: number } | undefined;
    return row?.timestamp_ms;
  }

  /** The newest `limit` assistant messages before `seq`, newest first: where a tool result's call is found. */
  assistantEntriesBefore(conversationId: string, seq: number, limit: number): EntryRow[] {
    return asRows<EntrySql>(
      this.#stmt(`${ENTRY_SELECT} WHERE conversation_id = ? AND entry_type = 'message' AND role = 'assistant' AND seq < ? ORDER BY seq DESC LIMIT ?`).all(
        conversationId,
        seq,
        limit,
      ),
    ).map(toEntryRow);
  }

  /** Stable Pi entry id at a given sequence number (used to validate incremental `subscribe` `since` cursors). */
  entryIdAt(conversationId: string, seq: number): string | undefined {
    const row = this.#stmt("SELECT entry_id FROM entries WHERE conversation_id = ? AND seq = ?").get(conversationId, seq) as { entry_id: string } | undefined;
    return row?.entry_id;
  }

  /** Entries strictly after `afterSeq`, oldest first, up to `limit` rows. */
  entriesAfter(conversationId: string, afterSeq: number, limit = 50): EntryRow[] {
    return asRows<EntrySql>(
      this.#stmt(`${ENTRY_SELECT} WHERE conversation_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`).all(conversationId, afterSeq, limit),
    ).map(toEntryRow);
  }

  /** The newest seq from `fromSeq` to `toSeq` (both included) whose message begins a turn (src/shared/turn-start.ts). */
  turnStartBetween(conversationId: string, fromSeq: number, toSeq: number): number | undefined {
    return windows.turnStartBetween((sql) => this.#stmt(sql), conversationId, fromSeq, toSeq);
  }

  /** The newest `limit` entries before `beforeSeq` (all when omitted), oldest first. */
  entries(conversationId: string, limit = 50, beforeSeq = Number.MAX_SAFE_INTEGER): EntryRow[] {
    return asRows<EntrySql>(this.#stmt(`${ENTRY_SELECT} WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`).all(conversationId, beforeSeq, limit))
      .reverse()
      .map(toEntryRow);
  }

  /**
   * The newest `limit` user messages of a conversation (however many tool calls lie between them), oldest first; only
   * those after `afterSeq`, and stored after `afterMs` when given (then entries without a time do not count).
   */
  latestUserMessages(conversationId: string, limit: number, afterSeq = 0, afterMs = 0): EntryRow[] {
    return asRows<EntrySql>(
      this.#stmt(
        `${ENTRY_SELECT} WHERE conversation_id = ? AND entry_type = 'message' AND role = 'user' AND seq > ? AND (? = 0 OR timestamp_ms > ?) ORDER BY seq DESC LIMIT ?`,
      ).all(conversationId, afterSeq, afterMs, afterMs, limit),
    )
      .reverse()
      .map(toEntryRow);
  }

  /** Context window centered around `anchorSeq` (`0` = latest tail), oldest first, with flags for whether older/newer entries exist. */
  entriesAround(conversationId: string, anchorSeq: number, before = 25, after = 25): ReturnType<typeof windows.entriesAround> {
    return windows.entriesAround((sql) => this.#stmt(sql), conversationId, anchorSeq, before, after);
  }

  /** Full-text and structured entity search across conversations, messages, links, PRs, tickets, and files. */
  search(input: SearchQueryInput, prLookup?: (conversationId: string) => ConversationPrSummary | undefined): SearchResponse {
    return this.searchIndex.search(input, prLookup);
  }

  upsertConversationPrEntity(conversationId: string, pr: PrInfo): void {
    this.searchIndex.upsertConversationPr(conversationId, pr);
  }

  startSearchBackfill(signal?: AbortSignal): void {
    this.searchIndex.startBackfill(signal);
  }

  backfillSearchSync(): number {
    return this.searchIndex.backfillAllSync();
  }

  entryCount(conversationId: string): number {
    return (this.#stmt("SELECT COUNT(*) AS n FROM entries WHERE conversation_id = ?").get(conversationId) as { n: number }).n;
  }

  /** Whether a conversation has messages: one that only started (its model and thinking level) has none. */
  hasMessages(conversationId: string): boolean {
    const messages = this.#stmt("SELECT 1 FROM entries WHERE conversation_id = ? AND entry_type IN ('message', 'custom_message') LIMIT 1");
    return messages.get(conversationId) !== undefined;
  }

  /** Records a command by its idempotency key. False when the key was already recorded (a retry). */
  recordCommand(key: string, conversationId: string, command: unknown, meta?: CommandRecordMeta): boolean {
    return insertCommandRow(this.#db, key, conversationId, command, meta);
  }

  /** Batch lookup of stored command metadata (origin/intent/details) by command keys for projection. */
  commandMetaBatch(keys: readonly string[]): Map<string, CommandMetaRow> {
    return queryCommandMetaBatch(this.#db, keys);
  }

  ownerWrote(conversationId: string): boolean {
    return queryOwnerWrote(this.#db, conversationId);
  }
  /** Queued commands recorded for `conversationId`, used to recover origin/intent/details when reconciling Pi's string queue. */
  queuedCommands(conversationId: string): QueuedCommandRow[] {
    return queryQueuedCommands(this.#db, conversationId);
  }

  commandState(key: string): { state: CommandState; error: string | null } | undefined {
    return this.#stmt("SELECT state, error FROM commands WHERE key = ?").get(key) as { state: CommandState; error: string | null } | undefined;
  }

  setCommandState(key: string, state: CommandState, error?: string, disposition?: string): void {
    this.#stmt("UPDATE commands SET state = ?, error = ?, disposition = COALESCE(?, disposition) WHERE key = ?").run(
      state,
      error ?? null,
      disposition ?? null,
      key,
    );
    if (state === "failed" || state === "cancelled" || state === "dismissed" || state === "unconfirmed") {
      this.#stmt("DELETE FROM file_refs WHERE entry_id = ?").run(`__cmd:${key}`);
    }
  }
  setCommandRunId(key: string, runId: string | null): void {
    setCommandRunIdRow(this.#db, key, runId);
  }
  commandsForRun(runId: string) {
    return queryCommandsForRun(this.#db, runId);
  }

  /** Keeps a queued command's stored payload aligned with in-place edits or steer promotion so restarts and cancels match it. */
  updateQueuedCommand(key: string, next: { readonly type: "steer" | "follow_up"; readonly message: string; readonly files?: readonly FileObject[] }): void {
    updateQueuedCommandRow(this.#db, key, next);
  }

  /**
   * Messages accepted but not found in Pi's session: `sent` / `unknown` ones, and `pending` ones whose key is not in
   * `inFlight` (left from an earlier server run). The ones found are marked delivered on the way.
   */
  undeliveredCommands(conversationId: string, inFlight: ReadonlySet<string>): { key: string; message: string }[] {
    return queryUndeliveredCommands(this.#db, conversationId, inFlight);
  }

  /** Messages reported as interrupted and not dismissed yet (they stay in the conversation's snapshot). */
  interruptedMessages(conversationId: string): string[] {
    return queryInterruptedMessages(this.#db, conversationId);
  }

  /** Stop dropped these queued messages (the texts Pi's clear_queue returned): the matching queued commands, once each. */
  cancelQueued(conversationId: string, texts: readonly string[], keys: readonly string[]): void {
    cancelQueuedCommandRows(this.#db, conversationId, texts, keys, (key, state) => this.setCommandState(key, state));
  }

  releaseClaims(conversationId: string): void {
    this.#db.prepare("UPDATE notes SET claimed_at = NULL WHERE conversation_id = ? AND delivered_at IS NULL").run(conversationId);
  }
  releaseNoteIds(ids: readonly number[]): void {
    const stmt = this.#db.prepare("UPDATE notes SET claimed_at = NULL WHERE id = ? AND delivered_at IS NULL");
    for (const id of ids) stmt.run(id);
  }
  persistedBackgroundIds(conversationId: string, customType: "gooko-job" | "gooko-pr-follow"): Set<string> {
    return queryPersistedBackgroundIds(this.#db, conversationId, customType);
  }

  toolResultRead(conversationId: string, callId: string): boolean {
    return queryToolResultRead(this.#db, conversationId, callId);
  }
  dismissInterrupted(conversationId: string): void {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const keys = this.#db.prepare("SELECT key FROM commands WHERE conversation_id = ? AND state = 'interrupted'").all(conversationId) as { key: string }[];
      this.#db.prepare("UPDATE commands SET state = 'dismissed' WHERE conversation_id = ? AND state = 'interrupted'").run(conversationId);
      for (const row of keys) {
        this.#stmt("DELETE FROM file_refs WHERE conversation_id = ? AND entry_id = ?").run(conversationId, `__cmd:${row.key}`);
      }
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  kvGet(key: string): string | undefined {
    return (this.#db.prepare("SELECT v FROM kv WHERE k = ?").get(key) as { v: string } | undefined)?.v;
  }

  kvSet(key: string, value: string): void {
    this.#db.prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(key, value);
  }

  /** A model has answered on this install before: some conversation used tokens. */
  answeredBefore(): boolean {
    return this.#db.prepare("SELECT 1 FROM usage WHERE tokens > 0 LIMIT 1").get() !== undefined;
  }

  listSchedules(): ScheduleInfo[] {
    return asRows<ScheduleSql>(this.#db.prepare("SELECT * FROM schedules ORDER BY created_at, id").all()).map(toSchedule);
  }

  /** Records the conversation whose assistant created or last edited a routine. */
  setScheduleEditedIn(id: string, conversation: string): void {
    this.#db.prepare("UPDATE schedules SET edited_in = ? WHERE id = ?").run(conversation, id);
  }

  /** The task a follow-up is about: what it finds is written on it. */
  scheduleTask(id: string): string | undefined {
    return (this.#stmt("SELECT task_id FROM schedules WHERE id = ?").get(id) as { task_id: string | null } | undefined)?.task_id ?? undefined;
  }

  /** Ties a follow-up to a task of its person's, or (`null`) to none. */
  setScheduleTask(id: string, taskId: string | null): void {
    this.#db.prepare("UPDATE schedules SET task_id = ? WHERE id = ?").run(taskId, id);
  }

  /** A task was finished or removed: the follow-ups about it stop looking (their record stays). Returns how many. */
  disableTaskSchedules(taskId: string, now = Date.now()): number {
    const sql = "UPDATE schedules SET enabled = 0, next_run_at = NULL, updated_at = ? WHERE task_id = ? AND enabled = 1";
    return Number(this.#db.prepare(sql).run(now, taskId).changes);
  }

  setScheduleOwner(id: string, userId: string): void {
    this.#db.prepare("UPDATE schedules SET user_id = ? WHERE id = ?").run(userId, id);
  }

  /** The person a routine belongs to; undefined when there is no such routine. */
  scheduleOwner(id: string): string | undefined {
    return (this.#stmt("SELECT user_id FROM schedules WHERE id = ?").get(id) as { user_id: string } | undefined)?.user_id;
  }

  getSchedule(id: string): ScheduleInfo | undefined {
    const row = asRow<ScheduleSql>(this.#db.prepare("SELECT * FROM schedules WHERE id = ?").get(id));
    return row && toSchedule(row);
  }

  upsertSchedule(row: ScheduleRow): ScheduleInfo {
    writeSchedule(this.#db, row);
    return this.getSchedule(row.id)!;
  }

  clearScheduleAssistant(userId: string, assistantId: string): void {
    this.#db.prepare("UPDATE schedules SET assistant = NULL, updated_at = ? WHERE user_id = ? AND assistant = ?").run(Date.now(), userId, assistantId);
  }

  deleteSchedule(id: string): boolean {
    const changes = this.#db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes;
    if (changes > 0) this.#db.prepare("DELETE FROM schedule_runs WHERE schedule_id = ?").run(id);
    return changes > 0;
  }

  dueSchedules(now: number): ScheduleInfo[] {
    return asRows<ScheduleSql>(
      this.#db
        .prepare(
          "SELECT * FROM schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? AND user_id IN (SELECT id FROM users WHERE status = 'active') ORDER BY next_run_at",
        )
        .all(now),
    ).map(toSchedule);
  }

  updateScheduleAfterRun(
    id: string,
    patch: { enabled?: boolean; nextRunAt?: number | null; lastRunAt: number; lastStatus: ScheduleRunStatus; lastSummary?: string },
  ): void {
    const enabledVal = patch.enabled === undefined ? null : patch.enabled ? 1 : 0;
    if (patch.nextRunAt !== undefined) {
      this.#db
        .prepare(
          "UPDATE schedules SET enabled = COALESCE(?, enabled), next_run_at = ?, last_run_at = ?, last_status = ?, last_summary = ?, updated_at = ? WHERE id = ?",
        )
        .run(enabledVal, patch.nextRunAt, patch.lastRunAt, patch.lastStatus, patch.lastSummary ?? null, Date.now(), id);
    } else {
      this.#db
        .prepare("UPDATE schedules SET enabled = COALESCE(?, enabled), last_run_at = ?, last_status = ?, last_summary = ?, updated_at = ? WHERE id = ?")
        .run(enabledVal, patch.lastRunAt, patch.lastStatus, patch.lastSummary ?? null, Date.now(), id);
    }
  }

  insertScheduleRun(scheduleId: string, startedAt: number, slot: { scheduledAt?: number; manual?: boolean } = {}): number {
    const res = this.#db
      .prepare("INSERT INTO schedule_runs (schedule_id, started_at, status, scheduled_at, manual) VALUES (?, ?, 'running', ?, ?)")
      .run(scheduleId, startedAt, slot.scheduledAt ?? null, slot.manual ? 1 : 0);
    return Number(res.lastInsertRowid);
  }

  /** How many of a routine's runs since `sinceMs` sent their person a note. */
  countScheduleNotified(scheduleId: string, sinceMs: number): number {
    const sql = "SELECT COUNT(*) AS n FROM schedule_runs WHERE schedule_id = ? AND notified = 1 AND started_at >= ?";
    return Number((this.#db.prepare(sql).get(scheduleId, sinceMs) as { n?: number } | undefined)?.n ?? 0);
  }

  setScheduleRunConversation(runId: number, conversationId: string): void {
    this.#db.prepare("UPDATE schedule_runs SET conversation_id = ? WHERE id = ?").run(conversationId, runId);
  }

  finishScheduleRun(runId: number, patch: Parameters<typeof finishScheduleRunRow>[2]): void {
    finishScheduleRunRow(this.#db, runId, patch);
  }

  listScheduleRuns(scheduleId: string, limit = 30): ScheduleRunInfo[] {
    return asRows<ScheduleRunSql>(
      this.#db
        .prepare(
          "SELECT id, schedule_id, conversation_id, started_at, finished_at, status, summary, notified, scheduled_at, manual, target_conversation FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT ?",
        )
        .all(scheduleId, Math.max(1, Math.min(100, limit))),
    ).map(toScheduleRun);
  }

  getScheduleRun(runId: number): ScheduleRunInfo | undefined {
    const row = asRow<ScheduleRunSql>(this.#db.prepare("SELECT * FROM schedule_runs WHERE id = ?").get(runId));
    return row && toScheduleRun(row);
  }

  /**
   * Hands out the results waiting for a conversation, oldest first, and marks them as being sent. One handed out but
   * not stored after a while (the child died in between) is handed out again; storing it marks it delivered.
   */
  takeScheduleRunDeliveries(target: string, now = Date.now(), retryAfterMs = 120_000): ScheduleRunInfo[] {
    return takeScheduleRunDeliveryRows(this.#db, target, now, retryAfterMs);
  }

  markScheduleRunDelivered(runId: number): void {
    this.#db.prepare("UPDATE schedule_runs SET delivery_state = 'delivered' WHERE id = ?").run(runId);
  }

  /** At startup no sender is still active. Retry its claim unless the result is already projected. */
  recoverScheduleRunDeliveries(): void {
    this.#db.exec(`
      UPDATE schedule_runs AS run
      SET delivery_state = CASE WHEN EXISTS (
        SELECT 1 FROM entries
        WHERE conversation_id = run.target_conversation
          AND custom_type = 'gooko-routine-result'
          AND json_extract(entry, '$.details.runId') = run.id
      ) THEN 'delivered' ELSE 'pending' END,
      delivery_at = NULL
      WHERE delivery_state = 'sending'
    `);
  }

  /** Conversations with results still to post (on start: also those handed out before a restart). */
  pendingScheduleRunTargets(): string[] {
    return asRows<{ target_conversation: string }>(
      this.#db
        .prepare("SELECT DISTINCT target_conversation FROM schedule_runs WHERE delivery_state IN ('pending', 'sending') AND target_conversation IS NOT NULL")
        .all(),
    ).map((row) => row.target_conversation);
  }

  markStaleRunsInterrupted(): void {
    const now = Date.now();
    this.#db
      .prepare("UPDATE schedule_runs SET finished_at = ?, status = 'error', summary = 'Interrupted by a server restart' WHERE status = 'running'")
      .run(now);
    this.#db.prepare("UPDATE schedules SET last_status = 'error', last_summary = 'Interrupted by a server restart' WHERE last_status = 'running'").run();
  }

  listDrafts(now = Date.now(), keep?: (conversationId: string) => boolean): Record<string, DraftRecord> {
    return listDraftRecords(this.#db, now, keep);
  }

  setDraft(conversationId: string, text: string, updatedAt = Date.now(), files?: readonly FileObject[] | (() => readonly FileObject[])): SavedDraft {
    return setDraftRecord(this.#db, conversationId, text, updatedAt, files);
  }

  #draftClearedListeners = new Set<(conversationId: string, updatedAt: number) => void>();

  onDraftCleared(listener: (conversationId: string, updatedAt: number) => void): () => void {
    this.#draftClearedListeners.add(listener);
    return () => this.#draftClearedListeners.delete(listener);
  }

  deleteDraft(conversationId: string, updatedAt = Date.now()): number {
    const effectiveTs = deleteDraftRecord(this.#db, conversationId, updatedAt);
    for (const listener of [...this.#draftClearedListeners]) listener(conversationId, effectiveTs);
    return effectiveTs;
  }

  close(): void {
    this.attention.dispose();
    this.#db.close();
  }
}
