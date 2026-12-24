// What an owner's conversation does with the Mac's Reminders, Calendar and Shortcuts (`list_reminders` … `run_shortcut`).
// Checked on every call: the switch and its scope (Settings), then what macOS allows. A deletion, and a change to an
// event with other people in it (they get mail), is asked on a card first, worded from what is really there, never from
// what the model says about it. So is running a shortcut, which may do anything (send a message, open a door) and says
// nowhere what: until the owner answers that this one may always run.

import { type Confirmation, confirmInTurn } from "../conversation-asks.ts";
import type { ConversationHost } from "../conversations.ts";
import { isAutomationAllowed, makeParamHelpers } from "../gooko/helpers.ts";
import type { GookoHome } from "../home.ts";
import { hostDisplayName } from "../hostname.ts";
import { type ClientLanguage, localizer } from "../local-text.ts";
import type { MacAppId } from "../protocol.ts";
import { clientUiLanguage } from "../reply-language.ts";
import { DEFAULT_TIMEZONE } from "../routines/cron.ts";
import { loadSettings, saveSettings } from "../settings.ts";
import { CONFIRMATION_FACT_CHARS } from "../shared/ask-questions.ts";
import { cut } from "../shared/message-format.ts";
import type { ConversationRow, Store } from "../store.ts";
import { calendarDay, localIso, personTimeZone, wallClockTime } from "../time-zone.ts";
import { MacAppRefused, type MacApps, type MacData, type MacEvent, type MacReminder, type MacShortcut, type MacWhen, RUN_MS } from "./helper.ts";

export interface MacAppsDialogContext {
  readonly home: GookoHome;
  readonly store: Store;
  readonly host: Pick<ConversationHost, "askWaiting" | "waitForAnswer">;
  readonly macApps: Pick<MacApps, "call" | "unavailable">;
}

type Input = Readonly<Record<string, unknown>>;

const APP_NAMES: Readonly<Record<MacAppId, string>> = { reminders: "Reminders", calendar: "Calendar", shortcuts: "Shortcuts" };
const APP_OF: Readonly<Record<string, MacAppId>> = {
  list_reminders: "reminders",
  save_reminder: "reminders",
  delete_reminder: "reminders",
  list_calendar_events: "calendar",
  save_calendar_event: "calendar",
  delete_calendar_event: "calendar",
  list_shortcuts: "shortcuts",
  run_shortcut: "shortcuts",
};
const DAY_MS = 86_400_000;
const PRIORITIES = { none: 0, high: 1, medium: 5, low: 9 } as const;
const REPEATS = ["none", "daily", "weekly", "monthly", "yearly"] as const;
/** Of an event or reminder in a list (an invitation's notes run to pages); one item alone comes whole. */
const LISTED_ATTENDEES = 5;
const LISTED_NOTES = 200;
/** Of what a shortcut gave back. */
const MAX_RESULT = 20_000;
const MAX_SHORTCUTS = 200;
/** As many as a card can name. */
const MAX_DELETED = 10;

