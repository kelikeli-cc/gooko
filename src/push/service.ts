// Server-side encrypted iOS push notification orchestrator.
// Seals per-device AES-256-GCM push keys, APNs device tokens and the instance APNs .p8 key in `server/secrets.vault.json`,
// exposes capability negotiation for `welcome`, enforces quietHours & multi-device suppression, and dispatches through
// a pluggable `PushTransport` (DirectApnsTransport in P1; RelayPushTransport in P3).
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
import { type AlertLevel, buildEncryptedApnsEnvelope, buildEncryptedSilentSyncEnvelope, decodePushKey, notificationWords, tokenHash } from "./crypto.ts";
import { DeferredPushes } from "./deferred.ts";
import { PushLimits } from "./limits.ts";
import {
  describeDevices,
  desktopInUse,
  desktopNotifyTargets,
  evaluatePushRoute,
  isDesktopPlatform,
  isFocusedOnConversation,
  type PushClientPresence,
  type PushNotifyEvent,
} from "./routing.ts";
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
const DEFAULT_DEFERRED_DELAY_MS = 45_000;
const DEFAULT_SILENT_SYNC_DEBOUNCE_MS = 5_000;
const DEFAULT_SILENT_SYNC_MIN_INTERVAL_MS = 180_000;
const SILENT_SYNC_TTL_SECONDS = 300;
const MAX_RECENT_SILENT_CLEARS = 20;

interface PendingSilentSync {
  readonly conversations: Set<string>;
  /** The app icon's count changed with nothing read (`syncBadge`): the sync goes out even with nothing to clear. */
  badge?: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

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
  readonly #deferred: DeferredPushes;
  readonly #silentSyncDebounceMs: number;
  readonly #limits: PushLimits;
  readonly #deliveredAlerts = new Map<string, Set<string>>();
  readonly #pendingSilentSync = new Map<string, PendingSilentSync>();
  readonly #recentSilentClears = new Map<string, Set<string>>();
  #blockedTasks: (userId: string) => number = () => 0;

