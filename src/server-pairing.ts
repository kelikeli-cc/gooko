// Pairing on the server (src/server.ts): the invites its people make (a link, and a short code beside it), and what a
// connection that is no device yet may say: `pair`, `pair_code` with `pair_proof`, `pair_local`.
import { hostDisplayName } from "./hostname.ts";
import { createInvite } from "./members.ts";
import { checkLocalPair, localNameUrl, pairingUrls } from "./pairing.ts";
import { pairingBeacon } from "./pairing-beacon.ts";
import { pairAsServer } from "./pairing-code.ts";
import type { ClientMessage, ServerMessage } from "./protocol.ts";
import type { PairingInvite } from "./shared/rpc-results.ts";
import type { PairingResult, Store } from "./store.ts";

/** Pairing attempts per remote address per window, whatever the codes. */
const PAIR_ATTEMPTS = 10;
const PAIR_WINDOW_MS = 10 * 60_000;
/** Addresses counted at once, the oldest dropped: one machine has any number of IPv6 addresses to come from. */
const PAIR_ADDRESSES = 1024;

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
      attempts.delete(address);
      if (attempts.size >= PAIR_ADDRESSES) attempts.delete(attempts.keys().next().value!);
      attempts.set(address, { count: 1, since: now });
      return true;
    }
    entry.count += 1;
    return entry.count <= PAIR_ATTEMPTS;
  };

  return {
    invite(userId) {
      const urls = pairingUrls(port, options.publicUrls(), process.env, undefined, undefined, options.listeningAddress());
      const invite = createInvite(store, userId, urls, fingerprint);
      beacon.refresh();
      return invite;
    },
    peer({ address, forwarded, send, close }) {
      let exchange: { proven(proof: string): { readonly codeHash: string } | undefined } | undefined;
      const refuse = (reason: string, code = 4401, why = "pairing failed") => {
        exchange = undefined;
        send({ t: "pair_failed", reason });
        close(code, why);
      };
      const within = () => {
        if (allowed(address)) return true;
        refuse("rate_limited", 4429, "too many pairing attempts");
        return false;
      };
      const answer = (result: PairingResult) => {
        if (!result.ok) return refuse(result.reason);
        send({ t: "paired", deviceId: result.device.id, token: result.token });
        beacon.refresh();
      };
      /** One exchange a connection, and a try is spent as it starts: the answer alone lets a guess be checked. */
      const start = (first: Extract<ClientMessage, { t: "pair_code" }>) => {
        if (exchange) return refuse("unknown");
        if (!within()) return;
        const tried = store.accounts.tryShortCodes();
        beacon.refresh();
        if (!tried.ok) return refuse(tried.reason);
        if (tried.last) console.warn(`pairing: the last try of a short code went to ${address}; it takes no more after this one`);
        const started = pairAsServer(tried.codes, fingerprint, first);
        if (!started) return refuse("unknown");
        exchange = started;
        send(started.reply);
      };
      return (message) => {
        switch (message.t) {
          case "pair":
            if (within()) answer(store.redeemPairingCode(message.code, message.name));
            return true;
          case "pair_code":
            start(message);
            return true;
          case "pair_proof": {
            const code = exchange?.proven(message.proof);
            exchange = undefined;
            if (code) answer(store.accounts.redeemCodeHash(code.codeHash, message.name));
            else refuse("unknown");
            return true;
          }
          case "pair_local":
            // Only a wrong secret counts as an attempt: the right one is no guess, and someone going back and forth in
            // setup pairs this computer again each time.
            if (!forwarded && checkLocalPair(address, message.secret, options.localSecret())) {
              const { device, token } = store.registerDevice(message.name);
              send({ t: "paired", deviceId: device.id, token });
            } else if (within()) refuse("unauthorized", 4401, "local pairing refused");
            return true;
          default:
            return false;
        }
      };
    },
    close: beacon.close,
  };
}
