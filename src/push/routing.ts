// The decision about a notice, pure (docs/plans/2026-12-20-push-notices.md, D2): what a new event makes of it
// (`raise`), which desktops show it and what its phones do (`plan`), how loud (`level`), and when it has been seen
// (`seen`). src/push/service.ts carries the decision out.
import type { ClientPresenceState, DesktopNotification, DevicePlatform } from "../protocol.ts";
import type { AlertLevel, PushNotificationKind } from "./crypto.ts";
import type { Notice } from "./ledger.ts";

/** Where an emergency came from: a routine its person asked to hear from at once, or an agent's own judgment (capped). */
export type TimeSensitiveSource = "agreed" | "judged";

export interface PushNotifyEvent {
  readonly userId: string;
  readonly conversationId: string;
  readonly conversationKind: "main" | "assistant" | "session";
  readonly senderId: string;
  readonly title: string;
  readonly body: string;
  readonly kind: PushNotificationKind;
  /** Online client device id that initiated this turn, if any. */
  readonly initiatorDeviceId?: string;
  /** Platform of the client that initiated this turn, if any. */
  readonly initiatorPlatform?: DevicePlatform;
  /** An emergency: loud in quiet hours too, and the phone does not wait. */
  readonly timeSensitive?: TimeSensitiveSource;
  /** What this tells of: `ask:<callId>` an in-turn card, `turn:<fromSeq>` a turn's end, `run:<runId>` a routine's result. */
  readonly subject?: string;
  /** The cards a turn's end parked on (`ask:<callId>`): nothing new when all of them were told (src/push/routing.ts `raise`). */
  readonly covers?: readonly string[];
}

export interface ClientPresenceSnapshot {
  readonly deviceId: string;
  readonly platform: DevicePlatform;
  readonly state: ClientPresenceState;
  /** The conversation on screen while `focused`; `null` otherwise, and when focused on something else (Home, Settings). */
  readonly conversationId: string | null;
  readonly canNotify: boolean;
  /** Connected over loopback: the app on the host Mac itself (only shown in the log; src/push/triggers.ts has already
   * counted it `away` when only computer control has been at the host). */
  readonly isLocal?: boolean;
}

export interface PushClientPresence {
  readonly devicesForUser: (userId: string) => readonly ClientPresenceSnapshot[];
  /** Shows a notification on one connected desktop app (a `notify` message on its sockets). */
  readonly notifyDesktop?: (deviceId: string, notification: DesktopNotification) => void;
}

export const isDesktopPlatform = (platform: DevicePlatform): boolean => platform === "macos" || platform === "windows" || platform === "linux";

const isFocusedOnConversation = (device: ClientPresenceSnapshot, conversationId: string): boolean =>
  device.state === "focused" && device.conversationId === conversationId;

/**
 * Whether the person is at a desktop: Gooko in front, or another app in front with Gooko's notifications on. While so, a
 * notice a desktop has waits there and reaches the phone only once they leave it (locked, idle, disconnected), as Slack does.
 */
const desktopInUse = (devices: readonly ClientPresenceSnapshot[]): boolean =>
  devices.some((d) => isDesktopPlatform(d.platform) && (d.state === "focused" || (d.state === "present" && d.canNotify)));

/** Someone has the conversation on screen, on any device. */
const anyoneLooking = (devices: readonly ClientPresenceSnapshot[], conversationId: string): boolean =>
  devices.some((d) => isFocusedOnConversation(d, conversationId));

/** How long the phone waits for a read from someone looking at the conversation (D4). */
export const ACK_WAIT_MS = 45_000;
/** How many subjects a notice remembers. */
const MAX_SUBJECTS = 32;

export type PhonePlan = "now" | "hold" | { readonly at: number };

export interface NoticePlan {
  /** The desktops of a new revision: `notify` shows it there; the others had Gooko in front and have it all the same. */
  readonly desktops: readonly { readonly deviceId: string; readonly notify: boolean }[];
  /** `hold`: until presence changes or it is read; `at`: look again then. */
  readonly phone: PhonePlan;
}

export interface PlanPrefs {
  readonly alwaysPushToPhone: boolean;
  readonly ackWaitMs?: number;
}

/** An emergency is still to be told: it is the latest revision, or a phone has not had it yet (D5). */
export function isUrgent(notice: Notice, phones: readonly string[]): boolean {
  const urgentRev = notice.urgentRev;
  if (urgentRev === undefined) return false;
  return urgentRev === notice.rev || phones.some((id) => (notice.told[id] ?? 0) < urgentRev);
}

