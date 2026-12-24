// The protocol window (MIN_CLIENT_PROTOCOL, src/protocol.ts): an app from MIN_CLIENT_PROTOCOL on is sent conversations,
// so what the server sends now must read as each version in the window did (test/protocol-window.ts says how). Each
// version is frozen as it ships: its samples (test/fixtures/protocol-samples-p<N>.json, a copy of
// protocol-samples.json) and its closed values (protocol-values-p<N>.json, CLOSED_VALUES). The current version's may be
// frozen again until a release has it; after that its files are never edited, and a version that leaves the window
// (MIN_CLIENT_PROTOCOL raised past it) has its files removed. The iOS tests decode the frozen samples as well.
//
// Freezing the current version: GOOKO_FREEZE_PROTOCOL=1 node --test test/protocol-window.test.ts
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { clientReadsConversations, MIN_CLIENT_PROTOCOL, PROTOCOL_VERSION } from "../src/protocol.ts";
import { CLOSED_VALUES, type Json, type Sample, unreadable } from "./protocol-window.ts";

const FIXTURES = new URL("./fixtures/", import.meta.url);
const CURRENT = new URL("protocol-samples.json", FIXTURES);
const samplesOf = (version: number) => new URL(`protocol-samples-p${version}.json`, FIXTURES);
const valuesOf = (version: number) => new URL(`protocol-values-p${version}.json`, FIXTURES);
const read = <T>(url: URL) => JSON.parse(readFileSync(url, "utf8")) as T;

/**
 * Samples of an older version that are sent no more on purpose: an app reads a message it never gets well enough. Unsent
 * messages come with each snapshot since protocol 18 (`unsent`), so an app before it does not show them.
 */
const RETIRED = new Set(["live, 18 gooko_interrupted"]);

test("an app is sent conversations from MIN_CLIENT_PROTOCOL on; below it, none", () => {
  assert.ok(MIN_CLIENT_PROTOCOL <= PROTOCOL_VERSION);
  assert.equal(clientReadsConversations(PROTOCOL_VERSION), true);
  assert.equal(clientReadsConversations(MIN_CLIENT_PROTOCOL), true);
  assert.equal(clientReadsConversations(MIN_CLIENT_PROTOCOL - 1), false);
  assert.equal(clientReadsConversations(undefined), true, "an app from before the handshake");
  assert.equal(clientReadsConversations(PROTOCOL_VERSION + 1), true);
  // A window three versions wide.
  assert.deepEqual(
    [12, 13, 14, 15].map((protocol) => clientReadsConversations(protocol, 13)),
    [false, true, true, true],
  );
});

test("what the server sends reads as every protocol version in the window", () => {
  if (process.env.GOOKO_FREEZE_PROTOCOL === "1") {
    writeFileSync(samplesOf(PROTOCOL_VERSION), readFileSync(CURRENT));
    writeFileSync(valuesOf(PROTOCOL_VERSION), `${JSON.stringify(CLOSED_VALUES, null, 2)}\n`);
  }
  const now = { samples: read<Sample[]>(CURRENT), values: CLOSED_VALUES };
  for (let version = MIN_CLIENT_PROTOCOL; version <= PROTOCOL_VERSION; version += 1) {
    for (const file of [samplesOf(version), valuesOf(version)]) {
      assert.ok(existsSync(file), `protocol ${version} is in the window and has no ${file.pathname.split("/").at(-1)}: GOOKO_FREEZE_PROTOCOL=1 as it ships`);
    }
    const before = {
      samples: read<Sample[]>(samplesOf(version)).filter((sample) => !RETIRED.has(sample.name)),
      values: read<Record<string, string[]>>(valuesOf(version)),
    };
    assert.deepEqual(unreadable(before, now), [], `an app on protocol ${version} could not read these`);
  }
  // Out of the window, out of the fixtures: the iOS tests decode every frozen version there is.
  for (const name of readdirSync(FIXTURES)) {
    const version = Number(/^protocol-(?:samples|values)-p(\d+)\.json$/.exec(name)?.[1]);
    if (version) assert.ok(version >= MIN_CLIENT_PROTOCOL && version <= PROTOCOL_VERSION, `${name} is outside the window: remove it`);
  }
});

