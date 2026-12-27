// Server-side encrypted iOS push notifications. Seals per-device AES-256-GCM push keys, APNs device tokens and the
// instance APNs .p8 key in `server/secrets.vault.json` and negotiates capabilities for `welcome`. What a person has not
// seen is a notice per conversation (src/push/ledger.ts); every input (an event, presence, a read, the ledger's timer,
// a finished delivery) runs the same loop, `#reconcile`, which asks src/push/routing.ts and carries out what it says:
// desktops first, then the phones through a pluggable `PushTransport`, then a silent clear once it has been seen.
import { clientError } from "../client-errors.ts";
import { type GookoHome, hostProxy } from "../home.ts";
import { say } from "../local-text.ts";
import type { ClientPushStatus, HostPushInfo, PushConfigView, RegisterPushParams } from "../protocol.ts";
import { clientUiLanguage } from "../reply-language.ts";
import { isInQuietHours, loadPersonSettings, loadSettings, type PersonSettings, saveSettings } from "../settings.ts";
import type { Store } from "../store.ts";
import { personTimeZone } from "../time-zone.ts";
import type { EnvelopeVault } from "../vault/envelope.ts";
import { DirectApnsTransport, type PushSendResult, type PushTransport, parseApnsPrivateKey } from "./apns.ts";
import { type AlertLevel, buildEncryptedApnsEnvelope, decodePushKey, notificationWords, type PushPlaintextPayload, tokenHash } from "./crypto.ts";
import { type Notice, type NoticeText, PushLedger } from "./ledger.ts";
import { PushLimits } from "./limits.ts";
import {
  describeDevices,
  isUrgent,
  level,
  type PhonePlan,
  type PushClientPresence,
  type PushNotifyEvent,
  plan,
  raise,
  remember,
  type SeenSubjects,
  seen,
} from "./routing.ts";
import { SilentSyncs } from "./silent-sync.ts";
import type { ApnsEnvironment, PushRegistrationRow } from "./store.ts";
import { TimeSensitiveReplies } from "./time-sensitive.ts";

export type { ClientPresenceSnapshot, PushClientPresence, PushNotifyEvent } from "./routing.ts";

export const APNS_P8_SECRET = "apns:p8";
export const pushKeySecret = (deviceId: string): string => `push:${deviceId}:key`;
export const pushTokenSecret = (deviceId: string): string => `push:${deviceId}:token`;

const APNS_HEX_TOKEN_RE = /^[0-9a-fA-F]{64,256}$/;
const TEAM_OR_KEY_ID_RE = /^[A-Z0-9]{10}$/;
const BUNDLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{2,127}$/;
const MAX_RETRY_ATTEMPTS = 2;
const MIN_BACKOFF_MS = 1_000;
const DEFAULT_RESTART_GRACE_MS = 20_000;
/** How many conversations keep what their person saw of earlier notices (`#seen`). */
const MAX_SEEN_CONVERSATIONS = 256;
const DEFAULT_SILENT_SYNC_DEBOUNCE_MS = 5_000;
const DEFAULT_SILENT_SYNC_MIN_INTERVAL_MS = 180_000;

const noticeKey = (userId: string, conversationId: string): string => `${userId}\u0000${conversationId}`;
const deliveryKey = (userId: string, conversationId: string, deviceId: string): string => `${noticeKey(userId, conversationId)}\u0000${deviceId}`;

/** A session's question the person turned off for the phone and the desktop alike. */
const askTurnedOff = (words: Pick<NoticeText, "conversationKind" | "kind">, person: PersonSettings): boolean =>
  words.conversationKind === "session" && words.kind === "ask_user" && person.push.sessionAskUser === false;

type AlertPayload = Omit<PushPlaintextPayload, "v">;

