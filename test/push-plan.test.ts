// `plan()` (src/push/routing.ts) on a fresh notice decides what the routing before it did (docs/plans/
// 2026-12-20-push-notices.md, D4): over every small set of devices, the desktops that show an event are the same, and the
// phone goes now where an event was sent, holds where it was deferred for a desktop that has it, and waits out the ack
// wait where it was deferred otherwise. The expected values are written here from the guardrail's I3 and I4, not taken
// from the code they describe.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientPresenceState, DevicePlatform } from "../src/protocol.ts";
import type { Notice } from "../src/push/ledger.ts";
import { ACK_WAIT_MS, type ClientPresenceSnapshot, level, plan, raise, remember } from "../src/push/routing.ts";

const CONV = "c";
const NOW = 1_000_000;
type Phone = "now" | "hold" | "wait";

interface Case {
  readonly devices: readonly ClientPresenceSnapshot[];
  readonly initiator?: { readonly deviceId: string; readonly platform: DevicePlatform };
  readonly urgent: boolean;
  readonly always: boolean;
}

const isDesktop = (d: ClientPresenceSnapshot) => d.platform === "macos";
const looking = (d: ClientPresenceSnapshot) => d.state === "focused" && d.conversationId === CONV;

/** I4: which desktops show an event. */
function expectedTargets({ devices, initiator, urgent }: Case): string[] {
  if (urgent) return devices.some(looking) ? [] : devices.filter((d) => isDesktop(d) && d.canNotify).map((d) => d.deviceId);
  if (devices.some((d) => d.state === "focused")) return [];
  const origin = initiator ? devices.find((d) => d.deviceId === initiator.deviceId) : undefined;
  const elsewhere = (d: ClientPresenceSnapshot) => origin !== undefined && origin.deviceId !== d.deviceId && origin.state !== "away";
  return devices.filter((d) => isDesktop(d) && d.canNotify && d.state !== "focused" && !elsewhere(d)).map((d) => d.deviceId);
}

/** I3, and where a deferred event went once its wait was out: held for a desktop that had it, else sent. */
function expectedPhone(c: Case): Phone {
  const { devices, initiator, urgent, always } = c;
  const desktops = devices.filter(isDesktop);
  const iosLooking = devices.some((d) => d.platform === "ios" && looking(d));
  let deferred: boolean;
  if (urgent) deferred = devices.some(looking);
  else if (iosLooking) deferred = true;
  else if (always) deferred = false;
  else if (desktops.some(looking)) deferred = true;
  else {
    const focusedAny = desktops.some((d) => d.state === "focused");
    const presentCanNotify = desktops.some((d) => d.state === "present" && d.canNotify);
    const bypass = !focusedAny && initiator?.platform === "ios";
    deferred = !bypass && (focusedAny || presentCanNotify);
  }
  if (!deferred) return "now";
  const desktopHasIt = expectedTargets(c).length > 0 || desktops.some((d) => d.state === "focused");
  return desktopHasIt && !iosLooking && !urgent ? "hold" : "wait";
}

function freshNotice(c: Case): Notice {
  const notice = raise(
    undefined,
    {
      userId: "u",
      conversationId: CONV,
      conversationKind: "main",
      senderId: "main",
      title: "Gooko",
      body: "Done",
      kind: "reply",
      ...(c.initiator ? { initiatorDeviceId: c.initiator.deviceId, initiatorPlatform: c.initiator.platform } : {}),
      ...(c.urgent ? { timeSensitive: "judged" as const } : {}),
    },
    NOW,
  );
  assert.ok(notice);
  return notice;
}

const STATES: readonly [ClientPresenceState, string | null][] = [
  ["focused", CONV],
  ["focused", null],
  ["present", null],
  ["away", null],
];

function* cases(): Generator<Case> {
  const desktopOptions: ClientPresenceSnapshot[][] = [[]];
  const one = (deviceId: string) =>
    STATES.flatMap(([state, conversationId]) =>
      [true, false].map((canNotify): ClientPresenceSnapshot => ({ deviceId, platform: "macos", state, conversationId, canNotify })),
    );
  for (const a of one("m1")) {
    desktopOptions.push([a]);
    for (const b of one("m2")) desktopOptions.push([a, b]);
  }
  const phoneOptions: ClientPresenceSnapshot[][] = [
    [],
    ...STATES.map(([state, conversationId]): ClientPresenceSnapshot[] => [{ deviceId: "phone", platform: "ios", state, conversationId, canNotify: true }]),
  ];
  const initiators = [undefined, { deviceId: "phone", platform: "ios" as const }, { deviceId: "m1", platform: "macos" as const }];
  for (const desktops of desktopOptions)
    for (const phone of phoneOptions)
      for (const initiator of initiators)
        for (const urgent of [false, true])
          for (const always of [false, true]) yield { devices: [...desktops, ...phone], ...(initiator ? { initiator } : {}), urgent, always };
}

test("plan() on a fresh notice decides as the routing before it did, over every small set of devices", () => {
  let checked = 0;
  for (const c of cases()) {
    const decided = plan(freshNotice(c), c.devices, ["phone"], { alwaysPushToPhone: c.always }, NOW);
    const phone: Phone = typeof decided.phone === "object" ? "wait" : decided.phone;
    const label = JSON.stringify(c);
    assert.equal(phone, expectedPhone(c), label);
    if (typeof decided.phone === "object") assert.equal(decided.phone.at, NOW + ACK_WAIT_MS, label);
    assert.deepEqual(
      decided.desktops.filter((d) => d.notify).map((d) => d.deviceId),
      expectedTargets(c),
      label,
    );
    // Besides, every desktop with Gooko in front has it.
    const front = c.devices.filter((d) => isDesktop(d) && d.state === "focused" && !expectedTargets(c).includes(d.deviceId)).map((d) => d.deviceId);
    assert.deepEqual(
      decided.desktops.filter((d) => !d.notify).map((d) => d.deviceId),
      front,
      label,
    );
    checked += 1;
  }
  assert.equal(checked, 73 * 5 * 3 * 2 * 2);
});

