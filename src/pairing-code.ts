// Pairing with a short code: 8 digits read off one screen and typed on another, in place of the link (src/pairing.ts).
// The digits carry neither the server's address nor its certificate, so the new device finds the server itself (on the
// network, src/pairing-beacon.ts, or an address its person types) and opens it unverified; the two then run CPace
// (src/cpace.ts) over the digits and the certificate each of them sees. Someone in the middle shows another certificate
// and fails, as a wrong code does, and neither learns anything to guess with later. The device pins the certificate
// only after the server's proof, and tells nothing before it; the server gives a token only for the device's.
//
//   device                                     server
//   pair_code   { slot, sid, share }      ->   counts a try (Accounts.tryShortCode)
//                                         <-   pair_share { share, proof }
//   pair_proof  { proof, name }           ->
//                                         <-   paired { deviceId, token }
// Used by the server and by the desktop app's main process; iOS has it in apps/ios/Gooko/Network/PairingCode.swift.
import { randomBytes } from "node:crypto";
import { CPace, type CPaceInput, type CPaceKeys, lvCat } from "./cpace.ts";
import type { ClientMessage, ServerMessage } from "./protocol.ts";

type Message<T extends (ClientMessage | ServerMessage)["t"]> = Extract<ClientMessage | ServerMessage, { t: T }>;

/** What both sides feed the exchange; `fingerprint` is the certificate this side presents, or was shown. */
export const exchangeInput = (digits: string, fingerprint: string, sid: Uint8Array): CPaceInput => ({
  password: Buffer.from(digits),
  channel: lvCat(Buffer.from("gooko pairing device"), Buffer.from(`gooko pairing server ${fingerprint}`)),
  sid,
});

const SID_BYTES = 16;

const decode = (text: string) => Buffer.from(text, "base64url");
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** The device's side. `fingerprint`: the certificate of the connection the messages go over. */
export function pairAsDevice(digits: string, fingerprint: string): { first: Message<"pair_code">; prove(reply: Message<"pair_share">): string | undefined } {
  const sid = randomBytes(SID_BYTES);
  const exchange = new CPace("initiator", exchangeInput(digits, fingerprint, sid));
  return {
    first: { t: "pair_code", slot: digits.slice(0, 1), sid: encode(sid), share: encode(exchange.share) },
    /** This device's proof once the server's is right; undefined for another code or another certificate. */
    prove(reply) {
      const keys = keysFor(exchange, reply.share);
      return keys?.verify(decode(reply.proof)) ? encode(keys.tag) : undefined;
    },
  };
}

/** The server's side: its answer, and the check of the proof that must come back. Undefined for a share or a session id it refuses. */
export function pairAsServer(
  digits: string,
  fingerprint: string,
  first: Message<"pair_code">,
): { reply: Message<"pair_share">; proves(proof: string): boolean } | undefined {
  const sid = decode(first.sid);
  if (sid.length !== SID_BYTES) return undefined;
  const exchange = new CPace("responder", exchangeInput(digits, fingerprint, sid));
  const keys = keysFor(exchange, first.share);
  if (!keys) return undefined;
  return {
    reply: { t: "pair_share", share: encode(exchange.share), proof: encode(keys.tag) },
    proves: (proof) => keys.verify(decode(proof)),
  };
}

/** A share of the wrong length, or one that forces the result, ends the exchange. */
function keysFor(exchange: CPace, share: string): CPaceKeys | undefined {
  try {
    return exchange.finish(decode(share));
  } catch {
    return undefined;
  }
}