export async function handleMacAppsDialog(ctx: MacAppsDialogContext, row: ConversationRow, method: string, input: Input): Promise<unknown> {
  const app = APP_OF[method];
  if (!app) throw new Error(`unknown method ${method}`);
  const zone = personTimeZone(ctx.store, row.userId) ?? DEFAULT_TIMEZONE;
  const checked = () => assertAllowed(ctx, row, app);
  checked();
  const words = cardWords(clientUiLanguage(ctx.store, row.userId), zone);
  // It may have been turned off while the card waited.
  const confirm = async (card: Confirmation) => {
    const no = await confirmInTurn(ctx, row, typeof input.callId === "string" ? input.callId : "", card);
    if (!no) checked();
    return no;
  };
  const { str, bool } = makeParamHelpers(input);
  const text = (key: string) => str(key)?.trim();
  const id = text("id") || undefined;
  const call = ctx.macApps.call.bind(ctx.macApps);
  try {
    switch (method) {
      case "list_reminders": {
        const data = await call("list-reminders", {
          place: text("list") || undefined,
          query: text("query") || undefined,
          completed: bool("completed"),
          ...range(text("since"), text("until"), zone),
          limit: limit(input.limit),
        });
        return { ok: true, lists: placeNames(data), ...found(data, data.reminders ?? [], (item, whole) => reminderView(item, zone, whole)) };
      }
      case "save_reminder": {
        const title = text("title");
        if (!id && !title) throw new Error("title is required for a new reminder");
        if (title === "") throw new Error("title must not be empty");
        const due = text("due");
        const priority = oneOf(text("priority"), ["none", "low", "medium", "high"], "priority");
        const data = await call("save-reminder", {
          id,
          title,
          notes: text("notes"),
          place: text("list") || undefined,
          ...(due === undefined ? {} : due === "" ? { noDue: true } : { due: when(due, zone, "due") }),
          priority: priority && PRIORITIES[priority],
          repeat: oneOf(text("repeat"), REPEATS, "repeat"),
          completed: bool("completed"),
        });
        return { ok: true, reminder: data.reminders?.[0] && reminderView(data.reminders[0], zone, true) };
      }
      case "delete_reminder": {
        const ids = [...new Set(Array.isArray(input.ids) ? input.ids.filter((v): v is string => typeof v === "string" && v !== "") : [])];
        if (ids.length === 0 || ids.length > MAX_DELETED) throw new Error(`ids must name 1–${MAX_DELETED} reminders`);
        const { reminders = [] } = await call("get-reminders", { ids });
        const no = await confirm(words.deleteReminders(reminders));
        if (no) return no;
        await call("delete-reminders", { ids });
        return { ok: true, done: true, deleted: reminders.map((item) => item.title) };
      }
      case "list_calendar_events": {
        const { from: start = 0, to = start + (7 * DAY_MS) / 1000 } = range(text("since") || calendarDay(Date.now(), zone), text("until"), zone);
        const data = await call("list-events", {
          from: start,
          to,
          place: text("calendar") || undefined,
          query: text("query") || undefined,
          limit: limit(input.limit),
        });
        return { ok: true, calendars: placeNames(data), ...found(data, data.events ?? [], (item, whole) => eventView(item, zone, whole)) };
      }
      case "save_calendar_event": {
        const change = eventChange(input, text, zone);
        const before = id ? (await call("get-event", { id })).events?.[0] : undefined;
        if (before?.attendees.length) {
          const no = await confirm(words.changeEvent(before, change));
          // Not a success: the step in the chat says "Saved event" otherwise.
          if (no) return { ...no, ok: false };
        }
        const data = await call("save-event", { id, ...change });
        return { ok: true, done: true, event: data.events?.[0] && eventView(data.events[0], zone, true) };
      }
      case "delete_calendar_event": {
        if (!id) throw new Error("id is required");
        const following = input.following === true;
        const event = (await call("get-event", { id })).events?.[0];
        if (!event) throw new Error(`no event with id ${id}`);
        const no = await confirm(words.deleteEvent(event, following));
        if (no) return no;
        await call("delete-event", { id, following });
        return { ok: true, done: true, deleted: event.title };
      }
      case "list_shortcuts": {
        const query = text("query")?.toLowerCase();
        const trusted = trustedShortcuts(ctx);
        const all = ((await call("list-shortcuts")).shortcuts ?? []).filter((shortcut) => !query || shortcut.name.toLowerCase().includes(query));
        return {
          ok: true,
          shortcuts: all.slice(0, MAX_SHORTCUTS).map((shortcut) => ({
            id: shortcut.id,
            name: shortcut.name,
            takes_input: shortcut.takesInput || undefined,
            runs_without_asking: trusted.has(shortcut.id) || undefined,
          })),
          ...(all.length > MAX_SHORTCUTS ? { total: all.length, note: "Not all of them: give a query." } : {}),
        };
      }
      case "run_shortcut": {
        const shortcut = pickShortcut((await call("list-shortcuts")).shortcuts ?? [], text("name"), id);
        const given = str("input") || undefined;
        if (given && !shortcut.takesInput) throw new Error(`“${shortcut.name}” takes no input: run it without`);
        if (!trustedShortcuts(ctx).has(shortcut.id)) {
          if (row.kind === "run")
            throw new Error(`Nobody is there to say yes to “${shortcut.name}” in a background run: only shortcuts your person chose to always allow run here.`);
          const no = await confirm(words.runShortcut(shortcut, given, () => trustShortcut(ctx, shortcut)));
          if (no) return { ...no, ok: false };
        }
        const { result, unreadable } = await call("run-shortcut", { id: shortcut.id, text: given }, RUN_MS);
        return {
          ok: true,
          done: true,
          ran: shortcut.name,
          ...(result ? { result: cut(result, MAX_RESULT) } : {}),
          ...(unreadable ? { note: "It gave back something that is not text (a picture or a document): you cannot read it." } : {}),
        };
      }
      default:
        throw new Error(`unknown method ${method}`);
    }
  } catch (error) {
    if (error instanceof MacAppRefused) throw new Error(refusedByMac(app, error.access));
    throw error;
  }
}

