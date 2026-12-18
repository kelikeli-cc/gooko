// Tear model B: Multi-device push routing, DeferredPushes persistence across restarts, quiet hours, and time-sensitive caps.
// Drives real PushService, routing.ts, DeferredPushes, takeJudgedTimeSensitive, SQLite Store, and EnvelopeVault (memoryKeyStore).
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
/** The service's reconnect grace after a restart (src/push/deferred.ts): presence changes inside it leave restored
 * pushes to their timer, so desktops that are still reconnecting do not set off a storm. */
const RESTART_GRACE_MS = 20_000;

const TEST_EC_PEM = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const TEST_PUSH_KEY = randomBytes(32);
const TEST_PUSH_KEY_B64 = TEST_PUSH_KEY.toString("base64");
const TEST_APNS_TOKEN = "a".repeat(64);

export type Act =
  | { op: "set_presence"; device: "mac" | "ios"; state: ClientPresenceState; focusedConv: string | null; canNotify: boolean }
  | { op: "disconnect_mac" }
  | { op: "notify"; timeSensitive?: TimeSensitiveSource; initiator?: DevicePlatform }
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
  /** Pending normal push that was deferred while desktop was in use, unread, and must reach phone once desktop leaves. */
  expectDeferredDelivery: boolean;
  alertsBeforeLastAction: number;
  /** Until when (virtual ms) the last restart's grace runs. */
  restartGraceUntil?: number;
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
      deferredDelayMs: 45_000,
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

  async notify(timeSensitive?: TimeSensitiveSource, initiator?: DevicePlatform): Promise<number> {
    this.store.setUnread(CONV, true);
    return await this.service.notify({
      userId: this.ownerId,
      conversationId: CONV,
      conversationKind: "main",
      senderId: "main",
      title: "Gooko",
      body: "New reply",
      kind: "reply",
      ...(initiator ? { initiatorPlatform: initiator } : {}),
      ...(timeSensitive ? { timeSensitive } : {}),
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
      // Planted bug: drop persisted deferred pushes on restart, mimicking the old in-memory behavior.
      this.store.push.deleteDeferredForUser(this.ownerId);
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
      case "notify":
        return { sent: await app.notify(a.timeSensitive, a.initiator) };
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

export default test<Act, RefState, { push: typeof pushHost }>({
  id: "push-routing",
  description: "multi-device push deferral, read cancellation, time-sensitive caps, and restart survival",
  maxSteps: 10,
  bug: BUG,
  hosts: { push: pushHost },
  state: () => ({ judgedGrantedByDay: {}, expectDeferredDelivery: false, alertsBeforeLastAction: 0 }),

  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "notify" }, 4),
      choice<Act>({ op: "notify", timeSensitive: "agreed" }, 2),
      choice<Act>({ op: "request_judged" }, 2),
      choice<Act>({ op: "set_presence", device: "mac", state: "focused", focusedConv: null, canNotify: true }, 2),
      choice<Act>({ op: "set_presence", device: "mac", state: "away", focusedConv: null, canNotify: true }, 2),
      choice<Act>({ op: "disconnect_mac" }, 2),
      choice<Act>({ op: "mark_read", reader: "mac" }, 2),
      choice<Act>({ op: "advance", ms: 46_000 }, 2),
      choice<Act>({ op: "advance", ms: 24 * 3600_000 }, 1),
      choice<Act>({ op: "restart_service" }, 2),
    ];
  },

  act(w, a) {
    w.state.alertsBeforeLastAction = w.snapshots.push.alerts.length;
    if (a.op === "mark_read") {
      w.state.expectDeferredDelivery = false;
    }
    if (a.op === "advance") {
      w.env.advance(a.ms);
      return;
    }
    w.hosts.push.send(a);
  },

  reply(w, sent, reply) {
    const a = sent.action;
    if (a.op === "notify") {
      const r = reply as { sent: number };
      if (a.timeSensitive && !w.apps.push.presenceMap.get("dev-mac")?.conversationId) {
        // Emergency never waits for desktop when nobody is looking at CONV.
        expect(r.sent, "time-sensitive-immediate").toEqual(1);
        w.state.expectDeferredDelivery = false;
      } else if (!a.timeSensitive && w.snapshots.push.desktopInUse) {
        // Normal push while desktop is in use must be deferred (not sent immediately).
        expect(r.sent, "desktop-in-use-defers-normal-push").toEqual(0);
        w.state.expectDeferredDelivery = true;
      } else if (r.sent > 0) {
        w.state.expectDeferredDelivery = false;
      }
    }
    if (a.op === "disconnect_mac" || (a.op === "set_presence" && a.device === "mac" && a.state === "away")) {
      if (w.snapshots.push.alerts.length > w.state.alertsBeforeLastAction) {
        w.state.expectDeferredDelivery = false;
      }
    }
    if (a.op === "restart_service") {
      w.state.restartGraceUntil = (reply as { nowMs: number }).nowMs + RESTART_GRACE_MS;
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
    // 2. If a normal push was deferred while desktop was in use and desktop has now left while unread, phone must receive it
    //    (after a service restart, once its grace window is over).
    const inRestartGrace = w.state.restartGraceUntil !== undefined && snap.nowMs < w.state.restartGraceUntil;
    if (w.state.expectDeferredDelivery && !snap.desktopInUse && snap.unread && !inRestartGrace) {
      assert(
        snap.alerts.length > w.state.alertsBeforeLastAction || snap.alerts.some((a) => a.unreadAtSend),
        "deferred-push-survives-restart",
        "deferred unread push was lost when desktop left (e.g. across service restart)",
      );
    }
    // 3. Judged daily cap invariant across restarts.
    for (const [day, count] of Object.entries(w.state.judgedGrantedByDay)) {
      assert(count <= JUDGED_DAILY_LIMIT, "judged-daily-cap-survives-restart", `granted ${count} judged alerts on ${day}`);
    }
  },
});