test("plan(): the ack wait ends, the restart grace comes first, a desktop's turn is once per revision", () => {
  const mac: ClientPresenceSnapshot = { deviceId: "m1", platform: "macos", state: "present", conversationId: null, canNotify: true };
  const phoneLooking: ClientPresenceSnapshot = { deviceId: "phone", platform: "ios", state: "focused", conversationId: CONV, canNotify: true };
  const notice = freshNotice({ devices: [], urgent: false, always: false });
  assert.deepEqual(plan(notice, [phoneLooking], ["phone"], { alwaysPushToPhone: false }, NOW + ACK_WAIT_MS - 1).phone, { at: NOW + ACK_WAIT_MS });
  assert.equal(plan(notice, [phoneLooking], ["phone"], { alwaysPushToPhone: false }, NOW + ACK_WAIT_MS).phone, "now");
  assert.deepEqual(plan(notice, [phoneLooking], ["phone"], { alwaysPushToPhone: false, ackWaitMs: 10 }, NOW).phone, { at: NOW + 10 });
  assert.deepEqual(plan({ ...notice, notBefore: NOW + 5 }, [], ["phone"], { alwaysPushToPhone: true }, NOW).phone, { at: NOW + 5 });
  // Shown on the Mac: held while it is in use, the phone's once it is not, and not shown again for the same revision.
  const shown = plan(notice, [mac], ["phone"], { alwaysPushToPhone: false }, NOW);
  assert.deepEqual(shown, { desktops: [{ deviceId: "m1", notify: true }], phone: "hold" });
  const had = { ...notice, deskRev: 1, told: { m1: 1 } };
  assert.deepEqual(plan(had, [mac], ["phone"], { alwaysPushToPhone: false }, NOW), { desktops: [], phone: "hold" });
  assert.deepEqual(plan(had, [], ["phone"], { alwaysPushToPhone: false }, NOW), { desktops: [], phone: "now" });
});

test("raise(): a known subject or covered cards are nothing new, unless an emergency none of them carried", () => {
  const event = {
    userId: "u",
    conversationId: CONV,
    conversationKind: "main",
    senderId: "main",
    title: "Gooko",
    body: "Roll back?",
    kind: "ask_user",
  } as const;
  const card = raise(undefined, { ...event, subject: "ask:a" }, NOW)!;
  assert.equal(card.rev, 1);
  assert.equal(raise(card, { ...event, subject: "ask:a" }, NOW), undefined);
  assert.equal(raise(card, { ...event, subject: "turn:3", covers: ["ask:a"] }, NOW), undefined);
  assert.equal(raise(card, { ...event, subject: "turn:3", covers: ["ask:a", "ask:b"] }, NOW)?.rev, 2, "one card was not told");
  assert.equal(raise(card, { ...event, body: "Done" }, NOW)?.rev, 2, "no subject is always new");
  const loud = raise(card, { ...event, subject: "turn:3", covers: ["ask:a"], timeSensitive: "judged" }, NOW)!;
  assert.deepEqual([loud.rev, loud.urgentRev], [2, 2]);
  assert.equal(raise(loud, { ...event, subject: "turn:3", covers: ["ask:a"], timeSensitive: "judged" }, NOW), undefined);
  // A card that came loud: the turn's emergency was told with it.
  const loudCard = raise(undefined, { ...event, subject: "ask:a", timeSensitive: "judged" }, NOW)!;
  assert.equal(raise(loudCard, { ...event, subject: "turn:3", covers: ["ask:a"], timeSensitive: "judged" }, NOW), undefined);
  // What its person saw goes with its notice, and is still nothing new: alone, and beside a card of the notice after it.
  const seenCard = remember(undefined, card);
  assert.deepEqual(seenCard, { "ask:a": false });
  assert.equal(raise(undefined, { ...event, subject: "turn:3", covers: ["ask:a"] }, NOW, seenCard), undefined);
  assert.equal(raise(undefined, { ...event, subject: "turn:3", covers: ["ask:a"], timeSensitive: "judged" }, NOW, seenCard)?.urgentRev, 1);
  assert.equal(raise(undefined, { ...event, subject: "turn:3", covers: ["ask:a"], timeSensitive: "judged" }, NOW, remember(seenCard, loudCard)), undefined);
  const second = raise(undefined, { ...event, subject: "ask:b" }, NOW)!;
  assert.equal(raise(second, { ...event, subject: "turn:3", covers: ["ask:a", "ask:b"] }, NOW, seenCard), undefined);
  assert.equal(raise(second, { ...event, subject: "turn:3", covers: ["ask:a", "ask:b"] }, NOW)?.rev, 2);
  // Loud for each device until it has had the emergency.
  assert.equal(level(loud, "phone", true), "time-sensitive");
  assert.equal(level({ ...loud, told: { phone: 2 } }, "phone", true), "passive");
  assert.equal(level({ ...loud, told: { phone: 2 } }, "phone", false), "active");
});