function assertAllowed(ctx: MacAppsDialogContext, row: ConversationRow, app: MacAppId): void {
  if (!isAutomationAllowed(loadSettings(ctx.home).macApps[app], row.kind)) {
    throw new Error(`${APP_NAMES[app]} is off for this conversation. Your person can turn it on in Gooko's Settings → Integrations.`);
  }
  const { unavailable } = ctx.macApps;
  if (unavailable === "mac") throw new Error(`${APP_NAMES[app]} needs the Gooko server to run on a Mac, and this one does not.`);
  if (unavailable) throw new Error(`${APP_NAMES[app]} needs a newer Gooko.app on the server's Mac: your person can update it there.`);
}

const trustedShortcuts = (ctx: MacAppsDialogContext): ReadonlySet<string> => new Set(loadSettings(ctx.home).trustedShortcuts.map((shortcut) => shortcut.id));

function trustShortcut(ctx: MacAppsDialogContext, { id, name }: MacShortcut): void {
  saveSettings(ctx.home, { trustedShortcuts: [...loadSettings(ctx.home).trustedShortcuts.filter((shortcut) => shortcut.id !== id), { id, name }] });
}

/** By name as the person says it; several may share one, then by id. */
function pickShortcut(all: readonly MacShortcut[], name: string | undefined, id: string | undefined): MacShortcut {
  if (!name) throw new Error("name is required");
  const same = all.filter((shortcut) => shortcut.name.toLowerCase() === name.toLowerCase());
  const found = id ? same.filter((shortcut) => shortcut.id === id) : same;
  if (found.length === 1) return found[0]!;
  if (found.length === 0) throw new Error(`no shortcut “${name}”${id ? ` with id ${id}` : ""}: look with list_shortcuts`);
  throw new Error(`${found.length} shortcuts are named “${name}”: give the id too (${found.map((shortcut) => shortcut.id).join(", ")})`);
}

/** Where macOS keeps the switch, in Privacy & Security. */
const PRIVACY_PAGE: Readonly<Record<MacAppId, string>> = {
  reminders: "Reminders, turn on Gooko",
  calendar: "Calendars, turn on Gooko with Full Access",
  shortcuts: "Automation, turn on Shortcuts Events under Gooko",
};

function refusedByMac(app: MacAppId, access: string): string {
  const name = APP_NAMES[app];
  if (access === "restricted") return `macOS on ${hostDisplayName()} does not allow access to ${name} (a device profile or Screen Time restricts it).`;
  if (access === "undecided")
    return `macOS has not asked about ${name} yet: your person opens Gooko's Settings → Integrations and allows it there; the question appears on ${hostDisplayName()}'s screen.`;
  return `macOS refuses Gooko access to ${name}. Your person can allow it on ${hostDisplayName()}: System Settings → Privacy & Security → ${PRIVACY_PAGE[app]}.`;
}

// Dates: a day, a time on the person's own clock, or a moment with its offset.

function when(raw: string, zone: string, key: string): MacWhen {
  const invalid = () => new Error(`${key} must be YYYY-MM-DD, YYYY-MM-DDTHH:mm (your person's time, ${zone}), or that with an offset`);
  if (/^\d{4}-\d\d-\d\d$/.test(raw)) {
    if (wallClockTime(`${raw}T00:00`, zone) === undefined) throw invalid();
    return { day: raw };
  }
  const parts = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d)(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/.exec(raw);
  if (!parts) throw invalid();
  const [, day, time, offset] = parts;
  // Date.parse would take a day that does not exist into the next month.
  const local = wallClockTime(`${day}T${time}`, offset ? "UTC" : zone);
  const at = local !== undefined && offset ? Date.parse(`${day}T${time}${offset}`) : local;
  if (at === undefined || Number.isNaN(at)) throw invalid();
  return { at: at / 1000, zone };
}

/** From the first second of `since` to the last one of `until` when they are days, or between the two moments; in seconds, as the helper takes them. */
function range(since: string | undefined, until: string | undefined, zone: string): { from?: number; to?: number } {
  const bound = (raw: string, key: string, last: boolean) => {
    const value = when(raw, zone, key);
    if ("at" in value) return value.at;
    const midnight = (day: string) => wallClockTime(`${day}T00:00`, zone)! / 1000;
    return last ? midnight(new Date(Date.parse(value.day) + DAY_MS).toISOString().slice(0, 10)) - 1 : midnight(value.day);
  };
  return { ...(since ? { from: bound(since, "since", false) } : {}), ...(until ? { to: bound(until, "until", true) } : {}) };
}

const whenText = (value: MacWhen, zone: string) => ("day" in value ? value.day : localIso(value.at * 1000, zone));

