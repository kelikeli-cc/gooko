// Pure multi-device presence routing policy for encrypted iOS push notifications.
import type { ClientPresenceState, DesktopNotification, DevicePlatform } from "../protocol.ts";
import type { PushNotificationKind } from "./crypto.ts";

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

export const isFocusedOnConversation = (device: ClientPresenceSnapshot, conversationId: string): boolean =>
  device.state === "focused" && device.conversationId === conversationId;

/**
 * Whether the person is at a desktop: Gooko in front, or another app in front with Gooko's notifications on. While so, a
 * held event waits there and reaches the phone only once they leave it (locked, idle, disconnected), as Slack does.
 */
export const desktopInUse = (devices: readonly ClientPresenceSnapshot[]): boolean =>
  devices.some((d) => isDesktopPlatform(d.platform) && (d.state === "focused" || (d.state === "present" && d.canNotify)));

export type PushRouteDecision = "defer" | "send";

/** Someone has the conversation on screen, on any device. */
const anyoneLooking = (devices: readonly ClientPresenceSnapshot[], conversationId: string): boolean =>
  devices.some((d) => isFocusedOnConversation(d, conversationId));

/**
 * Decides whether a new push event should be deferred or sent immediately. A deferred event is dropped once read; if it is
 * still unread after the delay it waits on while a desktop is in use (`desktopInUse`) and goes to the phone once none is.
 * Even when a client reports `focused` on `event.conversationId`, we defer instead of dropping outright so a crashed
 * or silently disconnected client still receives the push if it never sends `mark_read`. An emergency waits only while
 * someone is looking at it, and never for a desktop.
 */
export function evaluatePushRoute(
  devices: readonly ClientPresenceSnapshot[],
  event: Pick<PushNotifyEvent, "conversationId" | "initiatorPlatform" | "timeSensitive">,
  alwaysPushToPhone: boolean,
): PushRouteDecision {
  if (event.timeSensitive) return anyoneLooking(devices, event.conversationId) ? "defer" : "send";
  // Level 0: iOS is actively focused on this conversation -> defer (cancelled immediately when iOS marks read).
  if (devices.some((d) => d.platform === "ios" && isFocusedOnConversation(d, event.conversationId))) return "defer";
  if (alwaysPushToPhone) return "send";

  const desktops = devices.filter((d) => isDesktopPlatform(d.platform));
  // Level 0 (Desktop): actively focused on this exact conversation -> defer (cancelled on mark_read; escalates if unread).
  if (desktops.some((d) => isFocusedOnConversation(d, event.conversationId))) return "defer";

  const desktopFocusedAny = desktops.some((d) => d.state === "focused");
  const desktopPresentCanNotify = desktops.some((d) => d.state === "present" && d.canNotify);

  // A turn started from the iPhone (sent, then the phone was locked while the Mac is awake) goes to the phone at once,
  // unless the person is in Gooko on the desktop. Everything else a desktop shows first (desktopNotifyTargets), a
  // session's question included, and reaches the phone only if it is still unread once the person has left the desktop.
  const bypassDeferral = !desktopFocusedAny && event.initiatorPlatform === "ios";
  if (!bypassDeferral && (desktopFocusedAny || desktopPresentCanNotify)) return "defer";
  return "send";
}

/**
 * The desktop apps that show an event as a notification, decided here and nowhere else: one with notifications on whose
 * window is not in front. None while the person has Gooko in front on any device (an iPhone, or another Mac): they see
 * it there, and another Mac chiming along is noise; and when the turn was started from another device that is still in
 * use, that device has it (so an unattended Mac does not chime along). An emergency shows on every desktop with
 * notifications on, Gooko in front included, unless someone is looking at it.
 */
export function desktopNotifyTargets(
  devices: readonly ClientPresenceSnapshot[],
  event: Pick<PushNotifyEvent, "initiatorDeviceId" | "conversationId" | "timeSensitive">,
): string[] {
  if (event.timeSensitive) {
    if (anyoneLooking(devices, event.conversationId)) return [];
    return devices.filter((d) => isDesktopPlatform(d.platform) && d.canNotify).map((d) => d.deviceId);
  }
  if (devices.some((d) => d.state === "focused")) return [];
  const initiator = event.initiatorDeviceId ? devices.find((d) => d.deviceId === event.initiatorDeviceId) : undefined;
  const elsewhere = (d: ClientPresenceSnapshot) => initiator !== undefined && initiator.deviceId !== d.deviceId && initiator.state !== "away";
  return devices.filter((d) => isDesktopPlatform(d.platform) && d.canNotify && d.state !== "focused" && !elsewhere(d)).map((d) => d.deviceId);
}

/** The devices as a push decision saw them, for the log: `macos:present/host`, `ios:focused/here`. */
export function describeDevices(devices: readonly ClientPresenceSnapshot[], conversationId: string): string {
  if (devices.length === 0) return "none online";
  const marks = (d: ClientPresenceSnapshot) => [d.isLocal && "host", !d.canNotify && "muted", d.conversationId === conversationId && "here"].filter(Boolean);
  return devices.map((d) => [`${d.platform}:${d.state}`, ...marks(d)].join("/")).join(" ");
}