/**
 * How loud a device is told: an emergency until that device has had it, at any hour; anything else silent in the
 * person's quiet hours. Loudness never decides where a notice goes.
 */
export function level(notice: Notice, deviceId: string, quiet: boolean): AlertLevel {
  if (notice.urgentRev !== undefined && (notice.told[deviceId] ?? 0) < notice.urgentRev) return "time-sensitive";
  return quiet ? "passive" : "active";
}

/**
 * The desktop apps that show a revision: one with notifications on whose window is not in front. None while the person
 * has Gooko in front on any device (an iPhone, or another Mac): they see it there, and another Mac chiming along is
 * noise; and when the turn was started from another device that is still in use, that device has it (so an unattended
 * Mac does not chime along). An emergency shows on every desktop with notifications on, Gooko in front included, unless
 * someone is looking at it.
 */
function desktopTargets(devices: readonly ClientPresenceSnapshot[], notice: Notice, urgent: boolean): string[] {
  if (urgent) {
    if (anyoneLooking(devices, notice.conversationId)) return [];
    return devices.filter((d) => isDesktopPlatform(d.platform) && d.canNotify).map((d) => d.deviceId);
  }
  if (devices.some((d) => d.state === "focused")) return [];
  const originId = notice.origin?.deviceId;
  const initiator = originId ? devices.find((d) => d.deviceId === originId) : undefined;
  const elsewhere = (d: ClientPresenceSnapshot) => initiator !== undefined && initiator.deviceId !== d.deviceId && initiator.state !== "away";
  return devices.filter((d) => isDesktopPlatform(d.platform) && d.canNotify && d.state !== "focused" && !elsewhere(d)).map((d) => d.deviceId);
}

/**
 * The one decision about a notice (D2): which desktops have its new revision, and what its phones do. `phones` are the
 * person's active push registrations (none when APNs is not set up or their pushes are off). A phone waits for a desktop
 * only while a desktop that has this revision is in use (D4); it waits out the ack wait only for someone looking at it,
 * or for the turn's own device when that one is muted. Even when a client reports `focused` on the conversation the
 * phone waits rather than drops: a client that crashed before `conversations.markRead` still gets the push (I2).
 */
export function plan(notice: Notice, devices: readonly ClientPresenceSnapshot[], phones: readonly string[], prefs: PlanPrefs, now: number): NoticePlan {
  const urgent = isUrgent(notice, phones);
  const desktops: { deviceId: string; notify: boolean }[] = [];
  if (notice.deskRev < notice.rev) {
    const targets = desktopTargets(devices, notice, urgent);
    for (const deviceId of targets) desktops.push({ deviceId, notify: true });
    for (const d of devices) {
      if (isDesktopPlatform(d.platform) && d.state === "focused" && !targets.includes(d.deviceId)) desktops.push({ deviceId: d.deviceId, notify: false });
    }
  }
  if (notice.notBefore !== undefined && now < notice.notBefore) return { desktops, phone: { at: notice.notBefore } };
  const ackUntil = notice.raisedAt + (prefs.ackWaitMs ?? ACK_WAIT_MS);
  const afterAck: PhonePlan = now < ackUntil ? { at: ackUntil } : "now";
  const { conversationId } = notice;
  if (urgent) return { desktops, phone: anyoneLooking(devices, conversationId) ? afterAck : "now" };
  if (devices.some((d) => d.platform === "ios" && isFocusedOnConversation(d, conversationId))) return { desktops, phone: afterAck };
  if (prefs.alwaysPushToPhone) return { desktops, phone: "now" };
  const desktopInFront = devices.some((d) => isDesktopPlatform(d.platform) && d.state === "focused");
  if (notice.origin?.platform === "ios" && !desktopInFront) return { desktops, phone: "now" };
  // A told device is a desktop when it is connected as one, or, gone now, when it is not one of the phones.
  const isDesktop = (id: string) => {
    const device = devices.find((d) => d.deviceId === id);
    return device ? isDesktopPlatform(device.platform) : !phones.includes(id);
  };
  const desktopHasIt = desktops.length > 0 || Object.entries(notice.told).some(([id, rev]) => rev >= notice.rev && isDesktop(id));
  if (desktopHasIt) return { desktops, phone: desktopInUse(devices) ? "hold" : "now" };
  if (desktopInUse(devices)) return { desktops, phone: afterAck };
  return { desktops, phone: "now" };
}

