// Compact sidebar footer update card built on Card / CardHeader / CardFooter. It says what the release brings in one
// line (plainReleaseSummary) and opens Settings → Updates & about for the whole notes.

import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/Card";
import { fieldStyles } from "@/components/ui/field.styles";
import { IconButton } from "@/components/ui/IconButton";
import { Progress } from "@/components/ui/Progress";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCrossMedium } from "@/icons/central";
import { colors, motion, typography } from "@/theme/tokens.stylex";
import { cancelDesktopUpdate, dismissDesktopUpdate, installDesktopUpdate, openDesktopUpdateDmg, releaseNotes, useDesktopUpdate } from "../desktopUpdate.ts";
import { useT } from "../i18n.ts";
import { plainReleaseSummary } from "../releaseNotesText.ts";
import { versionLabel, versionTooltip } from "./settings/settingsRules.ts";

const styles = stylex.create({
  card: {
    paddingBlock: 11,
    paddingInline: 12,
    gap: "8px",
    marginBottom: "6px",
  },
  titleRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    fontVariantNumeric: "tabular-nums",
  },
  notes: {
    // A button that reads as the card's description: the whole notes are in Settings.
    appearance: "none",
    borderWidth: 0,
    padding: 0,
    margin: 0,
    backgroundColor: "transparent",
    font: "inherit",
    textAlign: "start",
    color: {
      default: "inherit",
      ":hover": colors.text,
    },
    fontSize: "12px",
    lineHeight: "17px",
    transitionProperty: "color",
    transitionDuration: motion.fast,
  },
  // On a span: a button's own box does not take a line clamp.
  clamp: {
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  error: {
    margin: 0,
    fontSize: "12px",
    lineHeight: "17px",
    color: colors.ink,
  },
  footer: {
    minHeight: "26px",
    marginTop: "2px",
  },
  version: {
    fontFamily: typography.mono,
    fontSize: "11px",
    color: colors.muted,
    whiteSpace: "nowrap",
  },
  footerAction: {
    marginInlineStart: "auto",
  },
});

export function UpdateBanner({ onOpenNotes }: { onOpenNotes: () => void }) {
  const t = useT();
  const update = useDesktopUpdate();
  if (!update) return null;

  const isWorking = update.phase === "downloading" || update.phase === "verifying" || update.phase === "extracting" || update.phase === "installing";
  const showBanner = isWorking || (update.available && !update.dismissed) || (update.phase === "error" && update.available);
  if (!showBanner || !update.release) return null;

  const pct = update.totalBytes > 0 ? Math.min(100, Math.max(0, Math.round((update.downloadedBytes / update.totalBytes) * 100))) : 0;
  const release = `${update.release.version}+${update.release.build}`;
  const current = `${update.current.version}+${update.current.build}`;
  const summary = plainReleaseSummary(releaseNotes(update.release));

  const phaseText =
    update.phase === "downloading"
      ? t("update.downloading")
      : update.phase === "verifying"
        ? t("update.verifying")
        : update.phase === "extracting"
          ? t("update.extracting")
          : update.phase === "installing"
            ? t("update.relaunching")
            : t("update.availableTitle");

  return (
    <Card as="section" xstyle={styles.card}>
      {/* Said once a phase; the percentage in the title would be read at every step. */}
      <div role="status" {...stylex.props(fieldStyles.sr)}>
        {update.phase === "error" && update.error ? update.error : phaseText}
      </div>
      <CardHeader
        titleAs="p"
        title={
          <span {...stylex.props(styles.titleRow)}>
            {isWorking && <Spinner size={12} />}
            <span>{update.phase === "downloading" ? t("update.downloadingPct", { pct: String(pct) }) : phaseText}</span>
          </span>
        }
        description={
          !isWorking && summary ? (
            <Tooltip content={t("update.openNotes")}>
              <button type="button" {...stylex.props(styles.notes)} onClick={onOpenNotes}>
                <span {...stylex.props(styles.clamp)}>{summary}</span>
              </button>
            </Tooltip>
          ) : undefined
        }
        action={
          !isWorking ? (
            <Tooltip content={t("update.dismiss")}>
              <IconButton title="" icon={IconCrossMedium} size="sm" label={t("update.dismiss")} onClick={() => void dismissDesktopUpdate()} />
            </Tooltip>
          ) : undefined
        }
      />

      {update.phase === "downloading" && (
        <CardContent>
          <Progress value={pct} label={t("update.downloading")} />
        </CardContent>
      )}

      {update.phase === "error" && update.error && (
        <CardContent>
          <p {...stylex.props(styles.error)}>{update.error}</p>
        </CardContent>
      )}

      <CardFooter xstyle={styles.footer}>
        <span {...stylex.props(styles.version)} title={versionTooltip(release)}>
          {versionLabel(release, current)}
        </span>
        {update.phase === "downloading" ? (
          <Button size="sm" variant="ghost" xstyle={styles.footerAction} onClick={() => void cancelDesktopUpdate()}>
            {t("common.cancel")}
          </Button>
        ) : isWorking ? null : update.canInstallInPlace ? (
          <Button size="sm" variant="secondary" xstyle={styles.footerAction} onClick={() => void installDesktopUpdate()}>
            {update.phase === "error" ? t("settings.retry") : t("update.installAndRestart")}
          </Button>
        ) : (
          <Button size="sm" variant="secondary" xstyle={styles.footerAction} onClick={() => void openDesktopUpdateDmg()}>
            {t("update.downloadDmg")}
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
