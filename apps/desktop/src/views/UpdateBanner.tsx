// Compact sidebar footer update card built on Card / CardHeader / CardFooter.

import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/Card";
import { IconButton } from "@/components/ui/IconButton";
import { Spinner } from "@/components/ui/Spinner";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCrossMedium } from "@/icons/central";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import { cancelDesktopUpdate, dismissDesktopUpdate, installDesktopUpdate, openDesktopUpdateDmg, releaseNotes, useDesktopUpdate } from "../desktopUpdate.ts";
import { useT } from "../i18n.ts";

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
    fontSize: "12px",
    lineHeight: "17px",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  error: {
    margin: 0,
    fontSize: "12px",
    lineHeight: "17px",
    color: colors.danger,
  },
  progressTrack: {
    width: "100%",
    height: "3px",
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
    transitionDuration: "120ms",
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

export function UpdateBanner() {
  const t = useT();
  const update = useDesktopUpdate();
  if (!update) return null;

  const isWorking = update.phase === "downloading" || update.phase === "verifying" || update.phase === "extracting" || update.phase === "installing";
  const showBanner = isWorking || (update.available && !update.dismissed) || (update.phase === "error" && update.available);
  if (!showBanner || !update.release) return null;

  const pct = update.totalBytes > 0 ? Math.min(100, Math.max(0, Math.round((update.downloadedBytes / update.totalBytes) * 100))) : 0;
  const versionLabel = `v${update.release.version} (${update.release.build})`;
  const notes = releaseNotes(update.release);

  const headingText =
    update.phase === "downloading"
      ? t("update.downloadingPct", { pct: String(pct) })
      : update.phase === "verifying"
        ? t("update.verifying")
        : update.phase === "extracting"
          ? t("update.extracting")
          : update.phase === "installing"
            ? t("update.relaunching")
            : t("update.availableTitle");

  return (
    <Card as="section" role="status" aria-live="polite" xstyle={styles.card}>
      <CardHeader
        titleAs="p"
        title={
          <span {...stylex.props(styles.titleRow)}>
            {isWorking && <Spinner size={12} />}
            <span>{headingText}</span>
          </span>
        }
        description={
          !isWorking && notes ? (
            <span {...stylex.props(styles.notes)} title={notes}>
              {notes}
            </span>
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
        </CardContent>
      )}

      {update.phase === "error" && update.error && (
        <CardContent>
          <p {...stylex.props(styles.error)}>{update.error}</p>
        </CardContent>
      )}

      <CardFooter xstyle={styles.footer}>
        <span {...stylex.props(styles.version)}>{versionLabel}</span>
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
