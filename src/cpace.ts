// CPace, the password-authenticated key exchange short pairing codes use (src/pairing-code.ts), as
// draft-irtf-cfrg-cpace-21 defines it: suite CPACE-X25519-SHA512, initiator and responder, with the key confirmation of
// its section 10.4. A person in the middle learns nothing to test guesses against later: every guess costs a try online.
// X25519, SHA-512 and HMAC are OpenSSL's; only the map to the curve and the framing are written here, and the draft's
// test vectors hold them (test/cpace.test.ts). One departure: the draft (section 10.10) wants the map in constant time,
// and BigInt is not. The difference is microseconds, under the noise of one machine and more so of a network, and a code
// gives at most five samples of it. iOS has the same in apps/ios/Gooko/Network/CPace.swift.
import { createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, randomBytes, timingSafeEqual } from "node:crypto";

export type CPaceRole = "initiator" | "responder";

export interface CPaceInput {
  /** What both people know: the short code. */
  readonly password: Uint8Array;
  /** Who talks to whom over which channel (`CI`); a different view of it on either side fails the exchange. */
  readonly channel: Uint8Array;
  /** A fresh random value of this exchange, the same on both sides. */
  readonly sid: Uint8Array;
}

export interface CPaceKeys {
  /** The session key (`ISK`). */
  readonly key: Buffer;
  /** This side's proof that it has the key, for the other side. */
  readonly tag: Buffer;
  /** Whether the other side's proof is right. */
  verify(tag: Uint8Array): boolean;
}

const DSI = Buffer.from("CPace255");
const DSI_ISK = Buffer.from("CPace255_ISK");
const SHA512_BLOCK = 128;
const P = 2n ** 255n - 19n;
/** Curve25519's A. */
const A = 486662n;

const sha512 = (...parts: readonly Uint8Array[]) => {
  const hash = createHash("sha512");
  for (const part of parts) hash.update(part);
  return hash.digest();
};

/** `prepend_len`: the length in LEB128, then the bytes. */
function withLength(data: Uint8Array): Buffer {
  const length: number[] = [];
  let left = data.length;
  do {
    length.push((left & 0x7f) | (left > 0x7f ? 0x80 : 0));
    left >>>= 7;
  } while (left > 0);
  return Buffer.concat([Buffer.from(length), data]);
}

/** `lv_cat`: each part with its length before it. */
export const lvCat = (...parts: readonly Uint8Array[]): Buffer => Buffer.concat(parts.map(withLength));

const mod = (value: bigint) => ((value % P) + P) % P;
function power(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let square = mod(base);
  for (let left = exponent; left > 0n; left >>= 1n) {
    if (left & 1n) result = mod(result * square);
    square = mod(square * square);
  }
  return result;
}

const littleEndian = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).reverse().toString("hex")}`);

/** RFC 9380's Elligator 2 for Curve25519 (Z = 2), the u coordinate alone. */
function elligator2(bytes: Uint8Array): Buffer {
  const r = mod(littleEndian(bytes) & (2n ** 255n - 1n));
  const v = mod(-A * power(1n + 2n * r * r, P - 2n));
  const onCurve = power(v * v * v + A * v * v + v, (P - 1n) / 2n) === 1n;
  return Buffer.from((onCurve ? v : mod(-v - A)).toString(16).padStart(64, "0"), "hex").reverse();
}

/** `calculate_generator`: the base point only someone with the same password, channel and sid gets. */
export function cpaceGenerator({ password, channel, sid }: CPaceInput): Buffer {
  const padding = Math.max(0, SHA512_BLOCK - withLength(password).length - withLength(DSI).length - 1);
  return elligator2(sha512(lvCat(DSI, password, Buffer.alloc(padding), channel, sid)).subarray(0, 32));
}

// Raw 32-byte X25519 keys in the DER wrapping Node takes them in.
const PRIVATE_DER = Buffer.from("302e020100300506032b656e04220420", "hex");
const PUBLIC_DER = Buffer.from("302a300506032b656e032100", "hex");

/** X25519; throws when the result is the neutral element, where CPace must abort. */
export function x25519(scalar: Uint8Array, point: Uint8Array): Buffer {
  if (scalar.length !== 32 || point.length !== 32) throw new Error("X25519 takes 32 bytes");
  const shared = diffieHellman({
    privateKey: createPrivateKey({ key: Buffer.concat([PRIVATE_DER, scalar]), format: "der", type: "pkcs8" }),
    publicKey: createPublicKey({ key: Buffer.concat([PUBLIC_DER, point]), format: "der", type: "spki" }),
  });
  // OpenSSL throws by itself; not every library Electron may come with has to.
  if (shared.every((byte) => byte === 0)) throw new Error("X25519 gave the neutral element");
  return shared;
}

/** What each side says of itself (`ADa`, `ADb`): its role, so neither one's proof can be played back to it. */
const ROLE_DATA: Readonly<Record<CPaceRole, Buffer>> = { initiator: Buffer.from("initiator"), responder: Buffer.from("responder") };

/** One side of one exchange. Its secret is used once: `finish` or `finishEach` answers a single time. */
export class CPace {
  readonly share: Buffer;
  readonly #role: CPaceRole;
  readonly #sid: Uint8Array;
  #scalar: Buffer | undefined;

  constructor(role: CPaceRole, input: CPaceInput, scalar: Buffer = randomBytes(32)) {
    this.#role = role;
    this.#sid = input.sid;
    this.#scalar = scalar;
    this.share = x25519(scalar, cpaceGenerator(input));
  }

  /** The keys, from the other side's share. Throws on a share that forces a known result. */
  finish(peerShare: Uint8Array, data: Readonly<Record<CPaceRole, Uint8Array>> = ROLE_DATA): CPaceKeys {
    return this.finishEach([peerShare], data)[0]!;
  }

  /** The same with an answer for each of several passwords the other side has: the keys of each, in their order. */
  finishEach(peerShares: readonly Uint8Array[], data: Readonly<Record<CPaceRole, Uint8Array>> = ROLE_DATA): CPaceKeys[] {
    const scalar = this.#scalar;
    if (!scalar) throw new Error("this exchange is over");
    this.#scalar = undefined;
    return peerShares.map((share) => this.#keys(x25519(scalar, share), share, data));
  }

  #keys(secret: Uint8Array, peerShare: Uint8Array, data: Readonly<Record<CPaceRole, Uint8Array>>): CPaceKeys {
    const mine = this.#role === "initiator";
    const first = lvCat(mine ? this.share : peerShare, data.initiator);
    const second = lvCat(mine ? peerShare : this.share, data.responder);
    const key = sha512(lvCat(DSI_ISK, this.#sid, secret), first, second);
    const macKey = sha512(Buffer.from("CPaceMac"), this.#sid, key);
    const proof = (of: Uint8Array) => createHmac("sha512", macKey).update(of).digest();
    const theirs = proof(mine ? second : first);
    return {
      key,
      tag: proof(mine ? first : second),
      verify: (tag) => tag.length === theirs.length && timingSafeEqual(tag, theirs),
    };
  }
}
