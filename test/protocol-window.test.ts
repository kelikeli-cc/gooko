// The protocol window (MIN_CLIENT_PROTOCOL, src/protocol.ts): an app from MIN_CLIENT_PROTOCOL on is sent conversations,
// so what the server sends now must read as each version in the window did. Each version's samples are frozen when it
// ships, in test/fixtures/protocol-samples-p<N>.json (a copy of test/fixtures/protocol-samples.json then), and never
// edited after; the iOS tests decode them as well (the app reading a server of an older version). Against each:
//
// - Every frozen sample is still sent, under its name, with every field it had, of the same JSON type.
// - A `t`, `kind` or `type` is the value the frozen sample had, and where one is read (the same place in the same
//   message) it takes no value that version did not know. A new message (`t`) is fine: both apps skip one they do not
//   know.
//
// Shipping a protocol version: GOOKO_FREEZE_PROTOCOL=1 node --test test/protocol-window.test.ts writes its file.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { clientReadsConversations, MIN_CLIENT_PROTOCOL, PROTOCOL_VERSION } from "../src/protocol.ts";
import { type Json, type Sample, unreadable } from "./protocol-window.ts";

const CURRENT = new URL("./fixtures/protocol-samples.json", import.meta.url);
const frozen = (version: number) => new URL(`./fixtures/protocol-samples-p${version}.json`, import.meta.url);
const read = (url: URL) => JSON.parse(readFileSync(url, "utf8")) as Sample[];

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
  if (process.env.GOOKO_FREEZE_PROTOCOL === "1" && !existsSync(frozen(PROTOCOL_VERSION))) {
    writeFileSync(frozen(PROTOCOL_VERSION), readFileSync(CURRENT));
  }
  const now = read(CURRENT);
  for (let version = MIN_CLIENT_PROTOCOL; version <= PROTOCOL_VERSION; version += 1) {
    assert.ok(existsSync(frozen(version)), `protocol ${version} is in the window and has no frozen samples: GOOKO_FREEZE_PROTOCOL=1 when it ships`);
    assert.deepEqual(unreadable(read(frozen(version)), now), [], `an app on protocol ${version} could not read these`);
  }
});

test("the window's check catches what an older app could not read", () => {
  const before: Sample[] = [
    { name: "snapshot", message: { t: "snapshot", entries: [{ kind: "user", text: "hi", at: 1 }], total: 1 } },
    { name: "state", message: { t: "state", running: false } },
  ];
  const same = structuredClone(before);
  assert.deepEqual(unreadable(before, same), []);
  // Added: a field, a message, a known kind in another item. All readable.
  const added: Sample[] = [
    {
      name: "snapshot",
      message: {
        t: "snapshot",
        entries: [
          { kind: "user", text: "hi", at: 1, extra: [1] },
          { kind: "user", text: "" },
        ],
        total: 1,
        more: true,
      },
    },
    { name: "state", message: { t: "state", running: false } },
    { name: "something new", message: { t: "new_message", kind: "anything" } },
  ];
  assert.deepEqual(unreadable(before, added), []);
  const broken = (message: Json, name = "snapshot") => unreadable(before, [...before.filter((s) => s.name !== name), { name, message }]);
  assert.deepEqual(broken({ t: "snapshot", entries: [{ kind: "user", at: 1 }], total: 1 }), ["snapshot.entries.0.text: gone"]);
  assert.deepEqual(broken({ t: "snapshot", entries: [{ kind: "user", text: "hi", at: "1" }], total: 1 }), ["snapshot.entries.0.at: was number, now string"]);
  assert.deepEqual(broken({ t: "snapshot", entries: [{ kind: "user", text: "hi", at: 1 }], total: null }), ["snapshot.total: was number, now null"]);
  assert.deepEqual(broken({ t: "snapshot", entries: [], total: 1 }), ["snapshot.entries: had 1 items, now 0"]);
  assert.deepEqual(broken({ t: "snapshot", entries: [{ kind: "agent", text: "hi", at: 1 }], total: 1 }), [
    'snapshot.entries.0.kind: was "user", now "agent"',
    'snapshot.entries.[].kind: "agent" is new',
  ]);
  // A new kind in an item the older app reads, though every frozen sample is still as it was.
  const newKind = [...before, { name: "another", message: { t: "snapshot", entries: [{ kind: "poll" }], total: 1 } }];
  assert.deepEqual(unreadable(before, newKind), ['snapshot.entries.[].kind: "poll" is new']);
  assert.deepEqual(unreadable(before, [before[0]!]), ['"state": no longer sent (or renamed)']);
});
