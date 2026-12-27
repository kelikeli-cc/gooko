// What the settings pages show when: small rules kept apart from the views so they can be tested without a window.
import type { MacAppStatus, MacAppsStatus, ModelErrorKind, UserRole } from "../../../../../src/protocol.ts";
import type { DoctorCheck } from "../../../../../src/setup/types.ts";
import type { SettingsSection } from "../../navigation.ts";

/**
 * Whether anyone else uses this host: a member always shares it with the owner; the owner shares it once the people
 * list (the settings snapshot's, the owner's view) holds someone besides them. Alone, "shared" and "personal" mean the
 * same thing, so the pages drop that choice and the "everyone" wording.
 */
export function hasOtherPeople(role: UserRole | undefined, people: readonly unknown[] | undefined): boolean {
  if (role === "member") return true;
  return (people?.length ?? 0) > 1;
}

/** Whether an editor offers "Shared" (for everyone on the host): with others around, or for something already shared. */
export const sharedScopeOffered = (hasOthers: boolean, current: string): boolean => hasOthers || current === "shared";

/** What Settings → About knows about the server's updates (`server.update.*`'s answer). */
export interface ServerUpdateFacts {
  readonly commit?: string;
  readonly mode?: "app" | "standalone" | "source";
  readonly via?: "app" | "release";
  readonly check?: { readonly behind: number };
  readonly unavailable?: string;
  readonly run?: { readonly status: string; readonly from?: string; readonly to?: string };
}

/** A run in progress, or one that left the server needing a hand on its Mac. */
const STAYS_SHOWN = new Set(["running", "rollback_failed", "interrupted"]);

/**
 * The server's own update card: a server this app installed on this Mac follows the app, so the card only shows when
 * that is not so (another Mac's server, or one run from a checkout), or when the server is out of step with the app,
 * is updating, or its last update went wrong.
 */
export function serverUpdateCardVisible(state: ServerUpdateFacts, isLocal: boolean): boolean {
  if (!isLocal || state.mode !== "app") return true;
  const run = state.run;
  if (run && STAYS_SHOWN.has(run.status)) return true;
  // A failed run is news until the server moves to another release (as the card's own line says).
  if (run && (run.status === "failed" || run.status === "rolled_back") && run.from === state.commit) return true;
  // A newer release than this app's own server: the app updates itself first and brings it along.
  if (state.via === "release") return false;
  if (state.unavailable) return true;
  return (state.check?.behind ?? 0) > 0;
}

/** A release a person can read as a version (`0.2.0+120`); a bare commit hash is none. */
export const serverVersionHeadline = (release: string | undefined): string | undefined => (release && !/^[0-9a-f]{7,40}$/i.test(release) ? release : undefined);

/**
 * A release as the page shows it: `0.4.2+219` is `v0.4.2`, and `v0.4.2 (219)` only beside another build of the same
 * version, which nothing else tells apart. Undefined for a commit: that is no version to a person.
 */
export function versionLabel(release: string | undefined, beside?: string): string | undefined {
  const [version, build] = serverVersionHeadline(release)?.split("+") ?? [];
  if (!version) return undefined;
  const [otherVersion, otherBuild] = beside?.split("+") ?? [];
  return build && version === otherVersion && build !== otherBuild ? `v${version} (${build})` : `v${version}`;
}

/** The whole of a release, for the tooltip: `v0.4.2 (build 219)`, or the commit as it is. */
export function versionTooltip(release: string | undefined): string | undefined {
  const [version, build] = serverVersionHeadline(release)?.split("+") ?? [];
  return version && build ? `v${version} (build ${build})` : release;
}

/** A check's colour: a warning or failure always shows as one; only a healthy line may be plain information. */
export const checkTone = (check: Pick<DoctorCheck, "level" | "info">): "ok" | "warn" | "fail" | "info" =>
  check.level !== "ok" ? check.level : check.info ? "info" : "ok";

/** System status: what needs the person always shows; the healthy and informational lines wait behind "Show details". */
export function splitChecks<T extends Pick<DoctorCheck, "level" | "info">>(checks: readonly T[]): { readonly attention: T[]; readonly details: T[] } {
  const attention = checks.filter((c) => c.level !== "ok");
  const details = checks.filter((c) => c.level === "ok");
  return { attention, details };
}

/** Whether the server's own requests may take the proxy too: the owner's choice, and only while there is a proxy. */
export const proxyScopeVisible = (owner: boolean, proxy: string | undefined): boolean => owner && Boolean(proxy);

/** A device that gets the iOS app's pushes. */
const isPhone = (platform: string | undefined) => platform === "ios" || platform === "android";

/**
 * The phone push options (always push, task alerts): only for a person with a paired phone whose pushes are on.
 */
export function phonePushVisible(snapshot: {
  readonly push: { readonly enabled: boolean };
  readonly devices: readonly { readonly platform?: string }[];
}): boolean {
  return snapshot.push.enabled && snapshot.devices.some((d) => isPhone(d.platform));
}

/**
 * "Allow other devices to connect" (`listenOnNetwork`): left out for a server that does not report it; the owner's to
 * change, unless GOOKO_BIND on the host decides it.
 */
