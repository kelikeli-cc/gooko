// Settings → Notifications: this Mac's desktop notifications, the person's quiet hours (during them notifications arrive
// silently everywhere), whether an assistant may send a time-sensitive one on its own judgment, and, with a phone
// paired, when the phone gets pushes too.
import * as stylex from "@stylexjs/stylex";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { colors, layout } from "@/theme/tokens.stylex";
import type { PersonPushSettings, QuietHoursSettings } from "../../../../../src/protocol.ts";
import { type GookoClient, useClient } from "../../client.ts";
import { useClock } from "../../clock.ts";
import { useT } from "../../i18n.ts";
import { QuietHoursBar } from "./QuietHoursBar.tsx";
import { settingsKeys } from "./queries.ts";
import { SettingsPageHeader, SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";
import { phonePushVisible } from "./settingsRules.ts";
import type { SettingsSnapshotController } from "./useSettingsSnapshot.ts";

const DEFAULT_QUIET: QuietHoursSettings = { enabled: false, start: "22:00", end: "09:00" };

export function NotificationsSettingsSection({
  client,
  controller,
  loadError,
}: {
  client: GookoClient;
  controller: SettingsSnapshotController;
  loadError?: ReactNode;
}) {
  const t = useT();
  const clock = useClock();
  const isLocal = useClient(client, () => client.isLocal);
  const { snapshot, enqueuePatch, patchServer } = controller;
  const queryClient = useQueryClient();
  const [savingQuiet, setSavingQuiet] = useState(false);
  const [animateBar, setAnimateBar] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // What was just picked, while it is being saved (the answer brings the snapshot up to date).
  const [picked, setPicked] = useState<QuietHoursSettings>();
  const [timeSensitivePicked, setTimeSensitivePicked] = useState<boolean>();
  // This Mac's own choice, kept by the app. The row shows from the first frame in the desktop app; its value
  // arrives over IPC (undefined until then).
  const hasDesktopNotifications = typeof window.gooko?.getNotifications === "function";
  const notificationsQuery = useQuery({
    queryKey: settingsKeys.desktopNotifications,
    queryFn: async () => (await window.gooko?.getNotifications?.()) ?? null,
    enabled: hasDesktopNotifications,
  });
  const desktopNotifications = typeof notificationsQuery.data === "boolean" ? notificationsQuery.data : undefined;

  const saveDesktopNotifications = (on: boolean) => {
    // A switch flipped while the app was still answering wins over that answer.
    void queryClient.cancelQueries({ queryKey: settingsKeys.desktopNotifications });
    queryClient.setQueryData(settingsKeys.desktopNotifications, on);
    window.gooko?.setNotifications?.(on);
  };

  const quietHours: QuietHoursSettings = picked ?? snapshot?.quietHours ?? DEFAULT_QUIET;

  const saveQuietHours = async (next: QuietHoursSettings) => {
    setSavingQuiet(true);
    setPicked(next);
    try {
      await enqueuePatch(() => patchServer({ quietHours: next }));
    } finally {
      if (mountedRef.current) {
        setPicked(undefined);
        setSavingQuiet(false);
      }
    }
  };

  const timeSensitive = timeSensitivePicked ?? snapshot?.aiTimeSensitive ?? true;
  const saveTimeSensitive = async (next: boolean) => {
    setTimeSensitivePicked(next);
    try {
      await enqueuePatch(() => patchServer({ aiTimeSensitive: next }));
    } finally {
      if (mountedRef.current) setTimeSensitivePicked(undefined);
    }
  };

  // The phone's own switch (pushes at all) lives in the phone app; these two are about when it is used.
  const [pushPicked, setPushPicked] = useState<PersonPushSettings>();
  const push = pushPicked ?? snapshot?.push;
  const savePush = async (patch: Partial<PersonPushSettings>) => {
    if (!push) return;
    setPushPicked({ ...push, ...patch });
    try {
      await enqueuePatch(() => patchServer({ push: patch }));
    } finally {
      if (mountedRef.current) setPushPicked(undefined);
    }
  };

  return (
    <>
      <SettingsPageHeader title={t("settings.notifications")} />
      {hasDesktopNotifications && (
        <>
          <SettingsSectionHeader title={t("notify.thisMacSection")} first />
          <section {...stylex.props(settingsStyles.card)} aria-label={t("notify.thisMacSection")}>
            <div {...stylex.props(settingsStyles.row)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{t("notify.desktopTitle")}</b>
                <small {...stylex.props(settingsStyles.labelDesc)}>{t("notify.desktopDesc")}</small>
              </span>
              <div {...stylex.props(settingsStyles.control)}>
                <Switch
                  aria-label={t("notify.desktopTitle")}
                  disabled={desktopNotifications === undefined}
                  checked={desktopNotifications ?? true}
                  onCheckedChange={(next) => saveDesktopNotifications(next)}
                />
              </div>
            </div>
          </section>
        </>
      )}

      <SettingsSectionHeader title={t("notify.allDevicesSection")} first={!hasDesktopNotifications} />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("notify.allDevicesSection")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("notify.quietHoursTitle")}</b>
            <small {...stylex.props(settingsStyles.labelDesc)}>{t("notify.quietHoursDesc")}</small>
          </span>
          <div {...stylex.props(settingsStyles.control)}>
            {quietHours.enabled && (
              <div {...stylex.props(styles.timeRange)}>
                <Select
                  size="sm"
                  xstyle={styles.clockSelect}
                  aria-label={t("notify.quietHoursStart")}
                  disabled={savingQuiet}
                  value={quietHours.start}
                  options={halfHours(quietHours.start, clock.value)}
                  onChange={(next) => next !== quietHours.start && void saveQuietHours({ ...quietHours, start: next })}
                />
                <span {...stylex.props(styles.timeDash)} aria-hidden="true">
                  –
                </span>
                <Select
                  size="sm"
                  xstyle={styles.clockSelect}
                  aria-label={t("notify.quietHoursEnd")}
                  disabled={savingQuiet}
                  value={quietHours.end}
                  options={halfHours(quietHours.end, clock.value)}
                  onChange={(next) => next !== quietHours.end && void saveQuietHours({ ...quietHours, end: next })}
                />
              </div>
            )}
            <Switch
              aria-label={t("notify.quietHoursTitle")}
              disabled={savingQuiet || !snapshot}
              checked={quietHours.enabled}
              onCheckedChange={(next) => {
                setAnimateBar(true);
                void saveQuietHours({ ...quietHours, enabled: next });
              }}
            />
          </div>
        </div>
        <div
          {...stylex.props(styles.barReveal, quietHours.enabled && styles.barRevealOpen, !animateBar && styles.barRevealInstant)}
          inert={!quietHours.enabled}
          aria-hidden={!quietHours.enabled || undefined}
        >
          <div {...stylex.props(styles.barRevealClip)}>
            <QuietHoursBar start={quietHours.start} end={quietHours.end} showNow={isLocal} live={quietHours.enabled} />
          </div>
        </div>
        {/* An older server has no such setting: nothing to show. */}
        {snapshot?.aiTimeSensitive !== undefined && (
          <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
            <span {...stylex.props(settingsStyles.label)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>{t("notify.timeSensitiveTitle")}</b>
              <small {...stylex.props(settingsStyles.labelDesc)}>{t("notify.timeSensitiveDesc")}</small>
            </span>
            <div {...stylex.props(settingsStyles.control)}>
              <Switch
                aria-label={t("notify.timeSensitiveTitle")}
                disabled={timeSensitivePicked !== undefined || !snapshot}
                checked={timeSensitive}
                onCheckedChange={(next) => void saveTimeSensitive(next)}
              />
            </div>
          </div>
        )}
      </section>
      {!controller.loading && !snapshot && loadError}

      {snapshot && push && phonePushVisible(snapshot) && (
        <>
          <SettingsSectionHeader title={t("notify.phoneSection")} />
          <section {...stylex.props(settingsStyles.card)} aria-label={t("notify.phoneSection")}>
            <div {...stylex.props(settingsStyles.row)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{t("notify.phoneDeliveryTitle")}</b>
                <small {...stylex.props(settingsStyles.labelDesc)}>
                  {push.alwaysPushToPhone ? t("notify.phoneDeliveryAlwaysDesc") : t("notify.phoneDeliveryAwayDesc")}
                </small>
              </span>
              <div {...stylex.props(settingsStyles.control)}>
                <SegmentedControl<"away" | "always">
                  size="sm"
                  aria-label={t("notify.phoneDeliveryTitle")}
                  disabled={pushPicked !== undefined}
                  value={push.alwaysPushToPhone ? "always" : "away"}
                  options={[
                    { value: "away", label: t("notify.phoneDeliveryAway") },
                    { value: "always", label: t("notify.phoneDeliveryAlways") },
                  ]}
                  onChange={(next) => {
                    const always = next === "always";
                    if (always !== push.alwaysPushToPhone) void savePush({ alwaysPushToPhone: always });
                  }}
                />
              </div>
            </div>
            <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
              <span {...stylex.props(settingsStyles.label)}>
                <b {...stylex.props(settingsStyles.labelTitle)}>{t("notify.taskAskTitle")}</b>
                <small {...stylex.props(settingsStyles.labelDesc)}>{t("notify.taskAskDesc")}</small>
              </span>
              <div {...stylex.props(settingsStyles.control)}>
                <Switch
                  aria-label={t("notify.taskAskTitle")}
                  disabled={pushPicked !== undefined}
                  checked={push.sessionAskUser}
                  onCheckedChange={(next) => void savePush({ sessionAskUser: next })}
                />
              </div>
            </div>
          </section>
        </>
      )}
    </>
  );
}

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const styles = stylex.create({
  timeRange: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
  },
  clockSelect: {
    width: 112,
  },
  timeDash: {
    fontSize: 12,
    color: colors.faint,
    userSelect: "none",
  },
  barReveal: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    visibility: "hidden",
    transitionProperty: { default: "grid-template-rows, opacity, visibility", [REDUCED_MOTION]: "none" },
    transitionDuration: "200ms, 160ms, 0s",
    transitionDelay: "0s, 0s, 200ms",
    transitionTimingFunction: `${layout.ease}, ease, linear`,
  },
  barRevealOpen: {
    gridTemplateRows: "1fr",
    opacity: 1,
    visibility: "visible",
    transitionDelay: "0s, 0s, 0s",
  },
  barRevealInstant: {
    transitionProperty: "none",
    transitionDelay: "0s",
  },
  barRevealClip: {
    minHeight: 0,
    overflow: "hidden",
  },
});

/** Every half hour of the day (stored as "HH:mm", 24 h; shown as this Mac writes it), plus `current` when it falls between them. */
function halfHours(current: string, label: (value: string) => string) {
  const times = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
  if (/^\d\d:\d\d$/.test(current) && !times.includes(current)) times.push(current);
  return times.sort().map((value) => ({ value, label: label(value) }));
}
