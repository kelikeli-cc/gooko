import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { InTurnAsks } from "../src/conversation-asks.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { buildLaunch } from "../src/gooko/launch.ts";
import type { GookoRequestContext } from "../src/gooko/requests.ts";
import { handleGookoRequest } from "../src/gooko/requests.ts";
import { MacApps, type MacEvent, type MacReminder, type MacShortcut } from "../src/mac-apps/helper.ts";
import { mainOf } from "../src/people.ts";
import type { MacAppsStatus, QuestionAttentionPayload } from "../src/protocol.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";
import { localIso, notePersonTimeZone, wallClockTime } from "../src/time-zone.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, within, zhError } from "./helpers.ts";

const stores: { close: () => void }[] = [];
after(() => {
  for (const store of stores) store.close();
});

const MILK: MacReminder = { id: "r1", title: "Buy milk", list: "Home", completed: false, due: { day: "2026-12-25" }, repeats: false };
const RENT: MacReminder = { id: "r2", title: "Pay rent", list: "Home", completed: false, repeats: true };
const LUNCH: MacEvent = {
  id: "e1",
  title: "Lunch",
  calendar: "Personal",
  start: { at: Date.parse("2026-12-24T04:00:00Z") / 1000 },
  end: { at: Date.parse("2026-12-24T05:00:00Z") / 1000 },
  attendees: [],
  repeats: false,
  writable: true,
};
const REVIEW: MacEvent = { ...LUNCH, id: "e2", title: "Design review", attendees: ["Alice", "Bob"], repeats: true };

const LIGHTS: MacShortcut = { id: "sc1", name: "Lights off", takesInput: false };
const TEXT_ALICE: MacShortcut = { id: "sc2", name: "Text Alice", takesInput: true };
const TWINS: MacShortcut[] = ["sc3", "sc4"].map((id) => ({ id, name: "Backup", takesInput: false }));