function limit(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(1, Math.min(100, Math.floor(raw))) : 50;
}

function oneOf<const T extends string>(raw: string | undefined, allowed: readonly T[], key: string): T | undefined {
  if (raw === undefined) return undefined;
  const name = allowed.find((option) => option === raw);
  if (!name) throw new Error(`${key} must be one of ${allowed.join(", ")}`);
  return name;
}

interface EventChange {
  readonly title?: string;
  readonly start?: MacWhen;
  readonly end?: MacWhen;
  readonly place?: string;
  readonly location?: string;
  readonly notes?: string;
  readonly alertMinutes?: number;
  readonly repeat?: string;
  readonly following?: boolean;
}

function eventChange(input: Input, text: (key: string) => string | undefined, zone: string): EventChange {
  const title = text("title");
  const [start, end] = (["start", "end"] as const).map((key) => {
    const raw = text(key);
    return raw ? when(raw, zone, key) : undefined;
  });
  if (!text("id") && (!title || !start)) throw new Error("title and start are required for a new event");
  if (title === "") throw new Error("title must not be empty");
  if (start && end) {
    if ("day" in start !== "day" in end) throw new Error("start and end must both be days or both be times");
    if ("day" in start && "day" in end ? end.day < start.day : "at" in start && "at" in end && end.at <= start.at) throw new Error("end must be after start");
  }
  return {
    title,
    start,
    end,
    place: text("calendar") || undefined,
    location: text("location"),
    notes: text("notes"),
    alertMinutes: typeof input.alert_minutes === "number" ? Math.round(input.alert_minutes) : undefined,
    repeat: oneOf(text("repeat"), REPEATS, "repeat"),
    following: input.following === true,
  };
}

// What the model reads.

const placeNames = (data: MacData) =>
  (data.places ?? []).map((place) => `${place.name}${place.isDefault ? " (default)" : ""}${place.writable ? "" : " (read-only)"}`);

function found<T>(data: MacData, items: readonly T[], view: (item: T, whole: boolean) => unknown) {
  const total = data.total ?? items.length;
  return {
    items: items.map((item) => view(item, items.length === 1)),
    ...(total > items.length ? { total, note: "Not all of them: narrow the dates or the query." } : {}),
  };
}

const shortNotes = (notes: string | undefined, whole: boolean) => (notes === undefined || whole ? notes : cut(notes, LISTED_NOTES));

function reminderView(item: MacReminder, zone: string, whole: boolean) {
  const priority = item.priority === undefined ? undefined : item.priority < 5 ? "high" : item.priority === 5 ? "medium" : "low";
  return {
    id: item.id,
    title: item.title,
    list: item.list,
    due: item.due && whenText(item.due, zone),
    priority,
    notes: shortNotes(item.notes, whole),
    completed: item.completed || undefined,
    completed_at: item.completedAt === undefined ? undefined : localIso(item.completedAt * 1000, zone),
    repeats: item.repeats || undefined,
  };
}

function eventView(item: MacEvent, zone: string, whole: boolean) {
  return {
    id: item.id,
    title: item.title,
    calendar: item.calendar,
    start: whenText(item.start, zone),
    end: whenText(item.end, zone),
    location: item.location,
    notes: shortNotes(item.notes, whole),
    attendees: item.attendees.length ? item.attendees.slice(0, whole ? undefined : LISTED_ATTENDEES) : undefined,
    more_attendees: whole ? undefined : Math.max(0, item.attendees.length - LISTED_ATTENDEES) || undefined,
    repeats: item.repeats || undefined,
    read_only: item.writable ? undefined : true,
  };
}

// What the person reads on the card.

