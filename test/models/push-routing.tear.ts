// Tear model B: push notices across presence, restarts, APNs outages and subjects, quiet hours, and time-sensitive caps.
// Drives real PushService, routing.ts, the notice ledger, takeJudgedTimeSensitive, SQLite Store, and EnvelopeVault
// (memoryKeyStore). Its liveness check: an unread notice reaches the phone once nobody is at a desktop and the timers
// have run, whatever happened before.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";
import { gookoHome, prepareHome } from "../../src/home.ts";
import type { ClientPresenceState, DevicePlatform } from "../../src/protocol.ts";
import type { PushDispatchMessage, PushTransport } from "../../src/push/apns.ts";
import { decryptPushPayload, decryptPushSyncPayload } from "../../src/push/crypto.ts";
import type { TimeSensitiveSource } from "../../src/push/routing.ts";
import { type ClientPresenceSnapshot, PushService } from "../../src/push/service.ts";
import { JUDGED_DAILY_LIMIT, takeJudgedTimeSensitive } from "../../src/push/time-sensitive.ts";
import { savePersonSettings } from "../../src/settings.ts";
import { Store } from "../../src/store.ts";
import { VaultKey } from "../../src/vault/envelope.ts";
import { memoryKeyStore } from "../../src/vault/master-key.ts";
import { SecretVaults } from "../../src/vault/vaults.ts";

export const BUG = "drop-deferred-on-restart";
const CONV = "c-main";
/** The service's reconnect grace after a restart (src/push/ledger.ts): the phone is not told before it is over, so
 * desktops that are still reconnecting do not set off a storm. */
const RESTART_GRACE_MS = 20_000;
/** How long the phone waits for a read from someone looking at the conversation. */
const ACK_WAIT_MS = 45_000;
/** How long APNs is down after `apns_down`, and what it asks to wait (Retry-After) on each failure. */
const APNS_DOWN_MS = 60_000;
const RETRY_AFTER_MS = 5_000;
/** Once APNs is back, the longest a failed phone stays in backoff: the request's own retries, then the Retry-After. */
const BACKOFF_TAIL_MS = 3 * RETRY_AFTER_MS + 1_000;

const TEST_EC_PEM = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const TEST_PUSH_KEY = randomBytes(32);
const TEST_PUSH_KEY_B64 = TEST_PUSH_KEY.toString("base64");
const TEST_APNS_TOKEN = "a".repeat(64);

export type Act =
  | { op: "set_presence"; device: "mac" | "ios"; state: ClientPresenceState; focusedConv: string | null; canNotify: boolean }
  | { op: "disconnect_mac" }
  | { op: "notify"; timeSensitive?: TimeSensitiveSource; initiator?: DevicePlatform; subject?: string; covers?: readonly string[] }
  | { op: "apns_down" }
  | { op: "request_judged" }
  | { op: "mark_read"; reader: "mac" | "ios" }
  | { op: "advance"; ms: number }
  | { op: "restart_service" };

interface DeliveredRecord {
  readonly pushType: "alert" | "background";
  readonly conversationId?: string;
  readonly interruptionLevel?: string;
  readonly clearConversationIds?: readonly string[];
  readonly unreadAtSend: boolean;
}

interface Snap {
  readonly unread: boolean;
  readonly desktopInUse: boolean;
  readonly alerts: readonly DeliveredRecord[];
  readonly silentSyncs: readonly DeliveredRecord[];
  readonly desktopNotifies: number;
  readonly nowMs: number;
  readonly day: string;
}

interface RefState {
  judgedGrantedByDay: Record<string, number>;
  alertsBeforeLastAction: number;
  /** Until when (virtual ms) the last restart's grace runs. */
  restartGraceUntil?: number;
  /** Until when APNs is down, and how many alerts there were when it went down. */
  apnsDownUntil?: number;
  /** The notice as the reference sees it: its revision, its subjects with the revision each came in, its emergency. */
  rev: number;
  subjects: Record<string, number>;
  urgentRev?: number;
  /** The subjects of the notices read since the service started, each with whether it carried an emergency. */
  seen: Record<string, boolean>;
  /** Something new was raised then and has not reached the phone yet: the alerts there were before it. */
  pendingSince?: number;
  alertsAtPending: number;
  /** The alerts there were when the latest emergency was raised. */
  urgentAt?: number;
  lastOp?: Act["op"];
}