/** A server on a Mac whose helper answers from memory and writes down what it was asked to do. */
function setup(options: { platform?: NodeJS.Platform; helper?: boolean; access?: string; waitMs?: number } = {}) {
  const home = testHome(scratch("mac-apps"));
  const store = testStore(join(home.root, "app.sqlite"));
  stores.push(store);
  notePersonTimeZone(store, TEST_USER, "Asia/Shanghai");
  if (options.helper !== false) {
    const file = join(home.root, "server", "Gooko Server.app", "Contents", "MacOS", "gooko-mac-apps");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "");
    chmodSync(file, 0o755);
  }
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  let access = options.access ?? "granted";
  let answerAsk: (() => void) | undefined;
  const macApps = new MacApps(home, {
    platform: options.platform ?? "darwin",
    run: async (_helper, operation, raw) => {
      const input = JSON.parse(raw) as Record<string, unknown>;
      if (operation !== "access") calls.push({ operation, input });
      if (operation === "access") return JSON.stringify({ ok: true, data: { access } });
      if (operation === "ask") {
        await new Promise<void>((resolve) => (answerAsk = resolve));
        return JSON.stringify({ ok: true, data: {} });
      }
      if (access !== "granted") return JSON.stringify({ ok: false, code: "not_allowed", message: access });
      if (operation === "list-shortcuts") return JSON.stringify({ ok: true, data: { shortcuts: [LIGHTS, TEXT_ALICE, ...TWINS] } });
      if (operation === "run-shortcut") return JSON.stringify({ ok: true, data: { result: "done" } });
      const ids = (input.ids ?? [input.id]) as string[];
      const reminders = [MILK, RENT].filter((item) => operation === "list-reminders" || ids.includes(item.id));
      const events = [LUNCH, REVIEW].filter((item) => operation === "list-events" || ids.includes(item.id));
      if (operation === "save-event" && !input.id) events.push({ ...LUNCH, id: "new" });
      return JSON.stringify({ ok: true, data: { reminders, events, total: operation.endsWith("reminders") ? reminders.length : events.length } });
    },
  });
  for (const [id, kind] of [
    [TEST_MAIN, "main"],
    ["s1", "session"],
    ["run-1", "run"],
  ] as const) {
    store.upsertConversation({ id, kind, cwd: home.root, title: id, userId: TEST_USER, ownerConversation: TEST_MAIN, origin: "owner", status: "ready" });
  }
  const asks = new InTurnAsks(store.attention, { waitMs: options.waitMs ?? 5_000, changed: () => undefined });
  const recycled: string[] = [];
  const host = {
    askWaiting: (id: string) => asks.waiting(id),
    waitForAnswer: (id: string, callId: string) => asks.wait(id, callId),
    recycle: async (id: string) => recycled.push(id),
  };
  const ctx = { home, store, host, macApps, activeRuns: new Map() } as unknown as Parameters<typeof handleGookoDialog>[0];
  const call = (method: string, input: Record<string, unknown> = {}, from = TEST_MAIN) =>
    handleGookoDialog(ctx, store.conversation(from)!, method, input) as Promise<Record<string, unknown>>;
  const request = (method: "macApps.get" | "macApps.update" | "macApps.grant" | "macApps.shortcuts.distrust", params: Record<string, unknown> = {}) =>
    handleGookoRequest({ home, store, host, macApps, isDraining: () => false } as unknown as GookoRequestContext, method, params, "k", {
      userId: TEST_USER,
    } as never) as Promise<MacAppsStatus>;
  const turnOn = () => saveSettings(home, { macApps: { reminders: { enabled: true }, calendar: { enabled: true }, shortcuts: { enabled: true } } });
  /** The card waiting now, answered with `answer`. */
  const card = async (answer: string, note?: string) => {
    for (let i = 0; i < 100 && !asks.waiting(TEST_MAIN); i++) await new Promise((resolve) => setTimeout(resolve, 2));
    const callId = asks.waiting(TEST_MAIN);
    assert.ok(callId, "a card waits");
    const [question] = (store.attention.openItems(TEST_MAIN)[0]!.payload as QuestionAttentionPayload).questions;
    asks.answer(TEST_MAIN, callId, [{ question: question!.question, answer }], note);
    store.attention.resolve(callId, "answered", "k");
    return question!;
  };
  const did = () => calls.map((c) => c.operation).filter((operation) => !/^(get|list)-/.test(operation));
  return {
    home,
    store,
    macApps,
    asks,
    calls,
    recycled,
    call,
    request,
    turnOn,
    card,
    did,
    setAccess: (next: string) => (access = next),
    answerAsk: () => answerAsk?.(),
  };
}

test("nothing reaches the Mac until its owner turns an app on, and then only in the conversations they allowed", async () => {
  const { home, call, calls, turnOn } = setup();
  await assert.rejects(call("list_reminders"), /off for this conversation.*Settings → Integrations/);
  await assert.rejects(call("list_calendar_events"), /off for this conversation/);
  saveSettings(home, { macApps: { reminders: { enabled: true } } });
  await call("list_reminders");
  await assert.rejects(call("list_calendar_events"), /off for this conversation/);
  turnOn();
  await assert.rejects(call("list_reminders", {}, "s1"), /off for this conversation/);
  await assert.rejects(call("list_calendar_events", {}, "run-1"), /off for this conversation/);
  assert.deepEqual(
    calls.map((c) => c.operation),
    ["list-reminders"],
  );
});