test("the window's check catches what an older app could not read, and lets what it can through", () => {
  const before: Sample[] = [
    { name: "snapshot", message: { t: "snapshot", entries: [{ kind: "user", text: "hi", at: 1, cost: 0.5 }], total: 1, files: { aaa: { size: 1 } } } },
    {
      name: "snapshot, a reply",
      message: { t: "snapshot", entries: [{ kind: "assistant", parts: [], stop: { kind: "error", errorKind: "quota" } }], total: 1 },
    },
    { name: "state", message: { t: "state", running: false, note: "x" } },
    { name: "state, quiet", message: { t: "state", running: true } },
  ];
  const values = { "EntryStop.kind": ["aborted", "error"], ModelErrorKind: ["quota"] };
  const check = (samples: Sample[], nowValues: Record<string, string[]> = values) => unreadable({ samples: before, values }, { samples, values: nowValues });
  const replace = (name: string, message: Json) => before.map((sample) => (sample.name === name ? { name, message } : sample));
  assert.deepEqual(check(structuredClone(before)), []);
  // Added: a field, a message, an item, a sample, an entry of every kind it knew; a file by another id; an integer
  // where it had fractions; a new value in a set the older app does not have.
  const added: Sample[] = [
    ...replace("snapshot", {
      t: "snapshot",
      entries: [
        { kind: "user", text: "hi", at: 1, cost: 1, extra: [1] },
        { kind: "user", text: "", at: 2, cost: 0.1 },
      ],
      total: 1,
      more: true,
      files: { bbb: { size: 2, name: "x" } },
    }),
    { name: "something new", message: { t: "new_message", kind: "anything" } },
    { name: "state, again", message: { t: "state", running: false } },
  ];
  assert.deepEqual(check(added, { ...values, "NewSet.kind": ["x"] }), []);
  // A field gone, or retyped, in a frozen sample or in an item or sample it did not have.
  assert.deepEqual(check(replace("snapshot", { t: "snapshot", entries: [{ kind: "user", at: 1, cost: 0.5 }], total: 1 })), [
    "snapshot.entries[]#user.text: gone",
  ]);
  assert.deepEqual(check([...before, { name: "more", message: { t: "snapshot", entries: [{ kind: "user", text: "", at: 1.5, cost: 1 }], total: 1 } }]), [
    "snapshot.entries[]#user.at: was integer, now number",
  ]);
  assert.deepEqual(check(replace("snapshot", { t: "snapshot", entries: [], total: null })), ["snapshot.total: was integer, now null"]);
  assert.deepEqual(check(replace("snapshot", { t: "snapshot", entries: [], total: 1, files: { c: { size: "1" } } })), [
    "snapshot.files{}.size: was integer, now string",
  ]);
  // An optional field (not in every frozen sample at its place) may be left out, not retyped.
  assert.deepEqual(check(replace("state", { t: "state", running: false })), []);
  assert.deepEqual(check(replace("state", { t: "state", running: false, note: 1 })), ["state.note: was string, now integer"]);
  // A value the older app does not know.
  assert.deepEqual(check(structuredClone(before), { "EntryStop.kind": ["aborted", "error", "length"], ModelErrorKind: ["quota", "billing"] }), [
    'EntryStop.kind: "length" is new',
    'ModelErrorKind: "billing" is new',
  ]);
  assert.deepEqual(check(structuredClone(before), { "EntryStop.kind": ["aborted", "error"] }), ["ModelErrorKind: no longer checked"]);
  // A list's or a map's items retyped.
  assert.deepEqual(check(replace("state", { t: "state", running: false, note: "x", ids: ["1"] })), []);
  assert.deepEqual(
    check([...replace("snapshot", { t: "snapshot", entries: [{ kind: "user", text: "hi", at: 1, cost: 0.5 }], total: 1, files: { aaa: "a.png" } })]),
    ["snapshot.files{}: items were object, now string"],
  );
  assert.deepEqual(check(before.filter((sample) => sample.name !== "state")), ['"state": no longer sent (or renamed)']);
});