  constructor(options: {
    readonly home: GookoHome;
    readonly store: Store;
    readonly serverVault: EnvelopeVault;
    readonly presence: PushClientPresence;
    readonly transport?: PushTransport;
    readonly now?: () => number;
    readonly disabled?: boolean;
    readonly deferredDelayMs?: number;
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
    this.#deferred = new DeferredPushes(
      Math.max(0, options.deferredDelayMs ?? DEFAULT_DEFERRED_DELAY_MS),
      (event) => this.#due(event),
      (event, why) => void this.#flushDeferredEvent(event, why),
      { persistence: this.#store.push, now: this.#now, restartGraceMs: options.restartGraceMs },
    );
    if (!this.#disabledByEnv) this.#deferred.restore();
    this.#silentSyncDebounceMs = Math.max(0, options.silentSyncDebounceMs ?? DEFAULT_SILENT_SYNC_DEBOUNCE_MS);
    this.#limits = new PushLimits(Math.max(0, options.silentSyncMinIntervalMs ?? DEFAULT_SILENT_SYNC_MIN_INTERVAL_MS));
    this.#transport =
      options.transport ??
      new DirectApnsTransport({
        getCredentials: () => this.#directCredentials(),
        getProxyUrl: () => hostProxy(this.#home),
        now: this.#now,
      });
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
      );
    }
    const env: ApnsEnvironment = params.environment === "sandbox" ? "sandbox" : "production";
    const rawToken = typeof params.token === "string" ? params.token.trim().replace(/\s+/g, "") : "";
    if (!APNS_HEX_TOKEN_RE.test(rawToken)) {
      throw clientError("Invalid APNs device token", "无效的 APNs 设备令牌");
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
      throw clientError("Invalid APNs topic", "无效的 APNs topic");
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
      throw clientError("APNs topic is not configured on this server", "服务端尚未配置 APNs topic");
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
    this.#deliveredAlerts.delete(deviceId);
    this.#recentSilentClears.delete(deviceId);
    this.#limits.forget(deviceId);
    const pending = this.#pendingSilentSync.get(deviceId);
    if (pending?.timer) clearTimeout(pending.timer);
    this.#pendingSilentSync.delete(deviceId);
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

  /** Removes all push registrations and sealed push secrets for a disabled/removed user. */
  cleanupUser(userId: string): void {
    this.#deferred.drop(userId);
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

  /** Routes an event by presence (desktop first, the phone once no desktop has it); quiet hours only make it silent. */
  async notify(newer: PushNotifyEvent): Promise<number> {
    // A smoke-test server (GOOKO_SMOKE): no notification of any kind.
    if (this.#disabledByEnv) return 0;
    // Replacing an emergency still waiting in its conversation: newer words, as loud.
    const waiting = newer.timeSensitive ? undefined : this.#deferred.timeSensitive(newer.userId, newer.conversationId);
    const event = waiting ? { ...newer, timeSensitive: waiting } : newer;
    const person = loadPersonSettings(this.#home, event.userId);
    if (event.conversationKind === "session" && event.kind === "ask_user" && person.push.sessionAskUser === false) return 0;
    const devices = this.#presence.devicesForUser(event.userId);
    const level = this.#level(event, person);
    // The desktop apps first: they need no APNs, and each has its own switch (reported as `canNotify`). Quiet hours
    // change how loud a notification is, on every device alike, never where it goes.
    const desktops = desktopNotifyTargets(devices, event);
    if (desktops.length > 0) {
      // The same preview a phone shows: never the whole reply over the socket and into the system's notification.
      const words = notificationWords(event.title, event.body);
      const loudness = level === "passive" ? { quiet: true } : level === "time-sensitive" ? { timeSensitive: true } : {};
      const notification = { conversationId: event.conversationId, ...words, kind: event.kind, ...loudness };
      for (const deviceId of desktops) this.#presence.notifyDesktop?.(deviceId, notification);
    }
    const seen = `devices: ${describeDevices(devices, event.conversationId)}; desktop notified: ${desktops.length}${level === "passive" ? " (quiet hours)" : ""}`;
    if (!this.hasDirectApns()) return 0;
    if (person.push.enabled === false) {
      this.#logEvent(event, `phone off; ${seen}`);
      return 0;
    }

    const route = evaluatePushRoute(devices, event, Boolean(person.push.alwaysPushToPhone));
    if (route === "defer") {
      this.#logEvent(event, `phone waits ${Math.round(this.#deferred.delayMs / 1000)}s; ${seen}`);
      // Held past the wait only where a desktop has it in sight: shown there, or Gooko in front. Otherwise (an iPhone
      // looking at it, the turn's own device muted) the phone has it after the wait if it is still unread.
      // An emergency waits only for whoever is looking at it, never for a desktop.
      const desktopHasIt = desktops.length > 0 || devices.some((d) => isDesktopPlatform(d.platform) && d.state === "focused");
      const phoneWatching = devices.some((d) => d.platform === "ios" && isFocusedOnConversation(d, event.conversationId));
      this.#deferred.add(event, desktopHasIt && !phoneWatching && !event.timeSensitive);
      return 0;
    }

    this.#deferred.cancel(event.userId, event.conversationId);
    const sent = await this.#dispatchToUser(event, level);
    this.#logEvent(event, `phone now: sent ${sent}; ${seen}`);
    return sent;
  }

  /** How loud: an emergency is loud at any hour; anything else is silent in the person's quiet hours. */
  #level(event: PushNotifyEvent, person: Pick<PersonSettings, "quietHours">): AlertLevel {
    if (event.timeSensitive) return "time-sensitive";
    return isInQuietHours(person.quietHours, this.#now(), personTimeZone(this.#store, event.userId)) ? "passive" : "active";
  }

  #logEvent(event: PushNotifyEvent, text: string): void {
    const level = event.timeSensitive ? ` time-sensitive (${event.timeSensitive})` : "";
    this.#log(`${new Date(this.#now()).toISOString()} push ${event.conversationId} ${event.kind}${level}: ${text}`);
  }

  /** The wait is over: still unread with the person at a desktop, it waits there (Slack's "when I'm not active on desktop"). */
  #due(event: PushNotifyEvent): "send" | "hold" {
    if (this.#isConversationReadOrArchived(event.conversationId) || !desktopInUse(this.#presence.devicesForUser(event.userId))) return "send";
    this.#logEvent(event, "phone holds: still unread, a desktop is in use");
    return "hold";
  }

  /** Cancels any pending deferred push and schedules a debounced silent push to clear already-delivered iOS alerts. */
  onConversationRead(userId: string, conversationId: string, readerDeviceId?: string): void {
    this.#deferred.cancel(userId, conversationId);
    if (this.#disabledByEnv || !this.hasDirectApns()) return;
    const targets = this.#store.push.activeForUser(userId);
    for (const row of targets) {
      const delivered = this.#deliveredAlerts.get(row.deviceId);
      const wasDelivered = delivered?.delete(conversationId) ?? false;
      if (readerDeviceId && row.deviceId === readerDeviceId) {
        this.#removePendingSilentClear(row.deviceId, conversationId);
        continue;
      }
      if (!wasDelivered) continue;
      this.#queueSilentClear(row.deviceId, userId, conversationId);
    }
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
    for (const row of this.#store.push.activeForUser(userId)) this.#queueSilentClear(row.deviceId, userId, undefined);
  }

  /**
   * Presence changed for the person (a state frame, a device gone, the host Mac's activity: src/server.ts); without one,
   * everyone with pushes held. Once none of their desktops is in use, what was held for one goes to the phone.
   */
  onPresenceChanged(userId?: string): void {
    for (const id of userId === undefined ? this.#deferred.users() : [userId]) {
      if (!desktopInUse(this.#presence.devicesForUser(id))) this.#deferred.release(id, "no desktop in use");
    }
  }

  async #flushDeferredEvent(event: PushNotifyEvent, why: string): Promise<number> {
    if (this.#disabledByEnv || !this.hasDirectApns()) return 0;
    // Unread-state interceptor is the single source of truth: if read or archived while waiting, skip.
    if (this.#isConversationReadOrArchived(event.conversationId)) {
      this.#logEvent(event, `phone skipped ${why}: read`);
      return 0;
    }
    const person = loadPersonSettings(this.#home, event.userId);
    if (person.push.enabled === false) return 0;
    if (event.conversationKind === "session" && event.kind === "ask_user" && person.push.sessionAskUser === false) return 0;
    const sent = await this.#dispatchToUser(event, this.#level(event, person));
    this.#logEvent(event, `phone ${why}: sent ${sent}`);
    return sent;
  }

  #isConversationReadOrArchived(conversationId: string): boolean {
    const conv = this.#store.conversation(conversationId);
    return !conv || conv.status === "archived" || !conv.unread;
  }

  async #dispatchToUser(event: PushNotifyEvent, level: AlertLevel): Promise<number> {
    const targets = this.#store.push.activeForUser(event.userId);
    if (targets.length === 0) return 0;

    const badge = this.#unreadBadge(event.userId);
    const results = await Promise.allSettled(targets.map((row) => this.#sendToDevice(row, event, badge, level)));
    return results.filter((r) => r.status === "fulfilled" && r.value).length;
  }

  #removePendingSilentClear(deviceId: string, conversationId: string): void {
    const pending = this.#pendingSilentSync.get(deviceId);
    if (!pending) return;
    pending.conversations.delete(conversationId);
    if (pending.conversations.size === 0 && !pending.badge) {
      if (pending.timer) clearTimeout(pending.timer);
      this.#pendingSilentSync.delete(deviceId);
    }
  }

  #noteAlertDelivered(deviceId: string, conversationId: string): void {
    // A fresh unread alert supersedes any pending or recent silent-clear for this conversation.
    this.#removePendingSilentClear(deviceId, conversationId);
    this.#recentSilentClears.get(deviceId)?.delete(conversationId);
    let set = this.#deliveredAlerts.get(deviceId);
    if (!set) {
      set = new Set();
      this.#deliveredAlerts.set(deviceId, set);
    }
    set.delete(conversationId);
    if (set.size >= 50) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    set.add(conversationId);
  }

  /** `conversationId` undefined: nothing to clear, the sync carries the app icon's new count (`syncBadge`). */
  #queueSilentClear(deviceId: string, userId: string, conversationId: string | undefined, delayMs = this.#silentSyncDebounceMs): void {
    let entry = this.#pendingSilentSync.get(deviceId);
    if (!entry) {
      entry = { conversations: new Set() };
      this.#pendingSilentSync.set(deviceId, entry);
    }
    if (conversationId === undefined) entry.badge = true;
    else entry.conversations.add(conversationId);
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(
      () => {
        const pending = this.#pendingSilentSync.get(deviceId);
        if (!pending) return;
        this.#pendingSilentSync.delete(deviceId);
        void this.#sendSilentSync(deviceId, userId, [...pending.conversations], pending.badge === true);
      },
      Math.max(0, delayMs),
    );
    entry.timer.unref?.();
  }

  /** `badge`: the app icon's count changed, so the sync goes out even when nothing is left to clear. */
  async #sendSilentSync(deviceId: string, userId: string, clearConversationIds: readonly string[], badge = false): Promise<void> {
    if ((clearConversationIds.length === 0 && !badge) || this.#disabledByEnv || !this.hasDirectApns()) return;
    // Drop conversations that received a fresh unread message while waiting in the debounce/cooldown queue.
    const stillRead = clearConversationIds.filter((id) => this.#isConversationReadOrArchived(id));
    if (stillRead.length === 0 && !badge) return;

    const row = this.#store.push.activeForUser(userId).find((r) => r.deviceId === deviceId);
    if (!row) return;
    const now = this.#now();
    if (row.backoffUntil !== null && now < row.backoffUntil) return;

    const gate = this.#limits.silentSyncGate(deviceId, now);
    if (!gate.allowed) {
      if (gate.retryInMs !== undefined) {
        for (const id of stillRead) this.#queueSilentClear(deviceId, userId, id, gate.retryInMs);
        if (badge) this.#queueSilentClear(deviceId, userId, undefined, gate.retryInMs);
      }
      return;
    }

    let keyB64: string | undefined;
    let deviceToken: string | undefined;
    try {
      keyB64 = this.#serverVault.get(pushKeySecret(deviceId));
      deviceToken = this.#serverVault.get(pushTokenSecret(deviceId));
    } catch {
      return;
    }
    if (!keyB64 || !deviceToken) return;

    // Keep a rolling set of still-read conversation IDs so APNs collapseId coalescing never drops an earlier clear.
    let recent = this.#recentSilentClears.get(deviceId);
    if (!recent) {
      recent = new Set();
      this.#recentSilentClears.set(deviceId, recent);
    }
    for (const id of [...recent]) {
      if (!this.#isConversationReadOrArchived(id)) recent.delete(id);
    }
    for (const id of stillRead) {
      recent.delete(id);
      recent.add(id);
    }
    while (recent.size > MAX_RECENT_SILENT_CLEARS) {
      const oldest = recent.values().next().value;
      if (oldest === undefined) break;
      recent.delete(oldest);
    }

    const pushKey = Buffer.from(keyB64, "base64");
    let built: ReturnType<typeof buildEncryptedSilentSyncEnvelope>;
    try {
      built = buildEncryptedSilentSyncEnvelope({
        key: pushKey,
        deviceId,
        kv: row.keyVersion,
        clearConversationIds: [...recent],
        badge: this.#unreadBadge(userId),
        sentAt: now,
      });
    } catch {
      return;
    } finally {
      pushKey.fill(0);
    }

    this.#limits.recordSilentSyncSent(deviceId, now);
    const res = await this.#transport.send({
      environment: row.environment,
      deviceToken,
      topic: row.topic,
      collapseId: built.collapseId,
      payloadJson: built.json,
      expirationEpochSec: Math.floor(now / 1000) + SILENT_SYNC_TTL_SECONDS,
      pushType: "background",
      priority: "5",
    });
    if (!res.ok) {
      if (res.permanent === "unregistered") {
        this.unregister(deviceId);
      } else if (res.permanent === "bad_token") {
        this.#store.push.disable(deviceId, res.reason, this.#now());
      }
    }
  }

  /** Sends a test encrypted notification to one device (or all active devices of the user). */
  async sendTest(userId: string, deviceId?: string): Promise<{ readonly sent: number; readonly errors: readonly string[] }> {
    if (!this.hasDirectApns()) {
      throw clientError("Direct APNs is not configured on this server", "服务端尚未配置直连 APNs");
    }
    const all = this.#store.push.activeForUser(userId);
    const targets = deviceId ? all.filter((r) => r.deviceId === deviceId) : all;
    if (targets.length === 0) {
      throw clientError("No active iOS push registration found for this account", "当前账号没有已注册的 iOS 推送设备");
    }
    const now = this.#now();
    const allowed = targets.filter((row) => this.#limits.allowBurst(row.deviceId, now));
    if (allowed.length === 0) {
      throw clientError("Too many test notifications sent recently; try again in a minute", "测试通知发送过于频繁，请稍后再试");
    }
    const mainConv = this.#store.listActiveConversations().find((c) => c.userId === userId && c.kind === "main");
    const badge = this.#unreadBadge(userId);
    const testBody = say(clientUiLanguage(this.#store, userId), "Encrypted push notifications are working.", "端到端加密推送工作正常");
    const errors: string[] = [];
    let sent = 0;
    const dispatched = await Promise.all(
      allowed.map(async (row) => ({
        row,
        result: await this.#dispatchOne(
          row,
          {
            userId,
            conversationId: mainConv?.id ?? "main",
            conversationKind: "main",
            senderId: "main",
            title: "Gooko",
            body: testBody,
            kind: "reply",
          },
          badge,
          true,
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
   * The app icon's count, the same number the desktop's Dock and the iPhone work out themselves: the person's Gooko and
   * assistants with something unread (not archived), plus their tasks stopped on them. A session's unread reply is its
   * task's news and does not count by itself.
   */
  #unreadBadge(userId: string): number {
    const chats = this.#store.listActiveConversations().filter((c) => c.userId === userId && (c.kind === "main" || c.kind === "assistant") && c.unread).length;
    return chats + this.#blockedTasks(userId);
  }

  async #sendToDevice(row: PushRegistrationRow, event: PushNotifyEvent, badge: number, level: AlertLevel): Promise<boolean> {
    const now = this.#now();
    if (row.backoffUntil !== null && now < row.backoffUntil) return false;
    if (!this.#limits.allowBurst(row.deviceId, now)) return false;
    const res = await this.#dispatchOne(row, event, badge, false, level);
    return res.ok;
  }

  async #dispatchOne(row: PushRegistrationRow, event: PushNotifyEvent, badge: number, isTest: boolean, level: AlertLevel): Promise<PushSendResult> {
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
        payload: {
          title: event.title,
          body: event.body,
          conversationId: event.conversationId,
          senderId: event.senderId,
          kind: event.kind,
        },
        badge,
        level,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`${new Date().toISOString()} push envelope error: ${reason}`);
      return { ok: false, permanent: "drop", status: 0, reason };
    } finally {
      pushKey.fill(0);
    }

    const wasUnreadAtStart = !isTest && !this.#isConversationReadOrArchived(event.conversationId);
    let last: PushSendResult = { ok: false, permanent: false, status: 0, reason: "not attempted" };
    for (let attempt = 0; attempt <= MAX_RETRY_ATTEMPTS; attempt += 1) {
      if (attempt > 0 && wasUnreadAtStart && this.#isConversationReadOrArchived(event.conversationId)) {
        return { ok: false, permanent: false, status: 0, reason: "read before retry" };
      }
      last = await this.#transport.send({
        environment: row.environment,
        deviceToken,
        topic: row.topic,
        collapseId: built.collapseId,
        payloadJson: built.json,
        expirationEpochSec: Math.floor(this.#now() / 1000) + 86_400,
        ...(level === "passive" ? { priority: "5" as const } : {}),
      });
      if (last.ok) {
        this.#store.push.recordSuccess(row.deviceId, this.#now());
        if (!isTest) {
          if (wasUnreadAtStart && this.#isConversationReadOrArchived(event.conversationId)) {
            // Conversation was read while APNs HTTP/2 request was in flight: queue silent clear right away.
            this.#queueSilentClear(row.deviceId, event.userId, event.conversationId);
          } else {
            this.#noteAlertDelivered(row.deviceId, event.conversationId);
          }
        }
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
    const backoffMs = last.ok ? 0 : (retryAfter ?? Math.min(30 * 60_000, 30_000 * 2 ** Math.min(row.consecutiveFailures, 6)));
    this.#store.push.recordFailure(row.deviceId, last.ok ? "" : last.reason, this.#now() + backoffMs, this.#now());
    return last;
  }

  close(): void {
    this.#deferred.close();
    for (const entry of this.#pendingSilentSync.values()) if (entry.timer) clearTimeout(entry.timer);
    this.#pendingSilentSync.clear();
    this.#recentSilentClears.clear();
    this.#transport.close();
  }
}
