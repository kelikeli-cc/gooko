// Pairing on the server (src/server.ts): the invites its people make (a link, and a short code beside it), and what a
// connection that is no device yet may say: `pair`, `pair_code` with `pair_proof`, `pair_local`.
import { hostDisplayName } from "./hostname.ts";
import { INVITE_TTL_MS, type PairingInvite } from "./members.ts";
import { buildPairingLink, checkLocalPair, localNameUrl, pairingUrls } from "./pairing.ts";
import { pairingBeacon } from "./pairing-beacon.ts";
import { pairAsServer } from "./pairing-code.ts";
import type { ClientMessage, ServerMessage } from "./protocol.ts";
import type { PairingResult, Store } from "./store.ts";

/** Pairing attempts per remote address per window, whatever the codes. */
const PAIR_ATTEMPTS = 10;
const PAIR_WINDOW_MS = 10 * 60_000;

/** The connection a pairing message came over. */
export interface PairingPeer {
  readonly address: string;
  /** Came through a proxy: its address is not the device's. */
  readonly forwarded: boolean;
  send(message: ServerMessage): void;
  close(code: number, reason: string): void;
}

export interface PairingDesk {
  /** A one-time pairing for a device of `userId` (the owner's own, or an invited member's): the addresses listened on. */
  invite(userId: string): PairingInvite;
  /** Answers one connection's pairing messages; false for any other message. */
  peer(peer: PairingPeer): (message: ClientMessage) => boolean;
  /** Codes run out, and `gooko pair` makes them in another process: call it now and then. */
  refresh(): void;
  close(): void;
}

export function pairingDesk(options: {
  readonly store: Store;
  readonly port: number;
  readonly fingerprint: string;
  readonly listeningAddress: () => string;
  readonly publicUrls: () => readonly string[];
  readonly localSecret: () => string | undefined;
}): PairingDesk {
  const { store, port, fingerprint } = options;
  const attempts = new Map<string, { count: number; since: number }>();
  const beacon = pairingBeacon({
    open: () => {
      const url = store.accounts.shortCodesOpen() ? localNameUrl(port, options.listeningAddress()) : undefined;
      return url ? { name: hostDisplayName(), url } : undefined;
    },
  });

  const allowed = (address: string) => {
    const now = Date.now();
    if (attempts.size > 128) {
      for (const [key, item] of attempts) if (now - item.since > PAIR_WINDOW_MS) attempts.delete(key);
    }
    const entry = attempts.get(address);
    if (!entry || now - entry.since > PAIR_WINDOW_MS) {
      attempts.set(address, { count: 1, since: now });
      return true;
    }
    entry.count += 1;
    return entry.count <= PAIR_ATTEMPTS;
  };

  return {
    invite(userId) {
      const code = store.createPairingCode(userId, INVITE_TTL_MS);
      const shortCode = store.accounts.createShortCode(code);
      const urls = pairingUrls(port, options.publicUrls(), process.env, undefined, undefined, options.listeningAddress());
      beacon.refresh();
      return { link: buildPairingLink({ v: 1, urls, fp: fingerprint, code }), code, shortCode, urls, fingerprint, expiresAt: Date.now() + INVITE_TTL_MS };
    },
    peer({ address, forwarded, send, close }) {
      let exchange: { codeHash: string; proves(proof: string): boolean } | undefined;
      const refuse = (reason: string) => {
        exchange = undefined;
        send({ t: "pair_failed", reason });
        close(4401, "pairing failed");
      };
      const within = () => {
        if (allowed(address)) return true;
        send({ t: "pair_failed", reason: "rate_limited" });
        close(4429, "too many pairing attempts");
        return false;
      };
      const answer = (result: PairingResult) => {
        if (!result.ok) return refuse(result.reason);
        send({ t: "paired", deviceId: result.device.id, token: result.token });
        beacon.refresh();
      };
      return (message) => {
        switch (message.t) {
          case "pair":
            if (within()) answer(store.redeemPairingCode(message.code, message.name));
            return true;
          case "pair_code": {
            // One exchange a connection, and a try is spent as it starts: the answer alone lets a guess be checked.
            if (exchange) refuse("unknown");
            else if (within()) {
              const tried = store.accounts.tryShortCode(message.slot);
              const started = tried.ok ? pairAsServer(tried.digits, fingerprint, message) : undefined;
              if (!tried.ok || !started) refuse(tried.ok ? "unknown" : tried.reason);
              else {
                exchange = { codeHash: tried.codeHash, proves: started.proves };
                send(started.reply);
              }
              beacon.refresh();
            }
            return true;
          }
          case "pair_proof": {
            const { codeHash, proves } = exchange ?? {};
            exchange = undefined;
            if (codeHash && proves?.(message.proof)) answer(store.accounts.redeemCodeHash(codeHash, message.name));
            else refuse("unknown");
            return true;
          }
          case "pair_local":
            // Only a wrong secret counts as an attempt: the right one is no guess, and someone going back and forth in
            // setup pairs this computer again each time.
            if (!forwarded && checkLocalPair(address, message.secret, options.localSecret())) {
              const { device, token } = store.registerDevice(message.name);
              send({ t: "paired", deviceId: device.id, token });
            } else if (within()) {
              send({ t: "pair_failed", reason: "unauthorized" });
              close(4401, "local pairing refused");
            }
            return true;
          default:
            return false;
        }
      };
    },
    refresh: beacon.refresh,
    close: beacon.close,
  };
}