class PushModelApp {
  readonly dir: string;
  readonly home: ReturnType<typeof gookoHome>;
  readonly store: Store;
  readonly vaults: SecretVaults;
  readonly ownerId: string;
  readonly iosDeviceId: string;
  readonly bug: string | undefined;

  presenceMap = new Map<string, ClientPresenceSnapshot>();
  alerts: DeliveredRecord[] = [];
  silentSyncs: DeliveredRecord[] = [];
  desktopNotifies = 0;
  service!: PushService;
  apnsDownUntil = 0;

  constructor(bug?: string) {
    this.bug = bug;
    this.dir = mkdtempSync(join(tmpdir(), "gooko-tear-push-"));
    this.home = gookoHome({ GOOKO_HOME: this.dir });
    prepareHome(this.home);
    this.store = new Store(join(this.home.root, "server", "app.sqlite"));
    this.ownerId = this.store.accounts.owner().id;
    this.store.upsertConversation({
      id: CONV,
      kind: "main",
      cwd: this.dir,
      title: "Gooko",
      userId: this.ownerId,
      ownerConversation: CONV,
    });
    savePersonSettings(this.home, this.ownerId, {
      aiTimeSensitive: true,
      push: { enabled: true, alwaysPushToPhone: false, sessionAskUser: true },
    });

    const vaultKey = new VaultKey(this.home.root, memoryKeyStore());
    this.vaults = new SecretVaults(this.home, this.store, vaultKey);
    const { device } = this.store.registerDevice("iPhone");
    this.iosDeviceId = device.id;

    this.#createService();
    this.service.configureDirectApns({
      keyId: "ABCDE12345",
      teamId: "TEAM123456",
      defaultTopic: "com.example.gooko",
      privateKeyPem: TEST_EC_PEM,
    });
    this.service.register(this.iosDeviceId, this.ownerId, {
      mode: "direct",
      environment: "sandbox",
      token: TEST_APNS_TOKEN,
      pushKeyBase64: TEST_PUSH_KEY_B64,
      keyVersion: 1,
    });

    // Start with Mac desktop focused on Home (in use, not viewing CONV) and iOS away.
    this.setPresence("mac", "focused", null, true);
    this.setPresence("ios", "away", null, true);
  }

