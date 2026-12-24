// The desktop app's rows in the Updates card of Settings → Updates & about: its version and update, the progress of one, what is new.

import * as stylex from "@stylexjs/stylex";
import { useId, useMemo, useState } from "react";
import { ReleaseNotesView } from "@/components/ReleaseNotes";
import { Button } from "@/components/ui/Button";
import { IconArrowInbox, IconArrowRotateClockwise } from "@/icons/central";
import { colors, motion, radii, typography } from "@/theme/tokens.stylex";
import type { DesktopUpdateState } from "../../clientTypes.ts";
import { cancelDesktopUpdate, checkForDesktopUpdate, installDesktopUpdate, openDesktopUpdateDmg, releaseNotes } from "../../desktopUpdate.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { foldReleaseNotes, parseReleaseNotes, releaseNotesLength } from "../../releaseNotesText.ts";
import { settingsStyles } from "./settings.styles.ts";
import { versionLabel, versionTooltip } from "./settingsRules.ts";

const styles = stylex.create({
  mono: {
    fontFamily: typography.mono,
    fontSize: "12px",
    color: colors.text,
    fontVariantNumeric: "tabular-nums",
  },
  actionsWrap: {
    flexWrap: "wrap",
  },
  progressWrap: {
    paddingBlock: "10px",
    paddingInline: "16px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  progressTrack: {
    width: "100%",
    height: "5px",
    borderRadius: radii.pill,
    backgroundColor: colors.chip,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
    width: "100%",
    transformOrigin: "left center",
    transitionProperty: "transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: "linear",
  },
  notesBox: {
    paddingBlock: "10px",
    paddingInline: "16px",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: "6px",
  },
});

/** Notes longer than this many lines (releaseNotesLength) show their first FOLDED_LINES until opened. */
const FOLD_OVER = 8;
const FOLDED_LINES = 6;

export function AppUpdateRows({ update, title }: { update: DesktopUpdateState; title: string }) {
  const t = useT();
  const [expandedReleaseKey, setExpandedReleaseKey] = useState<string>();
  const isWorking = update.phase === "downloading" || update.phase === "verifying" || update.phase === "extracting" || update.phase === "installing";
  const notesId = useId();
  const releaseKey = update.release ? `${update.release.version}+${update.release.build}` : undefined;
  const notesOpen = Boolean(releaseKey && expandedReleaseKey === releaseKey);
  const notes = update.available && update.release ? releaseNotes(update.release).trim() : "";
  const blocks = useMemo(() => parseReleaseNotes(notes), [notes]);
  const foldable = releaseNotesLength(blocks) > FOLD_OVER;

  const pct = update.totalBytes > 0 ? Math.min(100, Math.max(0, Math.round((update.downloadedBytes / update.totalBytes) * 100))) : 0;

  const blockReasonHint =
    update.installBlockReason === "translocated"
      ? t("update.reasonTranslocated")
      : update.installBlockReason === "mounted_volume"
        ? t("update.reasonMountedVolume")
        : update.installBlockReason === "not_writable"
          ? t("update.reasonNotWritable")
          : update.installBlockReason === "not_packaged"
            ? t("update.reasonDevMode")
            : undefined;

  const current = `${update.current.version}+${update.current.build}`;
  const next = update.available ? releaseKey : undefined;
  const from = versionLabel(current, next) ?? update.current.version;
  const to = versionLabel(next, current);
  const error = update.phase === "error" ? update.error : undefined;
  const status = error ?? (update.phase === "checking" ? t("update.checking") : t("update.upToDate"));

  return (
    <>
      <div {...stylex.props(settingsStyles.row)}>
        <span {...stylex.props(settingsStyles.label)}>
          <b {...stylex.props(settingsStyles.labelTitle)}>{title}</b>
          <small {...stylex.props(settingsStyles.labelDesc, !to && Boolean(error) && settingsStyles.errorText)} title={versionTooltip(current)}>
            {to ? t("update.versionArrow", { from, to }) : t("update.versionStatus", { version: from, status })}
          </small>
          {to && error && <small {...stylex.props(settingsStyles.labelDesc, settingsStyles.errorText)}>{error}</small>}
          {blockReasonHint && update.available && <small {...stylex.props(settingsStyles.labelDesc)}>{blockReasonHint}</small>}
        </span>

        <div {...stylex.props(settingsStyles.control, styles.actionsWrap)}>
          {update.phase === "downloading" ? (
            <Button size="sm" variant="secondary" onClick={() => void cancelDesktopUpdate()}>
              {t("common.cancel")}
            </Button>
          ) : (
            <>
              <Button size="sm" variant="secondary" loading={update.phase === "checking"} disabled={isWorking} onClick={() => void checkForDesktopUpdate()}>
                {t("update.checkNow")}
              </Button>
              {update.available && update.canInstallInPlace && (
                <Button
                  size="sm"
                  variant="primary"
                  loading={isWorking}
                  icon={<Icon icon={IconArrowRotateClockwise} size={13} />}
                  onClick={() => void installDesktopUpdate()}
                >
                  {t("update.installAndRestart")}
                </Button>
              )}
              {update.available && update.release && !update.canInstallInPlace && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isWorking}
                  icon={<Icon icon={IconArrowInbox} size={13} />}
                  onClick={() => void openDesktopUpdateDmg()}
                >
                  {t("update.downloadDmg")}
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {isWorking && (
        <div {...stylex.props(styles.progressWrap, settingsStyles.rowDivider)}>
          <span {...stylex.props(styles.mono)}>
            {update.phase === "downloading"
              ? t("update.downloadingPct", { pct: String(pct) })
              : update.phase === "verifying"
                ? t("update.verifying")
                : update.phase === "extracting"
                  ? t("update.extracting")
                  : t("update.relaunching")}
          </span>
          {update.phase === "downloading" && (
            <div
              {...stylex.props(styles.progressTrack)}
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              aria-label={t("update.downloadingPct", { pct: String(pct) })}
            >
              <div {...stylex.props(styles.progressFill)} style={{ transform: `scaleX(${pct / 100})` }} />
            </div>
          )}
        </div>
      )}

      {blocks.length > 0 && (
        <div {...stylex.props(styles.notesBox, settingsStyles.rowDivider)}>
          <ReleaseNotesView id={notesId} blocks={foldable && !notesOpen ? foldReleaseNotes(blocks, FOLDED_LINES) : blocks} />
          {foldable && (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={notesOpen}
              aria-controls={notesId}
              onClick={() => setExpandedReleaseKey((cur) => (cur === releaseKey ? undefined : releaseKey))}
            >
              {notesOpen ? t("update.notesShowLess") : t("update.notesShowAll")}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
