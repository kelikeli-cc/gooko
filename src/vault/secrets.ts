// Owner-controlled secret vault, per-conversation temporary/authorized secret store,
// controlled single-command env injection, and best-effort stdout/stderr redaction.
//
// Security invariants:
// - Secret plaintext NEVER enters chat messages, SQLite, Pi session JSONL, or metadata files.
// - Permanent secrets live only in the person's sealed vault (users/<id>/secrets.vault.json, AES-256-GCM under the
//   install's master key: src/vault); secrets.json beside it holds names, labels and dates.
// - Temporary secrets ("session" | "hour") live exclusively in server RAM, scoped to one conversationId,
//   and vanish on expiry, revoke, archive, or server restart.
// - A saved secret can be granted to a project by its person (in the app, never by an agent): every coding session of
//   that project may then use it. Project grants, like per-conversation ones, are kept in the server's sealed vault
//   (src/vault/vaults.ts), never in secrets.json or project.json: a session's shell can edit both files, and a grant
//   it forged there would take effect at the next restart.
// - Commands run via `runWithSecrets` receive ONLY the explicitly requested & authorized secrets in child env,
//   and both stdout & stderr are scrubbed against raw + encoded variants before returning to Pi.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "../atomic-write.ts";
import { MemoryAttentionBackend } from "../attention/backend.ts";
import { AttentionStore } from "../attention/store.ts";
import { clientError } from "../client-errors.ts";
import { VALID_PROJECT_ID } from "../projects/common.ts";
import type { AttentionResolution, PendingSecretRequest, PermanentSecretInfo, SecretOutcomeDetail, SecretScope, TemporarySecretInfo } from "../protocol.ts";
import { executeCommandWithSecrets, type RunWithSecretsResult, redactSecrets } from "./exec.ts";
import { ProjectGrants, type SealedGrantStore } from "./project-grants.ts";
import { normalizeSecretScope, VALID_SECRET_NAME, validateSecretName, validateSecretValue } from "./secret-validation.ts";

export type { SealedGrantStore };
export { normalizeSecretScope, type RunWithSecretsResult, redactSecrets, VALID_SECRET_NAME, validateSecretName, validateSecretValue };

const ONE_HOUR_MS = 60 * 60 * 1000;
const PENDING_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;

/** Where a person's permanent secrets are kept: their sealed vault (src/vault/envelope.ts), a map in tests. */
export interface SecretBackend {
  has(name: string): boolean;
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  delete(name: string): boolean;
}

export interface SecretMetaRecord {
  readonly name: string;
  readonly label?: string;
  readonly note?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastUsedAt?: number;
}

interface SecretMetaFile {
  readonly version: 1;
  readonly secrets: Record<string, SecretMetaRecord>;
}

interface TempSecretEntry {
  readonly name: string;
  readonly value: string;
  readonly scope: "session" | "hour";
  readonly conversationId: string;
  readonly label?: string;
  readonly createdAt: number;
  readonly expiresAt?: number;
}

/** A secret an agent may use now; `via: "project"`: granted to its session's whole project. */
export interface AgentSecretInfo {
  readonly name: string;
  readonly scope: SecretScope;
  readonly label?: string;
  readonly expiresAt?: number;
  readonly via?: "project";
}

export interface SecretVaultOptions {
  readonly metaPath: string;
  readonly backend: SecretBackend;
  readonly now?: () => number;
  /** Unified SQLite-backed attention store for pending `request_secret` cards. */
  readonly attention?: AttentionStore;
  /** Sealed store for per-conversation permanent-secret grants (survives restarts without trusting unauthenticated JSON). */
  readonly conversationGrants?: SealedGrantStore;
  /** Sealed store for project grants, the same way; without one they last as long as this vault. */
  readonly projectGrants?: SealedGrantStore;
  /** A command used secrets through a project grant (names only): the server logs it. */
  readonly onProjectUse?: (use: { readonly conversationId: string; readonly project: string; readonly names: readonly string[] }) => void;
}