test("the tools are the owner's alone, whatever the switches say", async () => {
  const { home, store, macApps, turnOn, call } = setup();
  turnOn();
  const bob = store.accounts.createMember("Bob");
  const theirs = mainOf(bob.id);
  store.upsertConversation({ id: theirs, kind: "main", cwd: home.root, title: "Bob", userId: bob.id, ownerConversation: theirs, status: "ready" });
  await assert.rejects(call("list_calendar_events", {}, theirs), /owner's/);
  const launch = (id: string, apps: Pick<MacApps, "unavailable"> = macApps) =>
    buildLaunch({ home, store, activeRunSchedule: () => undefined, sessionPort: () => undefined, macApps: apps }, store.conversation(id)!);
  assert.equal((await launch(TEST_MAIN)).env?.GOOKO_MAC_APPS, "reminders,calendar,shortcuts");
  assert.equal((await launch("s1")).env?.GOOKO_MAC_APPS, undefined);
  assert.equal((await launch(theirs)).env?.GOOKO_MAC_APPS, undefined);
  assert.equal((await launch(TEST_MAIN, { unavailable: "mac" })).env?.GOOKO_MAC_APPS, undefined);
});

test("a server that is not on a Mac, or whose Gooko.app is older, says so and keeps the switches off", async () => {
  for (const [options, unavailable] of [
    [{ platform: "linux" }, "mac"],
    [{ helper: false }, "app"],
  ] as const) {
    const { home, request, calls, call, turnOn } = setup(options);
    assert.equal((await request("macApps.get")).unavailable, unavailable);
    await assert.rejects(request("macApps.update", { reminders: { enabled: true } }), zhError(/用不了 Mac 应用/));
    assert.equal(loadSettings(home).macApps.reminders.enabled, false);
    // Turned on before the home moved to such a server.
    turnOn();
    await assert.rejects(call("list_reminders"), unavailable === "mac" ? /server to run on a Mac/ : /newer Gooko\.app/);
    assert.deepEqual(calls, []);
  }
});

test("turning an app on has macOS ask once, and the conversations start again with the tools", async () => {
  const { request, did, setAccess, answerAsk, recycled, call } = setup({ access: "undecided" });
  const on = await request("macApps.update", { calendar: { enabled: true } });
  assert.deepEqual(on.apps.calendar, { settings: { enabled: true, scopes: { main: true, session: false, run: false } }, access: "undecided", asking: true });
  assert.equal(on.apps.reminders.settings.enabled, false);
  // Off for sessions, so theirs go on as they are.
  assert.deepEqual(recycled, [TEST_MAIN]);
  await request("macApps.grant", { app: "calendar" });
  assert.deepEqual(did(), ["ask"]);
  await assert.rejects(call("list_calendar_events"), /has not asked about Calendar yet/);
  setAccess("denied");
  answerAsk();
  const denied = await request("macApps.get");
  assert.equal(denied.apps.calendar.access, "denied");
  assert.equal(denied.apps.calendar.asking, undefined);
  await assert.rejects(call("list_calendar_events"), /System Settings → Privacy & Security → Calendars/);
  // Its scopes change by themselves, without macOS asking again.
  const scoped = await request("macApps.update", { calendar: { scopes: { session: true } } });
  assert.deepEqual(scoped.apps.calendar.settings, { enabled: true, scopes: { main: true, session: true, run: false } });
  assert.deepEqual(did(), ["ask"]);
});

test("a deletion happens after the person's yes on a card about what is really there, and only then", async () => {
  const { call, card, did, calls, turnOn } = setup();
  turnOn();
  const yes = call("delete_reminder", { callId: "c1", ids: ["r1"] });
  const question = await card("Delete");
  assert.match(question.question, /Buy milk/);
  assert.deepEqual(
    question.facts?.map((fact) => fact.value),
    ["Home", "Dec 25, 2026"],
  );
  assert.deepEqual(await yes, { ok: true, done: true, deleted: ["Buy milk"] });
  assert.deepEqual(calls.at(-1), { operation: "delete-reminders", input: { ids: ["r1"] } });

  for (const [answer, note] of [["Keep"], ["Delete, only the second"], ["Delete", "wait, not this one"]] as const) {
    const no = call("delete_calendar_event", { callId: `no-${answer}-${note}`, id: "e2" });
    await card(answer, note);
    assert.equal((await no).done, false, answer);
  }
  assert.deepEqual(did(), ["delete-reminders"]);
});

test("written past, unanswered or stopped, a deletion does not happen, and its card is gone", async () => {
  const { call, did, store, asks, turnOn } = setup({ waitMs: 40 });
  turnOn();
  const unanswered = await within(call("delete_reminder", { callId: "c1", ids: ["r1", "r2"] }), 2_000, "the wait to end");
  assert.equal(unanswered.done, false);
  assert.equal(unanswered.status, "unanswered");
  assert.equal(store.attention.hasOpen(TEST_MAIN), false);
  for (const resolution of ["superseded", "cancelled"] as const) {
    const pending = call("delete_calendar_event", { callId: resolution, id: "e1" });
    for (let i = 0; i < 20 && !asks.waiting(TEST_MAIN); i++) await new Promise((resolve) => setTimeout(resolve, 1));
    store.attention.resolve(resolution, resolution, "k");
    assert.equal((await pending).status, resolution);
  }
  // Its Pi is gone while the card is still open: nobody is left to do what a late "Delete" says.
  const dropped = call("delete_calendar_event", { callId: "dropped", id: "e1" });
  for (let i = 0; i < 20 && !asks.waiting(TEST_MAIN); i++) await new Promise((resolve) => setTimeout(resolve, 1));
  asks.drop(TEST_MAIN);
  assert.equal((await dropped).status, "cancelled");
  assert.equal(store.attention.hasOpen(TEST_MAIN), false);
  assert.deepEqual(did(), []);
});

test("an app turned off while the card waited stays untouched", async () => {
  const { home, call, card, did, turnOn } = setup();
  turnOn();
  const pending = call("delete_reminder", { callId: "c1", ids: ["r1"] });
  const refused = assert.rejects(pending, /off for this conversation/);
  saveSettings(home, { macApps: { reminders: { enabled: false } } });
  await card("Delete");
  await refused;
  assert.deepEqual(did(), []);
});

test("changing an event asks first when other people are in it, and never in a background run", async () => {
  const { home, call, card, did, turnOn } = setup();
  turnOn();
  await call("save_calendar_event", { callId: "c1", id: "e1", title: "Late lunch" });
  await call("save_calendar_event", { callId: "c2", title: "Dentist", start: "2026-12-26T09:00" });
  assert.deepEqual(did(), ["save-event", "save-event"]);
  const declined = call("save_calendar_event", { callId: "c3", id: "e2", start: "2026-12-26T09:00" });
  const question = await card("Leave as is");
  assert.ok(question.facts?.some((fact) => fact.value.includes("Alice, Bob")));
  assert.equal((await declined).ok, false);
  assert.match(question.context ?? "", /Only this one is changed/);
  // How it repeats is of all that follow, also when nothing says `following`.
  for (const change of [{ following: true, notes: "Bring the plan" }, { repeat: "weekly" }]) {
    const wider = call("save_calendar_event", { callId: `wide-${"repeat" in change}`, id: "e2", ...change });
    const asked = await card("Leave as is");
    assert.match(asked.context ?? "", /all later ones are changed/);
    if ("notes" in change) assert.ok(asked.facts?.some((fact) => fact.value.includes("Bring the plan")));
    await wider;
  }
  saveSettings(home, { macApps: { calendar: { enabled: true, scopes: { main: true, session: false, run: true } } } });
  await assert.rejects(call("save_calendar_event", { callId: "c4", id: "e2", title: "Moved" }, "run-1"), /background run/);
  assert.deepEqual(did(), ["save-event", "save-event"]);
});

test("a shortcut runs after a yes each time, until its owner lets that one always run, and asks again once they take it back", async () => {
  const { home, call, card, calls, request } = setup();
  saveSettings(home, { macApps: { shortcuts: { enabled: true, scopes: { run: true } } } });
  const ran = () => calls.filter((c) => c.operation === "run-shortcut").map((c) => c.input);

  const refused = call("run_shortcut", { callId: "c1", name: "Text Alice", input: "On my way" });
  const question = await card("Don’t run");
  assert.deepEqual(
    question.facts?.map((fact) => fact.value),
    ["On my way"],
  );
  assert.equal((await refused).done, false);
  assert.deepEqual(ran(), []);
  // What is sent is what was read: whole, or with how much is not shown.
  for (const [callId, input] of [
    ["long", "word ".repeat(150).trim()],
    ["longer", "x".repeat(3_000)],
  ] as const) {
    const unsaid = call("run_shortcut", { callId, name: "Text Alice", input });
    const shown = (await card("Don’t run")).facts?.[0]?.value ?? "";
    if (callId === "long") assert.equal(shown, input);
    else assert.match(shown, /3000 characters in all, the first 940 shown\)$/);
    await unsaid;
  }

  const once = call("run_shortcut", { callId: "c2", name: "text alice", input: "On my way" });
  await card("Run");
  assert.deepEqual(await once, { ok: true, done: true, ran: "Text Alice", result: "done" });
  assert.deepEqual(ran(), [{ id: "sc2", text: "On my way" }]);
  await assert.rejects(call("run_shortcut", { callId: "c3", name: "Text Alice" }, "run-1"), /Nobody is there to say yes/);

  const always = call("run_shortcut", { callId: "c4", name: "Lights off" });
  await card("Always run this one");
  await always;
  await call("run_shortcut", { callId: "c5", name: "Lights off" });
  await call("run_shortcut", { callId: "c6", name: "Lights off" }, "run-1");
  assert.equal(ran().length, 4);
  // Of that one only.
  await assert.rejects(call("run_shortcut", { callId: "c7", name: "Text Alice" }, "run-1"), /Nobody is there to say yes/);

  assert.deepEqual((await request("macApps.shortcuts.distrust", { id: "sc1" })).trustedShortcuts, []);
  await assert.rejects(call("run_shortcut", { callId: "c8", name: "Lights off" }, "run-1"), /Nobody is there to say yes/);
});