/**
 * The subjects of the notices a conversation's person has seen, each with whether it carried an emergency: a notice
 * goes when it is seen (D11), and what it told is still nothing new (a card read on the phone, whose turn parks on it
 * minutes later). The service keeps them in memory: after a restart no turn waits on a card, so none ends on one.
 */
export type SeenSubjects = Readonly<Record<string, boolean>>;

/** `seen` with the subjects of a notice that was just seen: the newest `MAX_SUBJECTS`. */
export function remember(seen: SeenSubjects | undefined, notice: Notice): SeenSubjects {
  const next = new Map(Object.entries(seen ?? {}));
  for (const [subject, rev] of Object.entries(notice.subjects).sort((a, b) => a[1] - b[1])) {
    const urgent = next.get(subject) === true || (notice.urgentRev !== undefined && notice.urgentRev >= rev);
    next.delete(subject);
    next.set(subject, urgent);
  }
  return Object.fromEntries([...next].slice(-MAX_SUBJECTS));
}

/**
 * The notice an event makes (D6), or undefined when it is nothing new: its subject is known, or it names the cards a
 * turn parked on (`covers`) and all of them are known. A subject is known from the notice, or from the ones seen before
 * it (`seen`). An emergency is nothing new only when one of those subjects already carried it. An event without a
 * subject is always new.
 */
export function raise(prev: Notice | undefined, event: PushNotifyEvent, now: number, seen: SeenSubjects = {}): Notice | undefined {
  const subjects = prev?.subjects ?? {};
  /** Whether the subject is known, and then whether it carried an emergency. */
  const knows = (subject: string): boolean | undefined => {
    const rev = subjects[subject];
    if (rev !== undefined) return prev?.urgentRev !== undefined && prev.urgentRev >= rev;
    return seen[subject];
  };
  const known = event.subject !== undefined ? [knows(event.subject)] : [];
  const covers = (event.covers ?? []).map(knows);
  const told = [...known, ...(covers.every((urgent) => urgent !== undefined) ? covers : [])].filter((urgent) => urgent !== undefined);
  if (told.length > 0 && (!event.timeSensitive || told.includes(true))) return undefined;
  const rev = (prev?.rev ?? 0) + 1;
  const nextSubjects = event.subject
    ? Object.fromEntries(
        Object.entries({ ...subjects, [event.subject]: rev })
          .sort((a, b) => b[1] - a[1])
          .slice(0, MAX_SUBJECTS),
      )
    : subjects;
  const urgent = event.timeSensitive
    ? { urgentRev: rev, urgentSource: event.timeSensitive }
    : prev?.urgentRev !== undefined
      ? { urgentRev: prev.urgentRev, ...(prev.urgentSource ? { urgentSource: prev.urgentSource } : {}) }
      : {};
  const origin = event.initiatorDeviceId && event.initiatorPlatform ? { origin: { deviceId: event.initiatorDeviceId, platform: event.initiatorPlatform } } : {};
  return {
    userId: event.userId,
    conversationId: event.conversationId,
    rev,
    subjects: nextSubjects,
    words: { title: event.title, body: event.body, kind: event.kind, senderId: event.senderId, conversationKind: event.conversationKind },
    ...urgent,
    ...origin,
    raisedAt: now,
    deskRev: prev?.deskRev ?? 0,
    ...(prev?.notBefore !== undefined ? { notBefore: prev.notBefore } : {}),
    told: prev?.told ?? {},
  };
}

/**
 * Whether the person has seen what a notice tells (D11): its conversation is archived or gone; or it is not flagged
 * unread, so no client has a read to send, and a device someone is at has it on screen. Where the flag is on, only the
 * client's read counts (`onConversationRead`), so a client that crashed before sending it still has the phone told.
 */
export function seen(
  conversation: { readonly status: string; readonly unread: boolean } | undefined,
  devices: readonly ClientPresenceSnapshot[],
  conversationId: string,
): boolean {
  if (!conversation || conversation.status === "archived") return true;
  return !conversation.unread && devices.some((d) => d.state !== "away" && isFocusedOnConversation(d, conversationId));
}

/** The devices as a push decision saw them, for the log: `macos:present/host`, `ios:focused/here`. */
export function describeDevices(devices: readonly ClientPresenceSnapshot[], conversationId: string): string {
  if (devices.length === 0) return "none online";
  const marks = (d: ClientPresenceSnapshot) => [d.isLocal && "host", !d.canNotify && "muted", d.conversationId === conversationId && "here"].filter(Boolean);
  return devices.map((d) => [`${d.platform}:${d.state}`, ...marks(d)].join("/")).join(" ");
}