export function listenOnNetworkRow(
  owner: boolean,
  snapshot: { readonly settings: { readonly listenOnNetwork: boolean }; readonly listenOnNetworkSource: "env" | "settings" } | undefined,
): { readonly checked: boolean; readonly disabled: boolean; readonly fromEnv: boolean } | undefined {
  if (!snapshot) return undefined;
  const fromEnv = snapshot.listenOnNetworkSource === "env";
  return { checked: snapshot.settings.listenOnNetwork, disabled: !owner || fromEnv, fromEnv };
}

/** The memory work the owner turns on and off, in the order Settings lists it (`settings.json`'s keys). */
export const MEMORY_SWITCH_KEYS = ["memoryCapture", "memoryRecall", "memoryDream"] as const;
export type MemorySwitchKey = (typeof MEMORY_SWITCH_KEYS)[number];

/** The memory switches: the owner's to change, everyone's to see. */
export function memorySwitchRows(
  owner: boolean,
  settings: Record<MemorySwitchKey, { readonly enabled: boolean }>,
): { readonly key: MemorySwitchKey; readonly checked: boolean; readonly disabled: boolean }[] {
  return MEMORY_SWITCH_KEYS.map((key) => ({ key, checked: settings[key].enabled, disabled: !owner }));
}

/** The sessions' settle check (a second read of a task's run before it finishes): the owner's to change, everyone's to see. */
export function settleCheckRow(
  owner: boolean,
  settings: { readonly settleCheck: { readonly enabled: boolean } },
): { readonly checked: boolean; readonly disabled: boolean } {
  return { checked: settings.settleCheck.enabled, disabled: !owner };
}

/**
 * The reply languages Settings offers, each stored by its English name (the name `replyLanguageOf` and the assistants'
 * prompts read: "Simplified Chinese" still reads as Chinese) and shown by its own.
 */
export const REPLY_LANGUAGES: readonly { readonly value: string; readonly label: string }[] = [
  { value: "English", label: "English" },
  { value: "Simplified Chinese", label: "简体中文" },
  { value: "Traditional Chinese", label: "繁體中文" },
  { value: "Japanese", label: "日本語" },
  { value: "Korean", label: "한국어" },
  { value: "Spanish", label: "Español" },
  { value: "French", label: "Français" },
  { value: "German", label: "Deutsch" },
  { value: "Portuguese", label: "Português" },
];

/**
 * The reply language picker: "" (automatic) first, then the list, then the stored one if the list does not have it
 * (named by the person or their assistant, "Japanese (polite)"), so what is in effect is always one of the choices.
 * `value` is the stored one as the list spells it.
 */
export function replyLanguageChoices(
  stored: string | undefined,
  automaticLabel: string,
): { readonly value: string; readonly options: { readonly value: string; readonly label: string }[] } {
  const name = stored?.trim() ?? "";
  const listed = REPLY_LANGUAGES.find((l) => l.value.toLowerCase() === name.toLowerCase());
  const value = listed?.value ?? name;
  const options = [{ value: "", label: automaticLabel }, ...REPLY_LANGUAGES];
  return { value, options: value && !listed ? [...options, { value, label: value }] : options };
}

/** Which settings page a failed turn's recovery link opens: proxy settings live in Computer & devices, sign-ins in Models. */
export function modelErrorSettingsSection(kind: ModelErrorKind): "devices" | "models" | undefined {
  if (kind === "network" || kind === "timeout") return "devices";
  if (kind === "auth") return "models";
  return undefined;
}

/** Settings sections that read from the shared `settings.get` snapshot query. */
export function needsSettingsSnapshot(section: SettingsSection): boolean {
  return (
    section === "personalization" ||
    section === "notifications" ||
    section === "models" ||
    section === "projects" ||
    section === "routines" ||
    section === "usage" ||
    section === "devices"
  );
}

/** How soon to look again at an app macOS has not said yes to: at once while it asks, now and then once it was refused. */
const macAppAskAgainMs = ({ settings, access, asking }: MacAppStatus): number => {
  if (!settings.enabled || access === "granted" || access === "restricted") return Number.POSITIVE_INFINITY;
  if (asking) return 2_000;
  return access === "undecided" ? Number.POSITIVE_INFINITY : 10_000;
};

/**
 * How soon Settings → Integrations asks for the Mac apps again; false when nothing would change by itself. A server
 * whose Gooko.app is too old has them the moment a newer one is installed, with the page still open.
 */
export function macAppsAskAgainMs({ unavailable, apps }: Pick<MacAppsStatus, "unavailable" | "apps">): number | false {
  if (unavailable) return unavailable === "app" && 10_000;
  const soonest = Math.min(...Object.values(apps).map(macAppAskAgainMs));
  return Number.isFinite(soonest) && soonest;
}

/** Per day since the first one with any use: days from before a person started do not pull it down. */
export function dailyAverage(days: readonly number[]): number {
  const used = days.slice(days.findIndex((n) => n > 0));
  return days.some((n) => n > 0) ? used.reduce((sum, n) => sum + n, 0) / used.length : 0;
}
