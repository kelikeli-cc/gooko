// Minimalist 24-hour quiet-hours timeline (Settings → Notifications): makes overnight ranges like 22:00–09:00
// immediately legible at a glance. The live "now" marker & active badge show only on the host Mac, where local clock
// matches the server's evaluation clock (src/settings.ts).

import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { sx } from "@/components/ui/sx";
import { IconMoon } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import { useClock } from "../../clock.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { isQuietHoursActive, parseClockMinutes, quietHoursNowPct, quietHoursSegments } from "./quietHoursModel.ts";

export interface QuietHoursBarProps {
  readonly start: string;
  readonly end: string;
  /** True on the host Mac, where this clock matches the server's quiet-hours timezone. */
  readonly showNow?: boolean;
  /** True while quiet hours are enabled (gates the 1-minute timer and live status announcements without popping visuals on exit). */
  readonly live?: boolean;
}

export function QuietHoursBar({ start, end, showNow = true, live = true }: QuietHoursBarProps) {
  const t = useT();
  const clock = useClock();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!showNow || !live) return;
    let intervalId: ReturnType<typeof setInterval> | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const sync = () => setNow(new Date());
    const schedule = () => {
      const msToNextMinute = 60_000 - (Date.now() % 60_000);
      timeoutId = setTimeout(() => {
        sync();
        intervalId = setInterval(sync, 60_000);
      }, msToNextMinute);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") sync();
    };

    sync();
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      if (intervalId !== undefined) clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [showNow, live]);

  const startMin = parseClockMinutes(start);
  const endMin = parseClockMinutes(end);
  if (startMin === undefined || endMin === undefined) return null;

  const segments = quietHoursSegments(start, end);
  const sameTime = startMin === endMin;
  const nowPct = quietHoursNowPct(now);
  const active = showNow && isQuietHoursActive(start, end, now);
  const endTickLabel = clock.hourCycle === "h12" ? clock.value("00:00") : "24:00";

  return (
    <div {...stylex.props(styles.wrap)}>
      <div {...stylex.props(styles.header)}>
        {sameTime ? (
          <span role={live ? "status" : undefined} {...stylex.props(styles.summary)}>
            <Icon icon={IconMoon} size={12} className={sx(styles.moon)} />
            <span>{t("notify.quietHoursSameTime")}</span>
          </span>
        ) : (
          <span aria-hidden="true" {...stylex.props(styles.summary)}>
            <Icon icon={IconMoon} size={12} className={sx(styles.moon)} />
            <span>
              {clock.value(start)} – {clock.value(end)}
            </span>
          </span>
        )}
        {active && <StatusText tone="ok">{t("notify.quietHoursActiveNow")}</StatusText>}
      </div>
      <div aria-hidden="true" {...stylex.props(styles.trackWrap)}>
        <div {...stylex.props(styles.track)}>
          {segments.map((seg, i) => (
            <span key={i} {...stylex.props(styles.segment)} style={{ left: `${seg.leftPct}%`, width: `${seg.widthPct}%` }} />
          ))}
        </div>
        {showNow && <span {...stylex.props(styles.nowMarker)} style={{ left: `${nowPct}%` }} />}
      </div>
      <div aria-hidden="true" {...stylex.props(styles.ticks)}>
        <span {...stylex.props(styles.tick, styles.tickStart)}>{clock.value("00:00")}</span>
        <span {...stylex.props(styles.tick, styles.tickQuarter, styles.tickQuarterHide)}>{clock.value("06:00")}</span>
        <span {...stylex.props(styles.tick, styles.tickHalf)}>{clock.value("12:00")}</span>
        <span {...stylex.props(styles.tick, styles.tickThreeQuarter, styles.tickQuarterHide)}>{clock.value("18:00")}</span>
        <span {...stylex.props(styles.tick, styles.tickEnd)}>{endTickLabel}</span>
      </div>
    </div>
  );
}

const COMPACT = "@container (max-width: 420px)" as const;

const styles = stylex.create({
  wrap: {
    containerType: "inline-size",
    paddingTop: 2,
    paddingBottom: 14,
    paddingInline: 16,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    fontSize: 11.5,
    lineHeight: "16px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  summary: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
  },
  moon: {
    color: colors.muted,
    flexShrink: 0,
  },
  trackWrap: {
    position: "relative",
    height: 8,
  },
  track: {
    position: "relative",
    width: "100%",
    height: "100%",
    borderRadius: radii.pill,
    backgroundColor: colors.page,
    boxShadow: `inset 0 0 0 0.5px ${colors.lineStrong}`,
    overflow: "hidden",
  },
  segment: {
    position: "absolute",
    top: 0,
    bottom: 0,
    backgroundColor: colors.ink,
    opacity: 0.72,
  },
  nowMarker: {
    position: "absolute",
    top: -2,
    bottom: -2,
    width: 2,
    marginLeft: -1,
    backgroundColor: colors.ink,
    borderRadius: 1,
    boxShadow: `0 0 0 1.5px ${colors.card}`,
  },
  ticks: {
    position: "relative",
    height: 15,
    fontSize: 11.5,
    lineHeight: "15px",
    color: colors.muted,
    fontVariantNumeric: "tabular-nums",
  },
  tick: {
    position: "absolute",
    top: 0,
    whiteSpace: "nowrap",
  },
  tickStart: {
    left: 0,
  },
  tickQuarter: {
    left: "25%",
    transform: "translateX(-50%)",
  },
  tickHalf: {
    left: "50%",
    transform: "translateX(-50%)",
  },
  tickThreeQuarter: {
    left: "75%",
    transform: "translateX(-50%)",
  },
  tickEnd: {
    right: 0,
  },
  tickQuarterHide: {
    display: { default: "inline", [COMPACT]: "none" },
  },
});