  #createService(): void {
    const transport: PushTransport = {
      send: async (msg: PushDispatchMessage) => {
        if (Date.now() < this.apnsDownUntil) {
          return { ok: false, permanent: false, status: 503, reason: "ServiceUnavailable", retryAfterMs: RETRY_AFTER_MS };
        }
        const parsed = JSON.parse(msg.payloadJson) as { aps?: { "interruption-level"?: string }; enc?: string; sync?: string; kv?: number };
        const unreadNow = Boolean(this.store.conversation(CONV)?.unread);
        if (msg.pushType === "background" && parsed.sync) {
          const dec = decryptPushSyncPayload(TEST_PUSH_KEY, this.iosDeviceId, parsed.kv ?? 1, parsed.sync);
          this.silentSyncs.push({ pushType: "background", clearConversationIds: dec.clearConversationIds, unreadAtSend: unreadNow });
        } else if (parsed.enc) {
          const dec = decryptPushPayload(TEST_PUSH_KEY, this.iosDeviceId, parsed.kv ?? 1, parsed.enc);
          this.alerts.push({
            pushType: "alert",
            conversationId: dec.conversationId,
            interruptionLevel: parsed.aps?.["interruption-level"] ?? "active",
            unreadAtSend: unreadNow,
          });
        }
        return { ok: true, status: 200 };
      },
      close: () => undefined,
    };
    this.service = new PushService({
      home: this.home,
      store: this.store,
      serverVault: this.vaults.server(),
      presence: {
        devicesForUser: (uid) => (uid === this.ownerId ? [...this.presenceMap.values()] : []),
        notifyDesktop: () => {
          this.desktopNotifies += 1;
        },
      },
      transport,
      now: () => Date.now(),
      disabled: false,
      ackWaitMs: ACK_WAIT_MS,
      restartGraceMs: RESTART_GRACE_MS,
      silentSyncDebounceMs: 5_000,
      silentSyncMinIntervalMs: 180_000,
      log: () => undefined,
    });
  }

  setPresence(device: "mac" | "ios", state: ClientPresenceState, focusedConv: string | null, canNotify: boolean): void {
    const id = device === "mac" ? "dev-mac" : this.iosDeviceId;
    this.presenceMap.set(id, {
      deviceId: id,
      platform: device === "mac" ? "macos" : "ios",
      state,
      conversationId: state === "focused" ? focusedConv : null,
      canNotify,
    });
    this.service.onPresenceChanged(this.ownerId);
  }

  disconnectMac(): void {
    this.presenceMap.delete("dev-mac");
    this.service.onPresenceChanged(this.ownerId);
  }

  async notify(a: Extract<Act, { op: "notify" }>): Promise<number> {
    this.store.setUnread(CONV, true);
    return await this.service.notify({
      userId: this.ownerId,
      conversationId: CONV,
      conversationKind: "main",
      senderId: "main",
      title: "Gooko",
      body: "New reply",
      kind: a.subject?.startsWith("ask:") ? "ask_user" : "reply",
      ...(a.initiator ? { initiatorPlatform: a.initiator } : {}),
      ...(a.timeSensitive ? { timeSensitive: a.timeSensitive } : {}),
      ...(a.subject ? { subject: a.subject } : {}),
      ...(a.covers ? { covers: a.covers } : {}),
    });
  }

  requestJudged(): { readonly granted: boolean; readonly day: string } {
    const now = Date.now();
    const day = new Date(now).toLocaleDateString("en-CA");
    const res = takeJudgedTimeSensitive(this.home, this.store, this.ownerId, now);
    return { granted: res.granted, day };
  }

  markRead(reader: "mac" | "ios"): void {
    this.store.setUnread(CONV, false);
    this.service.onConversationRead(this.ownerId, CONV, reader === "mac" ? "dev-mac" : this.iosDeviceId);
  }

  restartService(): void {
    this.service.close();
    if (this.bug === BUG) {
      // Planted bug: drop the stored notices on restart, as pushes kept in memory once were.
      this.store.push.deleteNoticesForUser(this.ownerId);
    }
    this.#createService();
  }

  isDesktopInUse(): boolean {
    const mac = this.presenceMap.get("dev-mac");
    return Boolean(mac && (mac.state === "focused" || (mac.state === "present" && mac.canNotify)));
  }

  snapshot(): Snap {
    const now = Date.now();
    return {
      unread: Boolean(this.store.conversation(CONV)?.unread),
      desktopInUse: this.isDesktopInUse(),
      alerts: [...this.alerts],
      silentSyncs: [...this.silentSyncs],
      desktopNotifies: this.desktopNotifies,
      nowMs: now,
      day: new Date(now).toLocaleDateString("en-CA"),
    };
  }

  close(): void {
    this.service.close();
    this.vaults.dispose();
    this.store.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

const pushHost = host<PushModelApp, Act, unknown, Snap>({
  clock: "virtual",
  open: (ctx) => new PushModelApp(ctx.bug),
  async act(app, a) {
    switch (a.op) {
      case "set_presence":
        app.setPresence(a.device, a.state, a.focusedConv, a.canNotify);
        return { ok: true };
      case "disconnect_mac":
        app.disconnectMac();
        return { ok: true };
      case "notify": {
        // With APNs down the request's own retries wait on the virtual clock: the reply cannot say how many went.
        const sent = app.notify(a);
        if (Date.now() < app.apnsDownUntil) {
          void sent.catch(() => undefined);
          return { sent: undefined };
        }
        return { sent: await sent };
      }
      case "apns_down":
        app.apnsDownUntil = Date.now() + APNS_DOWN_MS;
        return { downUntil: app.apnsDownUntil };
      case "request_judged":
        return app.requestJudged();
      case "mark_read":
        app.markRead(a.reader);
        return { ok: true };
      case "advance":
        return { nowMs: Date.now() };
      case "restart_service":
        app.restartService();
        return { restarted: true, nowMs: Date.now() };
    }
  },
  observe: (app) => app.snapshot(),
  close: (app) => app.close(),
});

/** What the service's `raise` makes of the event, by the plan's rule (D6): whether it is new. */
function raisesNew(state: RefState, a: Extract<Act, { op: "notify" }>): boolean {
  // Known from the notice, or from one read before it: whether it carried an emergency.
  const knows = (subject: string): boolean | undefined => {
    const rev = state.subjects[subject];
    if (rev !== undefined) return state.urgentRev !== undefined && state.urgentRev >= rev;
    return state.seen[subject];
  };
  const known = a.subject !== undefined ? [knows(a.subject)] : [];
  const covers = (a.covers ?? []).map(knows);
  const told = [...known, ...(covers.every((urgent) => urgent !== undefined) ? covers : [])].filter((urgent) => urgent !== undefined);
  if (told.length > 0 && (!a.timeSensitive || told.includes(true))) return false;
  state.rev += 1;
  if (a.subject) state.subjects[a.subject] = state.rev;
  if (a.timeSensitive) state.urgentRev = state.rev;
  return true;
}

export default test<Act, RefState, { push: typeof pushHost }>({
  id: "push-routing",
  description: "push notices across presence, restarts, APNs outages and subjects; read cancellation; time-sensitive caps",
  maxSteps: 10,
  bug: BUG,
  hosts: { push: pushHost },
  state: () => ({ judgedGrantedByDay: {}, alertsBeforeLastAction: 0, rev: 0, subjects: {}, seen: {}, alertsAtPending: 0 }),

  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "notify" }, 4),
      choice<Act>({ op: "notify", timeSensitive: "agreed" }, 2),
      choice<Act>({ op: "notify", subject: "ask:a" }, 2),
      choice<Act>({ op: "notify", subject: "turn:1", covers: ["ask:a"] }, 1),
      choice<Act>({ op: "notify", subject: "turn:2", covers: ["ask:a"], timeSensitive: "judged" }, 1),
      choice<Act>({ op: "request_judged" }, 2),
      choice<Act>({ op: "set_presence", device: "mac", state: "focused", focusedConv: null, canNotify: true }, 2),
      choice<Act>({ op: "set_presence", device: "mac", state: "away", focusedConv: null, canNotify: true }, 2),
      choice<Act>({ op: "disconnect_mac" }, 2),
      choice<Act>({ op: "mark_read", reader: "mac" }, 2),
      choice<Act>({ op: "apns_down" }, 1),
      choice<Act>({ op: "advance", ms: 46_000 }, 2),
      choice<Act>({ op: "advance", ms: 24 * 3600_000 }, 1),
      choice<Act>({ op: "restart_service" }, 2),
    ];
  },

  act(w, a) {
    w.state.alertsBeforeLastAction = w.snapshots.push.alerts.length;
    w.state.lastOp = a.op;
    if (a.op === "mark_read") {
      // What was read is still nothing new (src/push/routing.ts `remember`), until the service starts again.
      const urgentRev = w.state.urgentRev;
      for (const [subject, rev] of Object.entries(w.state.subjects)) {
        w.state.seen[subject] = w.state.seen[subject] === true || (urgentRev !== undefined && urgentRev >= rev);
      }
      w.state.rev = 0;
      w.state.subjects = {};
      delete w.state.urgentRev;
      delete w.state.pendingSince;
      delete w.state.urgentAt;
    }
    if (a.op === "advance") {
      w.env.advance(a.ms);
      return;
    }
    w.hosts.push.send(a);
  },

  reply(w, sent, reply) {
    const a = sent.action;
    const snap = w.snapshots.push;
    if (a.op === "notify") {
      const r = reply as { sent?: number };
      const before = w.state.alertsBeforeLastAction;
      // An emergency raised earlier whose loud alert has not reached the phone yet: the notice is still urgent.
      const urgentBefore = w.state.urgentAt !== undefined && !snap.alerts.slice(w.state.urgentAt, before).some((x) => x.interruptionLevel === "time-sensitive");
      const isNew = raisesNew(w.state, a);
      if (!isNew && r.sent !== undefined) expect(r.sent, "told-once").toEqual(0);
      if (isNew) {
        const delivered = w.state.pendingSince !== undefined && before > w.state.alertsAtPending;
        if (w.state.pendingSince === undefined || delivered) w.state.alertsAtPending = before;
        w.state.pendingSince = snap.nowMs;
      }
      if (isNew && a.timeSensitive) w.state.urgentAt = before;
      const inGrace = w.state.restartGraceUntil !== undefined && snap.nowMs < w.state.restartGraceUntil;
      const apnsTrouble = w.state.apnsDownUntil !== undefined && snap.nowMs < w.state.apnsDownUntil + BACKOFF_TAIL_MS;
      if (r.sent === undefined) {
        // APNs is down: the loop tries again after it (the liveness check below).
      } else if (isNew && a.timeSensitive && !inGrace && !apnsTrouble) {
        // Emergency never waits for desktop when nobody is looking at CONV.
        expect(r.sent, "time-sensitive-immediate").toEqual(1);
      } else if (isNew && !a.timeSensitive && !urgentBefore && snap.desktopInUse) {
        // Normal push while desktop is in use must be held (not sent immediately).
        expect(r.sent, "desktop-in-use-defers-normal-push").toEqual(0);
      }
    }
    if (a.op === "restart_service") {
      w.state.seen = {};
      w.state.restartGraceUntil = (reply as { nowMs: number }).nowMs + RESTART_GRACE_MS;
    }
    if (a.op === "apns_down") {
      w.state.apnsDownUntil = (reply as { downUntil: number }).downUntil;
    }
    if (a.op === "request_judged") {
      const r = reply as { granted: boolean; day: string };
      const count = w.state.judgedGrantedByDay[r.day] ?? 0;
      if (count >= JUDGED_DAILY_LIMIT) {
        expect(r.granted, "judged-daily-cap").toEqual(false);
      } else {
        expect(r.granted, "judged-granted-under-cap").toEqual(true);
        w.state.judgedGrantedByDay[r.day] = count + 1;
      }
    }
  },

  check(w) {
    const snap = w.snapshots.push;
    // 1. Never deliver an alert for a conversation that was already read at the moment of delivery.
    for (const alert of snap.alerts) {
      assert(alert.unreadAtSend, "no-push-for-read-conversation", "APNs alert was sent after conversation was marked read");
    }
    // 2. Liveness: an unread notice reaches the phone once nobody is at a desktop and the timers have run (the ack wait,
    //    a restart's grace, APNs's outage and the backoff after it), whatever happened before.
    const pendingSince = w.state.pendingSince;
    const timersRan =
      w.state.lastOp === "advance" &&
      pendingSince !== undefined &&
      snap.nowMs >= pendingSince + ACK_WAIT_MS &&
      snap.nowMs >= (w.state.restartGraceUntil ?? 0) &&
      snap.nowMs >= (w.state.apnsDownUntil ?? 0) + BACKOFF_TAIL_MS;
    if (timersRan && snap.unread && !snap.desktopInUse) {
      assert(
        snap.alerts.length > w.state.alertsAtPending,
        "unread-notice-reaches-phone",
        "an unread notice did not reach the phone once nobody was at a desktop (after a restart, an outage, a hold)",
      );
    }
    // 3. Judged daily cap invariant across restarts.
    for (const [day, count] of Object.entries(w.state.judgedGrantedByDay)) {
      assert(count <= JUDGED_DAILY_LIMIT, "judged-daily-cap-survives-restart", `granted ${count} judged alerts on ${day}`);
    }
  },
});