export class PushService {
  /** Replies an agent marked time-sensitive this turn (`mark_time_sensitive`), taken when the turn settles. */
  readonly timeSensitiveReplies = new TimeSensitiveReplies();
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #serverVault: EnvelopeVault;
  readonly #presence: PushClientPresence;
  readonly #transport: PushTransport;
  readonly #now: () => number;
  readonly #log: (line: string) => void;
  readonly #disabledByEnv: boolean;
  readonly #ackWaitMs: number | undefined;
  readonly #ledger: PushLedger;
  readonly #limits: PushLimits;
  readonly #syncs: SilentSyncs;
  /** Deliveries under way, so a pass does not start one twice. Not stored: after a restart at most one push repeats, and
   * its collapse id makes it replace the first. */
  readonly #inFlight = new Set<string>();
  /** Counts the notices of a conversation that went: a delivery started for an earlier one writes no `told`. */
  readonly #generation = new Map<string, number>();
  /** The revision APNs refused for good (a payload it will never take, a configuration error): not tried again. */
  readonly #givenUp = new Map<string, number>();
  /** What each conversation's person has seen of its earlier notices (src/push/routing.ts `raise`); the newest conversations. */
  readonly #seen = new Map<string, SeenSubjects>();
  /** What the log last said of each notice, so a pass that changes nothing says nothing. */
  readonly #said = new Map<string, string>();
  #blockedTasks: (userId: string) => number = () => 0;
  /** Closed: a delivery still finishing starts nothing more. */
  #closed = false;

