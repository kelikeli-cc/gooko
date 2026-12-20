// A real PushService with APNs set up and one iPhone registered, for tests that follow a trigger to the wire: what each
// alert says and how loud it is, and what each silent sync clears, decrypted as the iPhone would.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import type { GookoHome } from "../src/home.ts";
import type { PushSendResult } from "../src/push/apns.ts";
import { decryptPushPayload, decryptPushSyncPayload, type EncryptedApnsPayload } from "../src/push/crypto.ts";
import { type ClientPresenceSnapshot, type PushNotifyEvent, PushService } from "../src/push/service.ts";
import type { Store } from "../src/store.ts";
import { VaultKey } from "../src/vault/envelope.ts";
import { memoryKeyStore } from "../src/vault/master-key.ts";
import { SecretVaults } from "../src/vault/vaults.ts";

export interface WireAlert {
  readonly conversationId: string;
  readonly body: string;
  readonly kind: string;
  readonly level: string;
}

export interface PhonePushOptions {
  readonly now?: () => number;
  readonly ackWaitMs?: number;
  readonly restartGraceMs?: number;
  readonly silentSyncDebounceMs?: number;
  /** The service's log lines (none kept by default). */
  readonly log?: (line: string) => void;
}

export function phonePush(home: GookoHome, store: Store, options: PhonePushOptions = {}) {
  const vaults = new SecretVaults(home, store, new VaultKey(home.root, memoryKeyStore()));
  const key = randomBytes(32);
  const { device } = store.registerDevice("iPhone");
  const alerts: WireAlert[] = [];
  /** The conversations each silent sync cleared. */
  const clears: (readonly string[])[] = [];
  const events: PushNotifyEvent[] = [];
  const state = { devices: [] as ClientPresenceSnapshot[], result: { ok: true, apnsId: "ok" } as PushSendResult, attempts: 0 };
  const make = () => {
    const service = new PushService({
      home,
      store,
      serverVault: vaults.server(),
      presence: { devicesForUser: () => state.devices },
      transport: {
        send: async (msg) => {
          if (msg.pushType === "background") {
            const envelope = JSON.parse(msg.payloadJson) as { kv: number; sync: string };
            clears.push(decryptPushSyncPayload(key, device.id, envelope.kv, envelope.sync).clearConversationIds);
            return { ok: true, apnsId: "sync" };
          }
          state.attempts += 1;
          if (!state.result.ok) return state.result;
          const envelope = JSON.parse(msg.payloadJson) as EncryptedApnsPayload;
          const plain = decryptPushPayload(key, device.id, envelope.kv, envelope.enc);
          alerts.push({ conversationId: plain.conversationId, body: plain.body, kind: plain.kind, level: envelope.aps["interruption-level"] ?? "active" });
          return state.result;
        },
        close: () => undefined,
      },
      disabled: false,
      log: () => undefined,
      silentSyncMinIntervalMs: 0,
      ...options,
    });
    // Every event a trigger hands the service is kept, as it was handed.
    const notify = service.notify.bind(service);
    service.notify = (event) => {
      events.push(event);
      return notify(event);
    };
    return service;
  };
  const fixture = {
    push: make(),
    phoneId: device.id,
    userId: device.userId,
    alerts,
    clears,
    events,
    state,
    /** Lets the deliveries a trigger started (it does not wait for them) finish. */
    settle: (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms)),
    /** The server stops and starts again on the same database. */
    restart: () => {
      fixture.push.close();
      fixture.push = make();
    },
    close: () => {
      fixture.push.close();
      vaults.dispose();
    },
  };
  fixture.push.configureDirectApns({
    keyId: "ABCDE12345",
    teamId: "TEAM123456",
    defaultTopic: "com.example.gooko",
    privateKeyPem: generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  });
  fixture.push.register(device.id, device.userId, {
    mode: "direct",
    environment: "production",
    token: "e".repeat(64),
    pushKeyBase64: key.toString("base64"),
    keyVersion: 1,
  });
  return fixture;
}
