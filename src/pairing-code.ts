// Pairing with a short code: 6 digits read off one screen and typed on another, in place of the link (src/pairing.ts).
// The digits carry neither the server's address nor its certificate, so the new device finds the server itself (on the
// network, src/pairing-beacon.ts, or an address its person types) and opens it unverified; the two then run CPace
// (src/cpace.ts) over the digits and the certificate each of them sees. Someone in the middle shows another certificate
// and fails, as a wrong code does, and neither learns anything to guess with later. The device pins the certificate
// only after the server's proof, and tells nothing before it; the server gives a token only for the device's.
//
//   device                                     server
//   pair_code   { sid, share }            ->   counts a try of every open code (Accounts.tryShortCodes)
//                                         <-   pair_share { offers: [{ share, proof }] }, one for each of them
//   pair_proof  { proof, name }           ->
//                                         <-   paired { deviceId, token }
// All 6 digits are secret, so nothing says which open code is meant: the server answers for each, and the device's proof
// fits the one it has. To the device every offer is a guess of whoever answers, so it takes no more than a server has.
// Used by the server and by the desktop app's main process; iOS has it in apps/ios/Gooko/Network/PairingCode.swift.
import { randomBytes } from "node:crypto";
import { CPace, type CPaceInput, lvCat } from "./cpace.ts";
import type { ClientMessage, ServerMessage } from "./protocol.ts";

type Message<T extends (ClientMessage | ServerMessage)["t"]> = Extract<ClientMessage | ServerMessage, { t: T }>;

/** What both sides feed the exchange; `fingerprint` is the certificate this side presents, or was shown. */
export const exchangeInput = (digits: string, fingerprint: string, sid: Uint8Array): CPaceInput => ({
  password: Buffer.from(digits),
  channel: lvCat(Buffer.from("gooko pairing device"), Buffer.from(`gooko pairing server ${fingerprint}`)),
  sid,
});

const SID_BYTES = 16;
/** Short codes open at a time on one server, and so the offers a device looks at. */
export const SHORT_CODES_OPEN = 3;

const decode = (text: string) => Buffer.from(text, "base64url");
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** The device's side. `fingerprint`: the certificate of the connection the messages go over. */
export function pairAsDevice(digits: string, fingerprint: string): { first: Message<"pair_code">; prove(reply: Message<"pair_share">): string | undefined } {
  const sid = randomBytes(SID_BYTES);
  const exchange = new CPace("initiator", exchangeInput(digits, fingerprint, sid));
  return {
    first: { t: "pair_code", sid: encode(sid), share: encode(exchange.share) },
    /** This device's proof once the server's is right; undefined for another code or another certificate. */
    prove({ offers }) {
      // From a server nobody verified yet: what cannot be read ends the exchange, as a share that forces the result does.
      try {
        if (offers.length > SHORT_CODES_OPEN) return undefined;
        const proven = exchange.finishEach(offers.map((offer) => decode(offer.share))).find((keys, i) => keys.verify(decode(offers[i]!.proof)));
        return proven && encode(proven.tag);
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * The server's side, for each code that is open: its answer, and which of them the proof that must come back is for.
 * Undefined for a share or a session id it refuses.
 */
export function pairAsServer<Code extends { readonly digits: string }>(
  codes: readonly Code[],
  fingerprint: string,
  first: Message<"pair_code">,
): { reply: Message<"pair_share">; proven(proof: string): Code | undefined } | undefined {
  const sid = decode(first.sid);
  if (sid.length !== SID_BYTES) return undefined;
  try {
    const started = codes.map((code) => {
      const exchange = new CPace("responder", exchangeInput(code.digits, fingerprint, sid));
      return { code, share: exchange.share, keys: exchange.finish(decode(first.share)) };
    });
    return {
      reply: { t: "pair_share", offers: started.map(({ share, keys }) => ({ share: encode(share), proof: encode(keys.tag) })) },
      proven: (proof) => started.find(({ keys }) => keys.verify(decode(proof)))?.code,
    };
  } catch {
    // A share of the wrong length, or one that forces the result.
    return undefined;
  }
}