export class SecretVault {
  readonly #metaPath: string;
  readonly #backend: SecretBackend;
  readonly #now: () => number;
  readonly #attention: AttentionStore;
  readonly #grantStore: SealedGrantStore | undefined;
  readonly #onProjectUse: SecretVaultOptions["onProjectUse"];
  #meta: Record<string, SecretMetaRecord> = {};
  readonly #projectGrants: ProjectGrants;
  /** Temporary secrets keyed by `${conversationId}\0${name}`. */
  readonly #temp = new Map<string, TempSecretEntry>();
  /** Permanent secret names explicitly authorized for each conversationId (RAM + optional sealed persistence). */
  readonly #authorizedPermanent = new Map<string, Set<string>>();
  /** Ephemeral in-RAM-only grants (e.g. background routine runs) that must never be persisted to disk. */
  readonly #ephemeralPermanent = new Set<string>();
  /** What the owner did with the prompts already handled, told to the agent at once when the last one is (in RAM). */
  readonly #pendingNotes = new Map<string, { readonly note: string; readonly item?: SecretOutcomeDetail }[]>();
  readonly #offAttentionResolved: () => void;

  constructor(options: SecretVaultOptions) {
    this.#metaPath = options.metaPath;
    this.#backend = options.backend;
    this.#now = options.now ?? (() => Date.now());
    this.#attention = options.attention ?? new AttentionStore(new MemoryAttentionBackend(), { now: this.#now, scheduleTimer: false });
    this.#grantStore = options.conversationGrants;
    this.#onProjectUse = options.onProjectUse;
    this.#offAttentionResolved = this.#attention.addResolvedListener((row, resolution) => {
      if (row.kind === "secret" && resolution === "expired" && !this.#attention.firstOpenSecret(row.conversationId)) {
        this.#pendingNotes.delete(row.conversationId);
      }
    });
    this.#loadMeta();
    this.#loadConversationGrants();
    this.#projectGrants = new ProjectGrants(options.projectGrants, (name) => this.#backend.has(name));
  }

  dispose(): void {
    this.#offAttentionResolved();
    this.#pendingNotes.clear();
  }

  #tempKey(conversationId: string, name: string): string {
    return `${conversationId}\0${name}`;
  }

  #loadMeta(): void {
    if (!existsSync(this.#metaPath)) {
      this.#meta = {};
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.#metaPath, "utf8")) as Partial<SecretMetaFile>;
      const raw = parsed && typeof parsed === "object" && parsed.secrets && typeof parsed.secrets === "object" ? parsed.secrets : {};
      const next: Record<string, SecretMetaRecord> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (!VALID_SECRET_NAME.test(k) || !v || typeof v !== "object") continue;
        const rec = v as Partial<SecretMetaRecord>;
        next[k] = {
          name: k,
          ...(typeof rec.label === "string" && rec.label.trim() ? { label: rec.label.trim().slice(0, 80) } : {}),
          ...(typeof rec.note === "string" && rec.note.trim() ? { note: rec.note.trim().slice(0, 200) } : {}),
          createdAt: typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : this.#now(),
          updatedAt: typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : this.#now(),
          ...(typeof rec.lastUsedAt === "number" && Number.isFinite(rec.lastUsedAt) ? { lastUsedAt: rec.lastUsedAt } : {}),
        };
      }
      this.#meta = next;
    } catch {
      this.#meta = {};
    }
  }

  #loadConversationGrants(): void {
    if (!this.#grantStore) return;
    let raw: Record<string, readonly string[]>;
    try {
      raw = this.#grantStore.load() ?? {};
    } catch {
      return;
    }
    let pruned = false;
    for (const [convId, names] of Object.entries(raw)) {
      const id = convId.trim();
      if (!id || id.length > 200 || !Array.isArray(names)) {
        pruned = true;
        continue;
      }
      const valid = new Set<string>();
      for (const rawName of names) {
        if (typeof rawName !== "string") {
          pruned = true;
          continue;
        }
        try {
          const name = validateSecretName(rawName);
          if (this.#backend.has(name)) valid.add(name);
          else pruned = true;
        } catch {
          pruned = true;
        }
      }
      if (valid.size > 0) this.#authorizedPermanent.set(id, valid);
      else pruned = true;
    }
    if (pruned) this.#saveConversationGrants();
  }

  #saveConversationGrants(): void {
    if (!this.#grantStore) return;
    const out: Record<string, string[]> = {};
    for (const [convId, names] of this.#authorizedPermanent.entries()) {
      const persisted = [...names].filter((name) => !this.#ephemeralPermanent.has(this.#tempKey(convId, name)) && this.#backend.has(name)).sort();
      if (persisted.length > 0) out[convId] = persisted;
    }
    this.#grantStore.save(out);
  }

  #saveMeta(): void {
    const payload: SecretMetaFile = { version: 1, secrets: this.#meta };
    writeFileAtomic(this.#metaPath, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
  }

  #pruneExpired(): void {
    const now = this.#now();
    for (const [key, entry] of this.#temp.entries()) {
      if (entry.expiresAt !== undefined && entry.expiresAt <= now) {
        this.#temp.delete(key);
      }
    }
  }

  /** Names of the saved secrets, from the index (nothing opened). */
  knownPermanentNames(): string[] {
    return Object.keys(this.#meta);
  }

  hasPermanent(rawName: string): boolean {
    const name = validateSecretName(rawName);
    return this.#backend.has(name);
  }

  /** Saves or updates a permanent secret in the vault and records non-sensitive metadata. */
  savePermanent(input: { readonly name: string; readonly value: string; readonly label?: string; readonly note?: string }): PermanentSecretInfo {
    const name = validateSecretName(input.name);
    const value = validateSecretValue(input.value);
    this.#backend.set(name, value);
    const now = this.#now();
    const prev = this.#meta[name];
    const label = input.label !== undefined ? input.label.trim().slice(0, 80) || undefined : prev?.label;
    const note = input.note !== undefined ? input.note.trim().slice(0, 200) || undefined : prev?.note;
    const rec: SecretMetaRecord = {
      name,
      ...(label ? { label } : {}),
      ...(note ? { note } : {}),
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      ...(prev?.lastUsedAt ? { lastUsedAt: prev.lastUsedAt } : {}),
    };
    this.#meta[name] = rec;
    this.#saveMeta();
    return this.#toPermanentInfo(rec);
  }

  /** Stores a temporary in-memory secret scoped strictly to one conversation. */
  saveTemporary(input: {
    readonly conversationId: string;
    readonly name: string;
    readonly value: string;
    readonly scope: "session" | "hour";
    readonly label?: string;
  }): TemporarySecretInfo {
    const name = validateSecretName(input.name);
    const value = validateSecretValue(input.value);
    this.#pruneExpired();
    const now = this.#now();
    const expiresAt = input.scope === "hour" ? now + ONE_HOUR_MS : undefined;
    const label = input.label?.trim().slice(0, 80) || undefined;
    const entry: TempSecretEntry = {
      name,
      value,
      scope: input.scope,
      conversationId: input.conversationId,
      ...(label ? { label } : {}),
      createdAt: now,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    };
    this.#temp.set(this.#tempKey(input.conversationId, name), entry);
    return this.#toTemporaryInfo(entry);
  }

  /** Grants a conversation permission to inject an existing saved secret. Pass `persist: false` for ephemeral runs. */
  authorizePermanentForConversation(conversationId: string, rawName: string, label?: string, options?: { readonly persist?: boolean }): PermanentSecretInfo {
    const name = validateSecretName(rawName);
    if (!this.#backend.has(name)) {
      throw clientError(`No saved secret ${name}`, `没有已保存的密钥 ${name}`, "not_found");
    }
    let set = this.#authorizedPermanent.get(conversationId);
    if (!set) {
      set = new Set<string>();
      this.#authorizedPermanent.set(conversationId, set);
    }
    const key = this.#tempKey(conversationId, name);
    const persist = options?.persist !== false;
    const had = set.has(name);
    const wasEphemeral = this.#ephemeralPermanent.has(key);
    set.add(name);
    if (!persist && !had) this.#ephemeralPermanent.add(key);
    if (persist) {
      this.#ephemeralPermanent.delete(key);
      if (!had || wasEphemeral) this.#saveConversationGrants();
    }
    return this.#toPermanentInfo(this.#indexed(name, label));
  }

  /** The index line of a saved secret, written first if missing (sealed without it, after a crash between the two writes). */
  #indexed(name: string, label?: string): SecretMetaRecord {
    const now = this.#now();
    const prev = this.#meta[name];
    if (!prev || (label?.trim() && !prev.label)) {
      const nextLabel = prev?.label ?? (label?.trim().slice(0, 80) || undefined);
      this.#meta[name] = {
        name,
        ...(nextLabel ? { label: nextLabel } : {}),
        ...(prev?.note ? { note: prev.note } : {}),
        createdAt: prev?.createdAt ?? now,
        updatedAt: prev?.updatedAt ?? now,
        ...(prev?.lastUsedAt ? { lastUsedAt: prev.lastUsedAt } : {}),
      };
      this.#saveMeta();
    }
    return this.#meta[name]!;
  }

  /** The saved secrets every coding session of a project may use, by name. */
  projectGrants(projectId: string): string[] {
    return this.#projectGrants
      .names(projectId)
      .filter((name) => this.#backend.has(name))
      .sort((a, b) => a.localeCompare(b));
  }

  /** Sets which saved secrets a project's sessions may use (the person's choice in the app); returns them. */
  setProjectGrants(projectId: string, rawNames: readonly string[]): string[] {
    if (!VALID_PROJECT_ID.test(projectId)) throw clientError(`Project not found: ${projectId}`, `找不到这个项目：${projectId}`, "not_found");
    const names = new Set(rawNames.map(validateSecretName));
    for (const name of names) {
      if (!this.#backend.has(name)) throw clientError(`No saved secret ${name}`, `没有已保存的密钥 ${name}`, "not_found");
      this.#indexed(name);
    }
    this.#projectGrants.set(projectId, names);
    return this.projectGrants(projectId);
  }

  /** Adds one saved secret to a project's grants. */
  grantProject(projectId: string, rawName: string): string[] {
    return this.setProjectGrants(projectId, [...this.projectGrants(projectId), rawName]);
  }

  deletePermanent(rawName: string): boolean {
    const name = validateSecretName(rawName);
    const deleted = this.#backend.delete(name);
    const hadMeta = Object.hasOwn(this.#meta, name);
    if (hadMeta) {
      delete this.#meta[name];
      this.#saveMeta();
    }
    let removedAuth = false;
    for (const [convId, set] of this.#authorizedPermanent.entries()) {
      if (set.delete(name)) {
        const key = this.#tempKey(convId, name);
        if (!this.#ephemeralPermanent.delete(key)) removedAuth = true;
        if (set.size === 0) this.#authorizedPermanent.delete(convId);
      }
    }
    if (removedAuth) this.#saveConversationGrants();
    this.#projectGrants.forget(name);
    return deleted || hadMeta;
  }

  deleteTemporary(rawName: string, conversationId?: string): number {
    const name = validateSecretName(rawName);
    this.#pruneExpired();
    if (conversationId) {
      return this.#temp.delete(this.#tempKey(conversationId, name)) ? 1 : 0;
    }
    let removed = 0;
    for (const [key, entry] of this.#temp.entries()) {
      if (entry.name === name) {
        this.#temp.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  /** Revokes temporary secrets (and permanent authorizations unless `temporaryOnly` is set). */
  revokeConversation(conversationId?: string, rawName?: string, options?: { readonly temporaryOnly?: boolean }): number {
    this.#pruneExpired();
    const filterName = rawName ? validateSecretName(rawName) : undefined;
    const temporaryOnly = options?.temporaryOnly === true;
    let removed = 0;
    if (!conversationId) {
      if (filterName) {
        removed += this.deleteTemporary(filterName);
        if (!temporaryOnly) {
          let dirty = false;
          for (const [convId, set] of this.#authorizedPermanent.entries()) {
            if (set.delete(filterName)) {
              removed += 1;
              if (!this.#ephemeralPermanent.delete(this.#tempKey(convId, filterName))) dirty = true;
              if (set.size === 0) this.#authorizedPermanent.delete(convId);
            }
          }
          if (dirty) this.#saveConversationGrants();
        }
        return removed;
      }
      removed += this.#temp.size;
      this.#temp.clear();
      if (!temporaryOnly) {
        const hadPersisted = [...this.#authorizedPermanent.entries()].some(([c, set]) =>
          [...set].some((n) => !this.#ephemeralPermanent.has(this.#tempKey(c, n))),
        );
        this.#authorizedPermanent.clear();
        this.#ephemeralPermanent.clear();
        if (hadPersisted) this.#saveConversationGrants();
      }
      return removed;
    }
    if (filterName) {
      if (this.#temp.delete(this.#tempKey(conversationId, filterName))) removed += 1;
      if (!temporaryOnly && this.#authorizedPermanent.get(conversationId)?.delete(filterName)) {
        removed += 1;
        if (this.#authorizedPermanent.get(conversationId)?.size === 0) this.#authorizedPermanent.delete(conversationId);
        if (!this.#ephemeralPermanent.delete(this.#tempKey(conversationId, filterName))) this.#saveConversationGrants();
      }
      return removed;
    }
    for (const [key, entry] of this.#temp.entries()) {
      if (entry.conversationId === conversationId) {
        this.#temp.delete(key);
        removed += 1;
      }
    }
    if (!temporaryOnly) {
      const authSet = this.#authorizedPermanent.get(conversationId);
      if (authSet) {
        removed += authSet.size;
        let dirty = false;
        for (const name of authSet) {
          if (!this.#ephemeralPermanent.delete(this.#tempKey(conversationId, name))) dirty = true;
        }
        this.#authorizedPermanent.delete(conversationId);
        if (dirty) this.#saveConversationGrants();
      }
      this.#attention.resolveConversation(conversationId, "cancelled", "revoke", (r) => r.kind === "secret");
      this.#pendingNotes.delete(conversationId);
    }
    return removed;
  }

  createPendingRequest(input: {
    readonly conversationId: string;
    readonly name: string;
    readonly label?: string;
    readonly reason?: string;
    readonly suggestedScope?: SecretScope;
    readonly callId?: string;
    readonly routine?: { readonly id: string; readonly name: string; readonly rev?: string };
    readonly project?: { readonly id: string; readonly title: string };
  }): PendingSecretRequest {
    const name = validateSecretName(input.name);
    const existsInKeychain = this.#backend.has(name);
    const meta = this.#meta[name];
    const now = this.#now();
    const req: PendingSecretRequest = {
      id: `sec-${randomBytes(6).toString("hex")}`,
      ...(input.callId ? { callId: input.callId } : {}),
      conversationId: input.conversationId,
      name,
      ...(input.label?.trim() ? { label: input.label.trim().slice(0, 80) } : meta?.label ? { label: meta.label } : {}),
      ...(input.reason?.trim() ? { reason: input.reason.trim().slice(0, 240) } : {}),
      suggestedScope: normalizeSecretScope(input.suggestedScope, existsInKeychain ? "permanent" : "session"),
      existsInKeychain,
      ...(input.routine ? { routine: { ...input.routine } } : {}),
      ...(input.project ? { project: { ...input.project } } : {}),
      createdAt: now,
    };
    this.#attention.open({
      id: req.id,
      conversationId: input.conversationId,
      kind: "secret",
      payload: req,
      expiresAt: now + PENDING_REQUEST_TTL_MS,
    });
    return req;
  }

  /** The prompt the owner sees now, with how many more wait behind it (backed by `attention` table, zero side effects). */
  getPendingRequest(conversationId: string): PendingSecretRequest | undefined {
    return this.#attention.firstOpenSecret(conversationId);
  }

  /** A waiting prompt by its id, else by the secret's name (zero side effects). */
  findPendingRequest(conversationId: string, requestId: string | undefined, name?: string): PendingSecretRequest | undefined {
    const row = this.#attention.findOpenSecret(conversationId, requestId, name);
    return row ? (row.payload as PendingSecretRequest) : undefined;
  }

  /** Resolves a waiting prompt (by id, else the one on screen) via `AttentionStore.resolve`. */
  clearPendingRequest(
    conversationId: string,
    requestId?: string,
    resolution: AttentionResolution = "answered",
    by = "secret",
    options?: { readonly deferUnblocked?: boolean },
  ): PendingSecretRequest | undefined {
    const target = requestId
      ? this.#attention.findOpenSecret(conversationId, requestId)
      : this.#attention.openRows(conversationId).find((r) => r.kind === "secret");
    if (!target) return undefined;
    const resolved = this.#attention.resolve(target.id, resolution, by, options);
    return resolved ? (resolved.payload as PendingSecretRequest) : undefined;
  }

  /**
   * Keeps what the owner did with a prompt for the agent; once no prompt waits any more, returns everything kept
   * (the agent is woken once, not halfway through what it asked for).
   */
  notePendingOutcome(
    conversationId: string,
    note: string | undefined,
    item?: SecretOutcomeDetail,
  ): { readonly notes: string[]; readonly items: SecretOutcomeDetail[] } | undefined {
    const entries = [...(this.#pendingNotes.get(conversationId) ?? []), ...(note ? [{ note, ...(item ? { item } : {}) }] : [])];
    if (this.#attention.firstOpenSecret(conversationId)) {
      this.#pendingNotes.set(conversationId, entries);
      return undefined;
    }
    this.#pendingNotes.delete(conversationId);
    if (entries.length === 0) return undefined;
    return {
      notes: entries.map((e) => e.note),
      items: entries.map((e) => e.item).filter((x): x is SecretOutcomeDetail => Boolean(x)),
    };
  }

  /** Lists permanent + temporary secret metadata (NEVER plaintext values). */
  listSnapshot(options?: { readonly conversationId?: string; readonly conversationTitle?: (id: string) => string | undefined }): {
    readonly permanent: readonly PermanentSecretInfo[];
    readonly temporary: readonly TemporarySecretInfo[];
    readonly authorizedForConversation?: readonly string[];
  } {
    this.#pruneExpired();
    const permanent: PermanentSecretInfo[] = [];
    for (const rec of Object.values(this.#meta)) {
      // Only the ones with a sealed value (a line left by a crash between the two writes is not shown).
      if (!this.#backend.has(rec.name)) continue;
      permanent.push(this.#toPermanentInfo(rec));
    }
    permanent.sort((a, b) => a.name.localeCompare(b.name));

    const temporary: TemporarySecretInfo[] = [];
    for (const entry of this.#temp.values()) {
      if (options?.conversationId && entry.conversationId !== options.conversationId) continue;
      temporary.push(this.#toTemporaryInfo(entry, options?.conversationTitle?.(entry.conversationId)));
    }
    temporary.sort((a, b) => b.createdAt - a.createdAt);

    const auth = options?.conversationId
      ? [...(this.#authorizedPermanent.get(options.conversationId) ?? [])].filter((name) => this.#backend.has(name)).sort()
      : undefined;
    return {
      permanent,
      temporary,
      ...(auth ? { authorizedForConversation: auth } : {}),
    };
  }

  /**
   * Lists what one conversation can currently inject, plus saved secrets it can ask to reuse. `project`: the coding
   * session's project, whose grants count as well.
   */
  listForAgent(
    conversationId: string,
    project?: string,
  ): {
    readonly authorized: readonly AgentSecretInfo[];
    readonly saved: readonly { readonly name: string; readonly label?: string }[];
  } {
    this.#pruneExpired();
    const seen = new Set<string>();
    const authorized: AgentSecretInfo[] = [];

    for (const entry of this.#temp.values()) {
      if (entry.conversationId !== conversationId) continue;
      seen.add(entry.name);
      authorized.push({
        name: entry.name,
        scope: entry.scope,
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
      });
    }

    const permAuth = this.#authorizedPermanent.get(conversationId);
    if (permAuth) {
      for (const name of [...permAuth].sort()) {
        if (seen.has(name) || !this.#backend.has(name)) continue;
        seen.add(name);
        const rec = this.#meta[name];
        authorized.push({
          name,
          scope: "permanent",
          ...(rec?.label ? { label: rec.label } : {}),
        });
      }
    }

    for (const name of project ? this.projectGrants(project) : []) {
      if (seen.has(name)) continue;
      seen.add(name);
      const rec = this.#meta[name];
      authorized.push({ name, scope: "permanent", via: "project", ...(rec?.label ? { label: rec.label } : {}) });
    }

    const saved: { readonly name: string; readonly label?: string }[] = [];
    for (const rec of Object.values(this.#meta)) {
      if (seen.has(rec.name) || !this.#backend.has(rec.name)) continue;
      saved.push({ name: rec.name, ...(rec.label ? { label: rec.label } : {}) });
    }
    saved.sort((a, b) => a.name.localeCompare(b.name));

    return { authorized, saved };
  }

  /** Reads saved secrets a routine was given, for its own script's environment (host only, never to an agent). */
  readPermanent(rawNames: readonly string[]): { readonly name: string; readonly value: string }[] {
    return rawNames.map((raw) => {
      const name = validateSecretName(raw);
      const value = this.#backend.get(name);
      if (value === undefined) throw clientError(`No saved secret ${name}`, `没有已保存的密钥 ${name}`, "not_found");
      return { name, value };
    });
  }

  /**
   * Resolves explicitly requested secrets for a single command execution. Never returns values to callers outside host.
   * `project`: the coding session's project, whose grants count as well (looked up now, so a revoke applies at once).
   */
  resolveForExecution(
    conversationId: string,
    rawNames: readonly string[],
    project?: string,
  ):
    | { readonly ok: true; readonly resolved: readonly { readonly name: string; readonly value: string; readonly scope: SecretScope }[] }
    | {
        readonly ok: false;
        readonly missing: readonly string[];
      } {
    this.#pruneExpired();
    const resolved: { readonly name: string; readonly value: string; readonly scope: SecretScope }[] = [];
    const missing: string[] = [];
    const touchedPermanent: string[] = [];
    const viaProject: string[] = [];
    const seen = new Set<string>();

    for (const raw of rawNames) {
      const name = validateSecretName(raw);
      if (seen.has(name)) continue;
      seen.add(name);

      const temp = this.#temp.get(this.#tempKey(conversationId, name));
      if (temp) {
        resolved.push({ name, value: temp.value, scope: temp.scope });
        continue;
      }

      if (this.#authorizedPermanent.get(conversationId)?.has(name)) {
        const value = this.#backend.get(name);
        if (value !== undefined) {
          resolved.push({ name, value, scope: "permanent" });
          touchedPermanent.push(name);
          continue;
        }
      }

      if (project && this.#projectGrants.has(project, name)) {
        const value = this.#backend.get(name);
        if (value !== undefined) {
          resolved.push({ name, value, scope: "permanent" });
          touchedPermanent.push(name);
          viaProject.push(name);
          continue;
        }
      }
      missing.push(name);
    }

    if (missing.length > 0) {
      return { ok: false, missing };
    }
    if (project && viaProject.length > 0) this.#onProjectUse?.({ conversationId, project, names: viaProject });

    if (touchedPermanent.length > 0) {
      const now = this.#now();
      let dirty = false;
      for (const name of touchedPermanent) {
        const rec = this.#meta[name];
        if (rec) {
          this.#meta[name] = { ...rec, lastUsedAt: now };
          dirty = true;
        }
      }
      if (dirty) this.#saveMeta();
    }

    return { ok: true, resolved };
  }

  /**
   * Executes one shell command with ONLY the explicitly requested & authorized secrets injected into its child env,
   * and scrubs both stdout and stderr with `redactSecrets` before returning.
   */
  async runWithSecrets(input: {
    readonly conversationId: string;
    readonly secrets: readonly string[];
    readonly command: string;
    readonly cwd: string;
    readonly baseEnv: NodeJS.ProcessEnv;
    readonly timeoutSec?: number;
    /** The coding session's project: its grants count as well. */
    readonly project?: string;
  }): Promise<RunWithSecretsResult> {
    const command = input.command.trim();
    if (!command) {
      return { ok: false, code: "INVALID_ARGS", error: "command is required" };
    }
    if (!Array.isArray(input.secrets) || input.secrets.length === 0 || input.secrets.length > 8) {
      return { ok: false, code: "INVALID_ARGS", error: "secrets must list 1 to 8 secret names" };
    }
    let resolved: ReturnType<SecretVault["resolveForExecution"]>;
    try {
      resolved = this.resolveForExecution(input.conversationId, input.secrets, input.project);
    } catch (error) {
      return { ok: false, code: "INVALID_ARGS", error: error instanceof Error ? error.message : String(error) };
    }
    if (!resolved.ok) {
      return {
        ok: false,
        code: "SECRET_NOT_AUTHORIZED",
        missing: resolved.missing,
        error: `Secret(s) not authorized for this conversation: ${resolved.missing.join(", ")}. Call request_secret to ask the owner securely.`,
      };
    }

    return executeCommandWithSecrets({
      command,
      cwd: input.cwd,
      baseEnv: input.baseEnv,
      resolved: resolved.resolved,
      timeoutSec: input.timeoutSec,
    });
  }

  #toPermanentInfo(rec: SecretMetaRecord): PermanentSecretInfo {
    const projects = this.#projectGrants.projectsOf(rec.name);
    return {
      name: rec.name,
      ...(rec.label ? { label: rec.label } : {}),
      ...(rec.note ? { note: rec.note } : {}),
      ...(projects.length ? { projects } : {}),
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      ...(rec.lastUsedAt !== undefined ? { lastUsedAt: rec.lastUsedAt } : {}),
    };
  }

  #toTemporaryInfo(entry: TempSecretEntry, conversationTitle?: string): TemporarySecretInfo {
    return {
      name: entry.name,
      scope: entry.scope,
      conversationId: entry.conversationId,
      ...(conversationTitle ? { conversationTitle } : {}),
      ...(entry.label ? { label: entry.label } : {}),
      createdAt: entry.createdAt,
      ...(entry.expiresAt !== undefined ? { expiresAt: entry.expiresAt } : {}),
    };
  }
}