function cardWords(language: ClientLanguage | undefined, zone: string) {
  const say = localizer(language);
  const date = (value: MacWhen) =>
    "day" in value
      ? new Date(`${value.day}T00:00:00Z`).toLocaleDateString(say.language ?? "en", { dateStyle: "medium", timeZone: "UTC" })
      : new Date(value.at * 1000).toLocaleString(say.language ?? "en", { dateStyle: "medium", timeStyle: "short", timeZone: zone });
  const short = (title: string, max = 60) => cut(title, max);
  const quoted = (title: string, max?: number) => say(`“${short(title, max)}”`, `「${short(title, max)}」`);
  const people = (event: MacEvent) => {
    const names = event.attendees.slice(0, 3).join(say(", ", "、"));
    const more = event.attendees.length - 3;
    return more > 0 ? say(`${names} and ${more} more`, `${names} 等 ${event.attendees.length} 人`) : names;
  };
  /** What is sent as it is: shown whole, or with how much of it is not shown. */
  const whole = (text: string) => {
    const shown = CONFIRMATION_FACT_CHARS - 60;
    if (text.length <= CONFIRMATION_FACT_CHARS) return text;
    return `${cut(text, shown)}${say(` (${text.length} characters in all, the first ${shown} shown)`, `（共 ${text.length} 字，仅显示前 ${shown} 字）`)}`;
  };
  /** One line on its own, or full sentences one after the other. */
  const prose = (parts: readonly (string | false | undefined)[]) => {
    const said = parts.filter((part): part is string => Boolean(part));
    const stop = say.language === "zh-CN" ? "。" : ". ";
    return said.length > 1
      ? said
          .map((part) => `${part}${stop}`)
          .join("")
          .trimEnd()
      : said[0];
  };
  const eventFacts = (event: MacEvent) => [
    { label: say("When", "时间"), value: date(event.start) },
    event.attendees.length ? { label: say("Invited", "受邀人"), value: people(event) } : { label: say("Calendar", "日历"), value: event.calendar },
  ];
  const told = say("The people invited may be notified", "可能会通知受邀人");
  const buttons = { yes: say("Delete", "删除"), no: say("Keep", "保留") };
  return {
    deleteReminders(items: readonly MacReminder[]): Confirmation {
      const [only, ...others] = items;
      const repeats = items.some((item) => item.repeats) ? say("Repeating reminders stop for good", "重复的提醒之后也不会再出现") : undefined;
      if (only && others.length === 0) {
        return {
          ...buttons,
          question: say(`Delete the reminder ${quoted(only.title)}?`, `删除提醒${quoted(only.title)}？`),
          context: repeats,
          facts: [{ label: say("List", "列表"), value: only.list }, ...(only.due ? [{ label: say("Due", "截止"), value: date(only.due) }] : [])],
        };
      }
      return {
        ...buttons,
        question: say(`Delete ${items.length} reminders?`, `删除 ${items.length} 条提醒？`),
        context: prose([items.map((item) => quoted(item.title, 28)).join(say.language === "zh-CN" ? "" : ", "), repeats]),
      };
    },
    deleteEvent(event: MacEvent, following: boolean): Confirmation {
      const reach = following
        ? say("This one and all later ones are deleted", "这一次及之后的重复日程都会删除")
        : say("Only this one is deleted, not the other repeats", "只删除这一次，其余重复日程保留");
      return {
        question: say(`Delete the event ${quoted(event.title)}?`, `删除日程${quoted(event.title)}？`),
        context: prose([event.repeats && reach, event.attendees.length > 0 && told]),
        facts: eventFacts(event),
        ...buttons,
      };
    },
    runShortcut(shortcut: MacShortcut, given: string | undefined, remember: () => void): Confirmation {
      return {
        question: say(`Run the shortcut ${quoted(shortcut.name)}?`, `运行快捷指令${quoted(shortcut.name)}？`),
        facts: given ? [{ label: say("Input", "输入"), value: whole(given) }] : [],
        yes: say("Run", "运行"),
        always: { label: say("Always run this one", "以后都直接运行"), remember },
        no: say("Don’t run", "不运行"),
      };
    },
    changeEvent(event: MacEvent, change: EventChange): Confirmation {
      const parts = [
        change.title !== undefined && say(`title: ${short(change.title)}`, `标题：${short(change.title)}`),
        change.start && say(`start: ${date(change.start)}`, `开始：${date(change.start)}`),
        change.end && say(`end: ${date(change.end)}`, `结束：${date(change.end)}`),
        change.location !== undefined && say(`place: ${short(change.location) || "none"}`, `地点：${short(change.location) || "无"}`),
        change.place && say(`calendar: ${short(change.place)}`, `日历：${short(change.place)}`),
        change.notes !== undefined && say(`notes: ${short(change.notes, 300) || "none"}`, `备注：${short(change.notes, 300) || "无"}`),
        change.repeat && say("how it repeats", "重复方式"),
        change.alertMinutes !== undefined && say("alert", "提醒时间"),
      ].filter(Boolean);
      const reach =
        change.following || change.repeat
          ? say("This one and all later ones are changed", "这一次及之后的重复日程都会修改")
          : say("Only this one is changed, not the other repeats", "只修改这一次，其余重复日程不变");
      return {
        question: say(`Change the event ${quoted(event.title)}?`, `修改日程${quoted(event.title)}？`),
        context: prose([event.repeats && reach, told]),
        facts: [...eventFacts(event), { label: say("Change", "改动"), value: parts.join(say("; ", "；")) }],
        yes: say("Change", "修改"),
        no: say("Leave as is", "不修改"),
      };
    },
  };
}
