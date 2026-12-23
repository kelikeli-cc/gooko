import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CPace, cpaceGenerator, x25519 } from "../src/cpace.ts";
import { exchangeInput } from "../src/pairing-code.ts";

// `draft` and `points` are the vectors of draft-irtf-cfrg-cpace-21 (appendix B.1); the rest was worked out by a second
// implementation too. The iOS app reads the same file (apps/ios/GookoTests/PairingCodeTests.swift).
const vectors = JSON.parse(readFileSync(new URL("fixtures/cpace.json", import.meta.url), "utf8"));
const bytes = (hex: string) => Buffer.from(hex, "hex");
const inputOf = (v: { password: string; channel: string; sid: string }) => ({ password: bytes(v.password), channel: bytes(v.channel), sid: bytes(v.sid) });

test("the exchange reaches the draft's shares and key, and takes no proof played back to its sender", () => {
  const v = vectors.draft;
  const input = inputOf(v);
  const a = new CPace("initiator", input, bytes(v.scalarA));
  const b = new CPace("responder", input, bytes(v.scalarB));
  assert.equal(a.share.toString("hex"), v.shareA);
  assert.equal(b.share.toString("hex"), v.shareB);
  const data = { initiator: bytes(v.dataA), responder: bytes(v.dataB) };
  const [first, second] = [a.finish(b.share, data), b.finish(a.share, data)];
  assert.equal(first.key.toString("hex"), v.key);
  assert.equal(second.key.toString("hex"), v.key);
  assert.equal(first.verify(second.tag) && second.verify(first.tag), true);
  assert.equal(first.verify(first.tag), false);
  assert.equal(first.verify(Buffer.alloc(0)), false);
  assert.throws(() => a.finish(b.share), /over/, "a secret used twice");
});

test("a share that would force the result ends the exchange", () => {
  const { scalar, results } = vectors.points as { scalar: string; results: { point: string; result: string }[] };
  for (const { point, result } of results) {
    if (/^0+$/.test(result)) assert.throws(() => x25519(bytes(scalar), bytes(point)), point);
    else assert.equal(x25519(bytes(scalar), bytes(point)).toString("hex"), result);
  }
});

test("a code maps to the curve point every implementation finds", () => {
  for (const v of [vectors.draft, ...vectors.generators]) assert.equal(cpaceGenerator(inputOf(v)).toString("hex"), v.generator);
});

test("a server speaks the pairing the shipped apps speak", () => {
  const v = vectors.pairing;
  const server = new CPace("responder", exchangeInput(v.digits, v.fingerprint, bytes(v.sid)), bytes(v.serverScalar));
  assert.equal(server.share.toString("hex"), v.serverShare);
  const keys = server.finish(bytes(v.deviceShare));
  assert.equal(keys.tag.toString("hex"), v.serverProof);
  assert.equal(keys.verify(bytes(v.deviceProof)), true);
});