test("a shortcut that is not there, or whose name several have, is never guessed", async () => {
  const { call, did, turnOn } = setup();
  turnOn();
  await assert.rejects(call("run_shortcut", { callId: "c1", name: "Lights" }), /no shortcut “Lights”/);
  await assert.rejects(call("run_shortcut", { callId: "c2", name: "Backup" }), /sc3, sc4/);
  await assert.rejects(call("run_shortcut", { callId: "c3", name: "Lights off", id: "sc2" }), /no shortcut/);
  assert.deepEqual(did(), []);
});

test("dates are the person's: their clock, whole days to the last second, offsets as given", async () => {
  const { call, calls, turnOn } = setup();
  turnOn();
  const at = (iso: string) => Date.parse(iso) / 1000;
  const sent = async (method: string, input: Record<string, unknown>) => {
    await call(method, { callId: "c", ...input });
    return calls.at(-1)!.input;
  };
  const list = await sent("list_calendar_events", { since: "2026-12-24", until: "2026-12-25" });
  assert.deepEqual([list.from, list.to], [at("2026-12-24T00:00+08:00"), at("2026-12-25T23:59:59+08:00")]);
  assert.deepEqual((await sent("save_reminder", { title: "Call", due: "2026-12-24T09:30" })).due, { at: at("2026-12-24T09:30+08:00"), zone: "Asia/Shanghai" });
  assert.deepEqual((await sent("save_reminder", { title: "Call", due: "2026-12-24T09:30-05:00" })).due, {
    at: at("2026-12-24T09:30-05:00"),
    zone: "Asia/Shanghai",
  });
  assert.deepEqual((await sent("save_reminder", { title: "Call", due: "2026-12-24" })).due, { day: "2026-12-24" });
  assert.equal((await sent("save_reminder", { id: "r1", due: "" })).noDue, true);
  const { items } = (await call("list_calendar_events")) as { items: { start: string }[] };
  assert.equal(items[0]!.start, "2026-12-24T12:00+08:00");
  for (const due of ["2026-02-30", "2026-12-24T25:00", "tomorrow"]) await assert.rejects(call("save_reminder", { title: "Call", due }), /due must be/);
  await assert.rejects(call("save_calendar_event", { title: "Trip", start: "2026-12-26", end: "2026-12-25" }), /end must be after start/);
});

test("a wall-clock time around a clock change is the moment that clock shows it", () => {
  const zone = "America/New_York";
  const shown = (local: string) => localIso(wallClockTime(local, zone)!, zone);
  assert.equal(shown("2026-03-08T01:30"), "2026-03-08T01:30-05:00");
  assert.equal(shown("2026-03-08T02:30"), "2026-03-08T03:30-04:00");
  assert.equal(shown("2026-03-08T03:30"), "2026-03-08T03:30-04:00");
  assert.equal(shown("2026-11-01T01:30"), "2026-11-01T01:30-04:00");
  assert.equal(shown("2026-11-01T02:30"), "2026-11-01T02:30-05:00");
});