  constructor(options: {
    readonly home: GookoHome;
    readonly store: Store;
    readonly serverVault: EnvelopeVault;
    readonly presence: PushClientPresence;
    readonly transport?: PushTransport;
    readonly now?: () => number;
    readonly disabled?: boolean;
    /** How long the phone waits for a read from someone looking at the conversation (`ACK_WAIT_MS`). */
    readonly ackWaitMs?: number;
    readonly restartGraceMs?: number;
    readonly silentSyncDebounceMs?: number;
    readonly silentSyncMinIntervalMs?: number;
    readonly log?: (line: string) => void;
  }) {
    this.#home = options.home;
    this.#store = options.store;
    this.#serverVault = options.serverVault;
    this.#presence = options.presence;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? ((line) => console.log(line));
    this.#disabledByEnv = options.disabled ?? process.env.GOOKO_SMOKE === "1";
    this.#ackWaitMs = options.ackWaitMs === undefined ? undefined : Math.max(0, options.ackWaitMs);
    this.#limits = new PushLimits(Math.max(0, options.silentSyncMinIntervalMs ?? DEFAULT_SILENT_SYNC_MIN_INTERVAL_MS));
    this.#transport =
      options.transport ??
      new DirectApnsTransport({
        getCredentials: () => this.#directCredentials(),
        getProxyUrl: () => hostProxy(this.#home),
        now: this.#now,
      });
    this.#syncs = new SilentSyncs({
      store: this.#store,
      serverVault: this.#serverVault,
      transport: this.#transport,
      limits: this.#limits,
      now: this.#now,
      debounceMs: Math.max(0, options.silentSyncDebounceMs ?? DEFAULT_SILENT_SYNC_DEBOUNCE_MS),
      ready: () => !this.#disabledByEnv && this.hasDirectApns(),
      hasNotice: (userId, conversationId) => this.#ledger.get(userId, conversationId) !== undefined,
      badge: (userId) => this.badgeOf(userId),
      keySecret: pushKeySecret,
      tokenSecret: pushTokenSecret,
      unregister: (deviceId) => this.unregister(deviceId),
    });
    this.#ledger = new PushLedger({
      persistence: this.#store.push,
      now: this.#now,
      wake: (userIds) => {
        for (const userId of userIds) void this.#reconcile(userId);
      },
    });
    if (!this.#disabledByEnv) this.#ledger.start(options.restartGraceMs ?? DEFAULT_RESTART_GRACE_MS);
  }

  #directCredentials(): { readonly keyId: string; readonly teamId: string; readonly privateKeyPem: string } | undefined {
    const cfg = loadSettings(this.#home).push;
    if (!cfg?.keyId || !cfg.teamId || !cfg.defaultTopic) return undefined;
    try {
      const privateKeyPem = this.#serverVault.get(APNS_P8_SECRET);
      if (!privateKeyPem) return undefined;
      return { keyId: cfg.keyId, teamId: cfg.teamId, privateKeyPem };
    } catch {
      return undefined;
    }
  }

  /** Whether direct APNs has complete config + sealed private key. */
  hasDirectApns(): boolean {
    const cfg = loadSettings(this.#home).push;
    if (!cfg?.keyId || !cfg.teamId || !cfg.defaultTopic) return false;
    try {
      return this.#serverVault.has(APNS_P8_SECRET);
    } catch {
      return false;
    }
  }

  /** Non-secret host capability summary advertised in `welcome.host.push`. */
  hostPushInfo(): HostPushInfo {
    const cfg = loadSettings(this.#home).push;
    const modes: ("direct" | "relay")[] = [];
    const directTopics: string[] = [];
    if (this.hasDirectApns() && cfg?.defaultTopic) {
      modes.push("direct");
      directTopics.push(cfg.defaultTopic);
    }
    return {
      modes,
      ...(directTopics.length ? { directTopics } : {}),
    };
  }

  /** Current device's registration status advertised in `welcome.self.push`. */
  clientPushStatus(deviceId: string): ClientPushStatus {
    const row = this.#store.push.get(deviceId);
    if (!row) return { status: "missing" };
    if (row.disabledAt !== null) {
      return {
        status: "error",
        mode: row.mode,
        keyVersion: row.keyVersion,
        ...(row.lastError ? { lastError: row.lastError } : {}),
      };
    }
    const now = this.#now();
    if (row.expiresAt !== null && row.expiresAt - now < 30 * 86_400_000) {
      return { status: "refresh_required", mode: row.mode, keyVersion: row.keyVersion, expiresAt: row.expiresAt };
    }
    // Verify sealed secrets still exist in server vault; otherwise ask client to re-register.
    try {
      if (!this.#serverVault.has(pushKeySecret(deviceId)) || !this.#serverVault.has(pushTokenSecret(deviceId))) {
        return { status: "missing" };
      }
    } catch {
      return { status: "error", mode: row.mode, keyVersion: row.keyVersion, lastError: "vault unavailable" };
    }
    return {
      status: "active",
      mode: row.mode,
      keyVersion: row.keyVersion,
      tokenHash: row.tokenHash,
      ...(row.expiresAt !== null ? { expiresAt: row.expiresAt } : {}),
    };
  }

  /** Owner-facing APNs config view (never returns the private key). */
  configView(isOwner: boolean): PushConfigView {
    const cfg = loadSettings(this.#home).push;
    const directReady = this.hasDirectApns();
    if (!isOwner) {
      return { available: directReady, modes: directReady ? ["direct"] : [] };
    }
    return {
      available: directReady,
      modes: directReady ? ["direct"] : [],
      ...(cfg?.keyId ? { keyId: cfg.keyId } : {}),
      ...(cfg?.teamId ? { teamId: cfg.teamId } : {}),
      ...(cfg?.defaultTopic ? { defaultTopic: cfg.defaultTopic } : {}),
      hasPrivateKey: this.#safeHasPrivateKey(),
    };
  }

  #safeHasPrivateKey(): boolean {
    try {
      return this.#serverVault.has(APNS_P8_SECRET);
    } catch {
      return false;
    }
  }

  /** Saves instance-level direct APNs configuration (owner only). */
  configureDirectApns(input: {
    readonly keyId: string;
    readonly teamId: string;
    readonly defaultTopic: string;
    readonly privateKeyPem?: string;
  }): PushConfigView {
    const keyId = input.keyId.trim().toUpperCase();
    const teamId = input.teamId.trim().toUpperCase();
    const defaultTopic = input.defaultTopic.trim();
    if (!TEAM_OR_KEY_ID_RE.test(keyId)) {
      throw clientError("APNs Key ID must be 10 uppercase letters/digits", "APNs Key ID 必须是 10 位大写字母和数字");
    }
    if (!TEAM_OR_KEY_ID_RE.test(teamId)) {
      throw clientError("Apple Team ID must be 10 uppercase letters/digits", "Apple Team ID 必须是 10 位大写字母和数字");
    }
    if (!BUNDLE_ID_RE.test(defaultTopic)) {
      throw clientError("APNs topic must be a valid bundle identifier", "APNs topic 必须是有效的 Bundle ID");
    }
    if (input.privateKeyPem !== undefined) {
      parseApnsPrivateKey(input.privateKeyPem);
      this.#serverVault.set(APNS_P8_SECRET, input.privateKeyPem.trim());
    }
    saveSettings(this.#home, { push: { keyId, teamId, defaultTopic } });
    this.#transport.invalidate?.();
    return this.configView(true);
  }

  /** Registers or updates the calling device's encrypted push endpoint. */
  register(deviceId: string, userId: string, params: RegisterPushParams): ClientPushStatus {
    if (params.mode !== "direct") {
      throw clientError(
        "Push relay mode is not enabled on this server yet; configure direct APNs or wait for relay support",
        "当前服务端尚未启用中转推送模式，请配置直连 APNs",
        "not_configured",
      );
    }
    const env: ApnsEnvironment = params.environment === "sandbox" ? "sandbox" : "production";
    const rawToken = typeof params.token === "string" ? params.token.trim().replace(/\s+/g, "") : "";
    if (!APNS_HEX_TOKEN_RE.test(rawToken)) {
      throw clientError("Invalid APNs device token", "无效的 APNs 设备令牌", "invalid_params");
    }
    const pushKey = decodePushKey(params.pushKeyBase64);
    if (!Number.isInteger(params.keyVersion) || params.keyVersion < 1) {
      pushKey.fill(0);
      throw clientError("keyVersion must be a positive integer", "推送密钥版本号必须是正整数");
    }
    const kv = params.keyVersion;
    const cfg = loadSettings(this.#home).push;
    const defaultTopic = cfg?.defaultTopic?.trim();
    const requestedTopic = typeof params.topic === "string" ? params.topic.trim() : "";
    if (requestedTopic && !BUNDLE_ID_RE.test(requestedTopic)) {
      pushKey.fill(0);
      throw clientError("Invalid APNs topic", "无效的 APNs topic", "invalid_params");
    }
    if (defaultTopic && requestedTopic && requestedTopic !== defaultTopic) {
      pushKey.fill(0);
      throw clientError(
        `App bundle id ${requestedTopic} does not match this server’s configured APNs topic ${defaultTopic}`,
        `客户端 Bundle ID（${requestedTopic}）与服务端配置的 APNs topic（${defaultTopic}）不一致`,
      );
    }
    const topic = defaultTopic || requestedTopic;
    if (!topic) {
      pushKey.fill(0);
      throw clientError("APNs topic is not configured on this server", "服务端尚未配置 APNs topic", "not_configured");
    }

    try {
      this.#serverVault.setMany([
        [pushKeySecret(deviceId), pushKey.toString("base64")],
        [pushTokenSecret(deviceId), rawToken],
      ]);
    } finally {
      pushKey.fill(0);
    }

    this.#store.push.upsert({
      deviceId,
      userId,
      mode: "direct",
      environment: env,
      topic,
      keyVersion: kv,
      tokenHash: tokenHash(rawToken),
      now: this.#now(),
    });
    return this.clientPushStatus(deviceId);
  }

  #clearDeviceState(deviceId: string): void {
    this.#limits.forget(deviceId);
    this.#syncs.forget(deviceId);
  }

  /** Removes a device's push registration and its sealed secrets. */
  unregister(deviceId: string): void {
    this.#clearDeviceState(deviceId);
    this.#store.push.delete(deviceId);
    try {
      this.#serverVault.delete(pushKeySecret(deviceId));
      this.#serverVault.delete(pushTokenSecret(deviceId));
    } catch {}
  }

  /** Removes all push registrations, sealed push secrets and notices for a disabled/removed user. */
  cleanupUser(userId: string): void {
    this.#ledger.deleteForUser(userId);
    const ids = this.#store.push.deleteForUser(userId);
    for (const id of ids) {
      this.#clearDeviceState(id);
      try {
        this.#serverVault.delete(pushKeySecret(id));
        this.#serverVault.delete(pushTokenSecret(id));
      } catch {}
    }
  }

  /** Purges inactive SQLite rows and orphaned `push:<deviceId>:*` entries in `server/secrets.vault.json`. */
  sweepOrphans(): number {
    this.#store.push.pruneInactive();
    const valid = this.#store.push.allDeviceIds();
    let names: string[];
    try {
      names = this.#serverVault.names();
    } catch {
      return 0;
    }
    const remove: string[] = [];
    for (const name of names) {
      const m = /^push:([^:]+):(key|token)$/.exec(name);
      if (m && !valid.has(m[1]!)) remove.push(name);
    }
    if (remove.length > 0) {
      try {
        this.#serverVault.setMany([], { remove });
      } catch {}
    }
    return remove.length;
  }

  /**
   * Something new in a conversation: raised on its notice unless its person was told of it already (D6), then the loop
   * runs. Returns how many phones were pushed in that pass.
   */
  async notify(event: PushNotifyEvent): Promise<number> {
    // A smoke-test server (GOOKO_SMOKE): no notification of any kind.
    if (this.#disabledByEnv) return 0;
    if (askTurnedOff(event, loadPersonSettings(this.#home, event.userId))) return 0;
    const prev = this.#ledger.get(event.userId, event.conversationId);
    const notice = raise(prev, event, this.#now(), this.#seen.get(noticeKey(event.userId, event.conversationId)));
    if (!notice) {
      const what = event.subject ?? event.covers?.join(", ") ?? "";
      this.#log(`${new Date(this.#now()).toISOString()} push ${event.conversationId} ${event.kind}: told already (${what})`);
      return 0;
    }
    this.#ledger.put(notice);
    return (await this.#reconcile(event.userId, event.conversationId)) ?? 0;
  }

  /**
   * The loop every input runs for a person (D3): for each notice, the desktops of a new revision first, then it is
   * settled if seen (D11), else the phones are told as `plan` says. Returns, for `focus`, how many phones were pushed.
   */
  #reconcile(userId: string, focus?: string): Promise<number> | undefined {
    if (this.#disabledByEnv || this.#closed) return undefined;
    const notices = this.#ledger.forUser(userId);
    if (notices.length === 0) return undefined;
    const person = loadPersonSettings(this.#home, userId);
    const devices = this.#presence.devicesForUser(userId);
    const apns = this.hasDirectApns();
    const rows = apns && person.push.enabled !== false ? this.#store.push.activeForUser(userId) : [];
    const phones = rows.map((row) => row.deviceId);
    const now = this.#now();
    const quiet = isInQuietHours(person.quietHours, now, personTimeZone(this.#store, userId));
    const prefs = { alwaysPushToPhone: Boolean(person.push.alwaysPushToPhone), ackWaitMs: this.#ackWaitMs };
    let focused: Promise<number> | undefined;
    for (const stored of notices) {
      let notice = stored;
      const { conversationId } = notice;
      const decided = plan(notice, devices, phones, prefs, now);
      const urgent = isUrgent(notice, phones);
      let seenText: string | undefined;
      if (notice.deskRev < notice.rev) {
        // The desktop apps first: they need no APNs, and each has its own switch (reported as `canNotify`). The same
        // preview a phone shows: never the whole reply over the socket and into the system's notification.
        const shown = decided.desktops.filter((d) => d.notify);
        const words = notificationWords(notice.words.title, notice.words.body);
        for (const { deviceId } of shown) {
          const loudness = level(notice, deviceId, quiet);
          const how = loudness === "passive" ? { quiet: true } : loudness === "time-sensitive" ? { timeSensitive: true } : {};
          this.#presence.notifyDesktop?.(deviceId, { conversationId, ...words, kind: notice.words.kind, ...how });
        }
        notice =
          this.#ledger.recordTold(
            userId,
            conversationId,
            decided.desktops.map((d) => d.deviceId),
            notice.rev,
            true,
          ) ?? notice;
        seenText = `devices: ${describeDevices(devices, conversationId)}; desktop notified: ${shown.length}${quiet && !urgent ? " (quiet hours)" : ""}`;
      }
      if (seen(this.#store.conversation(conversationId), devices, conversationId)) {
        this.#settle(userId, conversationId);
        continue;
      }
      if (!apns || askTurnedOff(notice.words, person)) {
        this.#ledger.wakeAt(userId, conversationId, undefined);
        continue;
      }
      if (person.push.enabled === false) {
        this.#ledger.wakeAt(userId, conversationId, undefined);
        if (seenText) this.#say(notice, urgent, "off", `phone off; ${seenText}`);
        continue;
      }
      const pushed = this.#phones(notice, decided.phone, rows, { now, quiet, urgent, seenText });
      if (conversationId === focus) focused = pushed;
    }
    return focused;
  }

  /** The phones' part of a notice: wait, hold, or push each phone that does not have this revision yet. */
  #phones(
    notice: Notice,
    phone: PhonePlan,
    rows: readonly PushRegistrationRow[],
    pass: { readonly now: number; readonly quiet: boolean; readonly urgent: boolean; readonly seenText?: string },
  ): Promise<number> | undefined {
    const { userId, conversationId, rev } = notice;
    const { now, urgent, seenText } = pass;
    const tail = seenText ? `; ${seenText}` : "";
    // No phone left to tell this revision (all have it, or were given up on): nothing to hold, wait for or log. One
    // still being told is looked at again when its delivery ends.
    const untold = rows.filter(
      (row) => (notice.told[row.deviceId] ?? 0) < rev && (this.#givenUp.get(deliveryKey(userId, conversationId, row.deviceId)) ?? 0) < rev,
    );
    if (untold.length === 0) {
      this.#ledger.wakeAt(userId, conversationId, undefined);
      if (seenText) this.#say(notice, urgent, "none", `no phone to tell; ${seenText}`);
      return undefined;
    }
    if (phone === "hold") {
      this.#ledger.wakeAt(userId, conversationId, undefined);
      this.#say(notice, urgent, "hold", `phone holds: a desktop is in use${tail}`);
      return undefined;
    }
    if (phone !== "now") {
      this.#ledger.wakeAt(userId, conversationId, phone.at);
      this.#say(notice, urgent, "wait", `phone waits ${Math.round((phone.at - now) / 1000)}s${tail}`);
      return undefined;
    }
    let retryAt: number | undefined;
    let badge: number | undefined;
    const started: Promise<boolean>[] = [];
    for (const row of untold) {
      const key = deliveryKey(userId, conversationId, row.deviceId);
      if (this.#inFlight.has(key)) continue;
      // In backoff or over the burst limit, the phone is still untold (D7): the timer looks again when it may be tried.
      const until = row.backoffUntil !== null && now < row.backoffUntil ? row.backoffUntil : this.#limits.burstRetryAt(row.deviceId, now);
      if (until !== undefined) {
        retryAt = Math.min(retryAt ?? until, until);
        continue;
      }
      this.#limits.allowBurst(row.deviceId, now);
      badge ??= this.badgeOf(userId);
      started.push(this.#deliver(row, notice, level(notice, row.deviceId, pass.quiet), badge));
    }
    this.#ledger.wakeAt(userId, conversationId, retryAt);
    if (started.length === 0) {
      if (retryAt !== undefined) this.#say(notice, urgent, "later", `phone later: backoff or burst limit until ${new Date(retryAt).toISOString()}${tail}`);
      else if (seenText) this.#say(notice, urgent, "now", `phone now: sent 0${tail}`);
      return Promise.resolve(0);
    }
    const before = this.#said.get(noticeKey(userId, conversationId));
    const after = { hold: "no desktop in use", wait: "after the wait", later: "after the backoff" } as const;
    const why = seenText || !before?.startsWith(`${rev}:`) ? "now" : (after[before.slice(`${rev}:`.length) as keyof typeof after] ?? "now");
    return Promise.all(started).then((results) => {
      const sent = results.filter(Boolean).length;
      this.#say(notice, urgent, "now", `phone ${why}: sent ${sent}${tail}`, true);
      return sent;
    });
  }

  /** Logs what the phone does with a notice and why, once for each revision and decision. */
  #say(notice: Notice, urgent: boolean, decision: string, text: string, always = false): void {
    const key = noticeKey(notice.userId, notice.conversationId);
    const mark = `${notice.rev}:${decision}`;
    if (!always && this.#said.get(key) === mark) return;
    this.#said.set(key, mark);
    const loud = urgent ? ` time-sensitive (${notice.urgentSource ?? "judged"})` : "";
    this.#log(`${new Date(this.#now()).toISOString()} push ${notice.conversationId} ${notice.words.kind}${loud}: ${text}`);
  }

  /** One phone is told one revision. Success writes `told`; a failure writes nothing, so the loop tries again (D7). */
  async #deliver(row: PushRegistrationRow, notice: Notice, alertLevel: AlertLevel, badge: number): Promise<boolean> {
    const { userId, conversationId, rev } = notice;
    const key = deliveryKey(userId, conversationId, row.deviceId);
    const generation = this.#generation.get(noticeKey(userId, conversationId)) ?? 0;
    const current = () =>
      (this.#generation.get(noticeKey(userId, conversationId)) ?? 0) === generation && this.#ledger.get(userId, conversationId) !== undefined;
    this.#inFlight.add(key);
    try {
      const payload = { conversationId, title: notice.words.title, body: notice.words.body, senderId: notice.words.senderId, kind: notice.words.kind };
      const result = await this.#dispatchOne(row, payload, badge, alertLevel, current);
      if (result.ok) {
        if (current()) {
          this.#ledger.recordTold(userId, conversationId, [row.deviceId], rev);
          this.#syncs.alerted(row.deviceId, conversationId);
        } else if (!this.#ledger.get(userId, conversationId)) {
          // Read while the APNs request was in flight: the alert it just delivered is cleared right away.
          this.#syncs.queue(row.deviceId, userId, conversationId);
        }
      } else if (result.permanent === "drop" || result.permanent === "config") {
        this.#givenUp.set(key, rev);
      }
      return result.ok;
    } finally {
      this.#inFlight.delete(key);
      void this.#reconcile(userId);
    }
  }

  /**
   * The notice is seen (read, archived, or on screen while not flagged unread: D11): every phone told of it, but the
   * one that read it, is queued a silent clear, and the notice goes.
   */
  #settle(userId: string, conversationId: string, readerDeviceId?: string): void {
    const key = noticeKey(userId, conversationId);
    const notice = this.#ledger.get(userId, conversationId);
    if (notice) {
      this.#ledger.delete(userId, conversationId);
      const seen = remember(this.#seen.get(key), notice);
      this.#seen.delete(key);
      this.#seen.set(key, seen);
      for (const oldest of this.#seen.keys()) {
        if (this.#seen.size <= MAX_SEEN_CONVERSATIONS) break;
        this.#seen.delete(oldest);
      }
      this.#generation.set(key, (this.#generation.get(key) ?? 0) + 1);
      this.#said.delete(key);
      for (const delivery of [...this.#givenUp.keys()]) if (delivery.startsWith(`${key}\u0000`)) this.#givenUp.delete(delivery);
    }
    if (this.#disabledByEnv || !this.hasDirectApns()) return;
    for (const row of this.#store.push.activeForUser(userId)) {
      if (readerDeviceId && row.deviceId === readerDeviceId) this.#syncs.unqueue(row.deviceId, conversationId);
      else if (notice && (notice.told[row.deviceId] ?? 0) > 0) this.#syncs.queue(row.deviceId, userId, conversationId);
    }
  }

  /** Read on a device: the notice is settled, and the phones that were told of it are cleared. */
  onConversationRead(userId: string, conversationId: string, readerDeviceId?: string): void {
    this.#settle(userId, conversationId, readerDeviceId);
  }

  /** How many of a person's tasks are stopped on them (`attention: "blocked"`): part of the app icon's count (src/tasks/watch.ts). */
  countBlockedTasks(count: (userId: string) => number): void {
    this.#blockedTasks = count;
  }

  /**
   * The app icon's count changed with no conversation read (a task came to stand on its person, or stopped doing so):
   * each of their phones gets a silent sync with the new count, under the same debounce and limits as the read clears.
   */
  syncBadge(userId: string): void {
    if (this.#disabledByEnv || !this.hasDirectApns()) return;
    for (const row of this.#store.push.activeForUser(userId)) this.#syncs.queue(row.deviceId, userId, undefined);
  }

  /**
   * Presence changed for the person (a state frame, a device gone, the host Mac's activity: src/server.ts); without one,
   * for everyone with a notice. The loop runs: once none of their desktops is in use, what a desktop had goes to the phone.
   */
  onPresenceChanged(userId?: string): void {
    for (const id of userId === undefined ? this.#ledger.users() : [userId]) void this.#reconcile(id);
  }

  /** Sends a test encrypted notification to one device (or all active devices of the user). */
  async sendTest(userId: string, deviceId?: string): Promise<{ readonly sent: number; readonly errors: readonly string[] }> {
    if (!this.hasDirectApns()) {
      throw clientError("Direct APNs is not configured on this server", "服务端尚未配置直连 APNs", "not_configured");
    }
    const all = this.#store.push.activeForUser(userId);
    const targets = deviceId ? all.filter((r) => r.deviceId === deviceId) : all;
    if (targets.length === 0) {
      throw clientError("No active iOS push registration found for this account", "当前账号没有已注册的 iOS 推送设备", "not_configured");
    }
    const now = this.#now();
    const allowed = targets.filter((row) => this.#limits.allowBurst(row.deviceId, now));
    if (allowed.length === 0) {
      throw clientError("Too many test notifications sent recently; try again in a minute", "测试通知发送过于频繁，请稍后再试", "rate_limited");
    }
    const mainConv = this.#store.listActiveConversations().find((c) => c.userId === userId && c.kind === "main");
    const badge = this.badgeOf(userId);
    const testBody = say(clientUiLanguage(this.#store, userId), "Encrypted push notifications are working.", "端到端加密推送工作正常");
    const errors: string[] = [];
    let sent = 0;
    const dispatched = await Promise.all(
      allowed.map(async (row) => ({
        row,
        result: await this.#dispatchOne(
          row,
          { conversationId: mainConv?.id ?? "main", senderId: "main", title: "Gooko", body: testBody, kind: "reply" },
          badge,
          "active",
        ),
      })),
    );
    for (const { row, result } of dispatched) {
      if (result.ok) sent += 1;
      else errors.push(`${row.deviceId}: ${result.reason}`);
    }
    return { sent, errors };
  }

  /**
   * The app icon's count, for the pushes and for the connected apps (src/server-badges.ts), which show what they are
   * told: the person's Gooko and assistants with something unread (not archived), plus their tasks stopped on them. A
   * session's unread reply is its task's news and does not count by itself. `onScreen`: a conversation left out. `blocked`:
   * the stopped tasks, for a caller that has them counted (counting looks at every open task).
   */
  badgeOf(userId: string, onScreen?: string, blocked = this.#blockedTasks(userId)): number {
    const chats = this.#store
      .listActiveConversations()
      .filter((c) => c.userId === userId && (c.kind === "main" || c.kind === "assistant") && c.unread && c.id !== onScreen).length;
    return chats + blocked;
  }

  /** One alert to one phone, with quick retries in the request; `wanted`: whether its notice still wants it (none for a test). */
  async #dispatchOne(row: PushRegistrationRow, payload: AlertPayload, badge: number, alertLevel: AlertLevel, wanted?: () => boolean): Promise<PushSendResult> {
    let keyB64: string | undefined;
    let deviceToken: string | undefined;
    try {
      keyB64 = this.#serverVault.get(pushKeySecret(row.deviceId));
      deviceToken = this.#serverVault.get(pushTokenSecret(row.deviceId));
    } catch (error) {
      return { ok: false, permanent: "config", status: 0, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!keyB64 || !deviceToken) {
      this.#store.push.disable(row.deviceId, "missing sealed push key or token", this.#now());
      return { ok: false, permanent: "config", status: 0, reason: "missing sealed push key or token" };
    }
    const pushKey = Buffer.from(keyB64, "base64");
    let built: ReturnType<typeof buildEncryptedApnsEnvelope>;
    try {
      built = buildEncryptedApnsEnvelope({
        key: pushKey,
        deviceId: row.deviceId,
        kv: row.keyVersion,
        payload,
        badge,
        level: alertLevel,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`${new Date().toISOString()} push envelope error: ${reason}`);
      return { ok: false, permanent: "drop", status: 0, reason };
    } finally {
      pushKey.fill(0);
    }

    let last: PushSendResult = { ok: false, permanent: false, status: 0, reason: "not attempted" };
    for (let attempt = 0; attempt <= MAX_RETRY_ATTEMPTS; attempt += 1) {
      if (attempt > 0 && wanted && !wanted()) {
        return { ok: false, permanent: false, status: 0, reason: "read before retry" };
      }
      last = await this.#transport.send({
        environment: row.environment,
        deviceToken,
        topic: row.topic,
        collapseId: built.collapseId,
        payloadJson: built.json,
        expirationEpochSec: Math.floor(this.#now() / 1000) + 86_400,
        ...(alertLevel === "passive" ? { priority: "5" as const } : {}),
      });
      if (last.ok) {
        this.#store.push.recordSuccess(row.deviceId, this.#now());
        return last;
      }
      if (last.permanent === "unregistered") {
        this.unregister(row.deviceId);
        return last;
      }
      if (last.permanent === "bad_token") {
        this.#store.push.disable(row.deviceId, last.reason, this.#now());
        return last;
      }
      if (last.permanent === "config") {
        console.error(`${new Date().toISOString()} push config error: ${last.reason}`);
        return last;
      }
      if (last.permanent === "drop") {
        console.error(`${new Date().toISOString()} push dropped (${last.status}): ${last.reason}`);
        return last;
      }
      if (attempt < MAX_RETRY_ATTEMPTS) {
        const retryAfter = last.permanent === false ? last.retryAfterMs : undefined;
        const delay = retryAfter ?? Math.min(5_000, 500 * 2 ** attempt);
        await new Promise<void>((r) => {
          const t = setTimeout(r, delay);
          t.unref?.();
        });
      }
    }
    const retryAfter = !last.ok && last.permanent === false ? last.retryAfterMs : undefined;
    // At least a second: the loop tries the phone again as soon as its backoff is over, and a `Retry-After: 0` must
    // not turn that into a tight loop.
    const backoffMs = last.ok ? 0 : Math.max(MIN_BACKOFF_MS, retryAfter ?? Math.min(30 * 60_000, 30_000 * 2 ** Math.min(row.consecutiveFailures, 6)));
    this.#store.push.recordFailure(row.deviceId, last.ok ? "" : last.reason, this.#now() + backoffMs, this.#now());
    return last;
  }

  close(): void {
    this.#closed = true;
    this.#ledger.close();
    this.#syncs.close();
    this.#transport.close();
  }
}
