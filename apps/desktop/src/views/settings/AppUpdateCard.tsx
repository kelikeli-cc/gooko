// Desktop app version & self-update card inside Settings → Updates & about.

import * as stylex from "@stylexjs/stylex";
import { useId, useMemo, useState } from "react";
import { ReleaseNotesView } from "@/components/ReleaseNotes";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toaster";
import { IconArrowInbox, IconArrowRotateClockwise } from "@/icons/central";
import { colors, motion, radii, typography } from "@/theme/tokens.stylex";
import { cancelDesktopUpdate, checkForDesktopUpdate, installDesktopUpdate, openDesktopUpdateDmg, releaseNotes, useDesktopUpdate } from "../../desktopUpdate.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { foldReleaseNotes, parseReleaseNotes, releaseNotesLength } from "../../releaseNotesText.ts";
import { SettingsSectionHeader } from "./SettingsHeader.tsx";
import { settingsStyles } from "./settings.styles.ts";

const styles = stylex.create({
  mono: {
    fontFamily: typography.mono,
    fontSize: "12px",
    color: colors.text,
    fontVariantNumeric: "tabular-nums",
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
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

/** `title`: where the page also shows another computer's server, the one that says which app this is. */
export function AppUpdateCard({ title }: { title?: string }) {
  const t = useT();
  const openLicenses = async () => {
    if (!(await window.gooko?.openThirdPartyNotices?.())) toast.error(t("update.licensesFailed"));
  };
  const update = useDesktopUpdate();
  const [expandedReleaseKey, setExpandedReleaseKey] = useState<string>();
  const isWorking = update?.phase === "downloading" || update?.phase === "verifying" || update?.phase === "extracting" || update?.phase === "installing";
  const notesId = useId();
  const releaseKey = update?.release ? `${update.release.version}+${update.release.build}` : undefined;
  const notesOpen = Boolean(releaseKey && expandedReleaseKey === releaseKey);
  const notes = update?.available && update.release ? releaseNotes(update.release).trim() : "";
  const blocks = useMemo(() => parseReleaseNotes(notes), [notes]);
  if (!update) return null;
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

  const subtitle =
    update.phase === "error" && update.error
      ? update.error
      : update.available && update.release
        ? t("update.newBuildReady", { version: update.release.version, build: String(update.release.build) })
        : update.phase === "checking"
          ? t("update.checking")
          : t("update.upToDate");

  return (
    <>
      <SettingsSectionHeader title={title ?? t("update.sectionTitle")} first />
      <section {...stylex.props(settingsStyles.card)} aria-label={t("update.sectionTitle")}>
        <div {...stylex.props(settingsStyles.row)}>
          <span {...stylex.props(settingsStyles.label)}>
            <span {...stylex.props(styles.titleRow)}>
              <b {...stylex.props(settingsStyles.labelTitle)}>
                {t("update.currentBuild", { version: update.current.version, build: String(update.current.build) })}
              </b>
              {update.available && update.release && (
                <Badge size="sm">
                  v{update.release.version} ({update.release.build})
                </Badge>
              )}
            </span>
            <small {...stylex.props(settingsStyles.labelDesc, update.phase === "error" && settingsStyles.errorText)}>{subtitle}</small>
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
                {update.release && (!update.canInstallInPlace || !update.available) && (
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

        <div {...stylex.props(settingsStyles.row, settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <b {...stylex.props(settingsStyles.labelTitle)}>{t("update.licenses")}</b>
          </span>
          <span {...stylex.props(settingsStyles.control)}>
            <Button size="sm" variant="secondary" onClick={() => void openLicenses()}>
              {t("update.licensesOpen")}
            </Button>
          </span>
        </div>
      </section>
    </>
  );
}
