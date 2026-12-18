// Compact session header PR pill with rich HoverCard (status badge, title, CI/review/conflict health, copyable branch).
import * as stylex from "@stylexjs/stylex";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { HoverCard } from "@/components/ui/HoverCard";
import { Tooltip } from "@/components/ui/Tooltip";
import { useCopyFeedback } from "@/components/ui/useCopyFeedback";
import { IconBranch, IconCheckmark1 } from "@/icons/central";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import type { ConversationPrSummary, PrInfo } from "../../../../../src/protocol.ts";
import { openPr, PrMark } from "../../components/PrMark.tsx";
import { type PrTone, prRepoLabel, prStateKey } from "../../format.ts";
import { useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";

const styles = stylex.create({
  prPill: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    height: 22,
    paddingBlock: 0,
    paddingInline: 7,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":hover": colors.line,
    },
    backgroundColor: {
      default: colors.chip,
      ":hover": colors.chipHover,
    },
    font: "inherit",
    WebkitAppRegion: "no-drag",
    transitionProperty: "background-color, border-color",
    transitionDuration: "120ms",
    transitionTimingFunction: "ease",
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: 8,
    minWidth: 0,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: 11.5,
    color: colors.muted,
  },
  repo: {
    fontFamily: typography.mono,
    fontVariantNumeric: "tabular-nums",
    color: colors.muted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  diff: {
    display: "inline-flex",
    gap: 4,
    marginLeft: "auto",
    flexShrink: 0,
    fontFamily: typography.mono,
    fontVariantNumeric: "tabular-nums",
  },
  diffAdd: { color: colors.ok },
  diffDel: { color: colors.danger },
  // Up to two lines: the card is where the full title is read.
  title: {
    fontSize: 13,
    fontWeight: 500,
    lineHeight: 1.4,
    color: colors.ink,
    overflow: "hidden",
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflowWrap: "anywhere",
  },
  health: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  healthChip: {
    display: "inline-flex",
    alignItems: "center",
    paddingBlock: 2,
    paddingInline: 6,
    borderRadius: radii.sm,
    backgroundColor: colors.chip,
    color: colors.muted,
    fontSize: 11,
    lineHeight: 1.3,
  },
  healthOk: { backgroundColor: colors.okSoft, color: colors.ok },
  healthWarn: { backgroundColor: colors.warnSoft, color: colors.warn },
  healthDanger: { backgroundColor: colors.dangerSoft, color: colors.danger },
  foot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minWidth: 0,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: colors.line,
    fontSize: 11.5,
    color: colors.muted,
  },
  branchBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    minWidth: 0,
    maxWidth: "100%",
    paddingBlock: 2,
    paddingInline: 5,
    marginLeft: -5,
    borderRadius: radii.sm,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": colors.hover,
    },
    color: {
      default: colors.muted,
      ":hover": colors.ink,
    },
    fontFamily: typography.mono,
    fontSize: 11,
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
  },
  branchText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  author: {
    flexShrink: 0,
    maxWidth: 96,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

const PR_BADGE_TONE: Record<PrTone, BadgeTone> = {
  open: "success",
  draft: "neutral",
  closed: "neutral",
  merged: "purple",
  failed: "danger",
  pending: "warning",
};

export function HeaderPrPill({
  pr,
  livePr,
  tone,
  branch,
  base,
}: {
  pr: Pick<ConversationPrSummary, "number" | "url" | "state" | "draft">;
  livePr?: PrInfo;
  tone: PrTone;
  branch?: string;
  base?: string;
}) {
  const t = useT();
  const branchCopy = useCopyFeedback();
  const healthItems: { key: string; text: string; tone?: "ok" | "warn" | "danger" }[] = [];
  if (livePr?.checks && livePr.checks.total > 0) {
    if (livePr.checks.failed > 0) {
      healthItems.push({ key: "ci", text: t("session.checksFailed", { count: livePr.checks.failed }), tone: "danger" });
    } else if (livePr.checks.pending > 0) {
      healthItems.push({ key: "ci", text: t("session.checksPending", { count: livePr.checks.pending }), tone: "warn" });
    } else {
      healthItems.push({ key: "ci", text: t("session.checksPassed", { count: livePr.checks.passed }), tone: "ok" });
    }
  }
  if (livePr?.reviewDecision === "APPROVED") {
    healthItems.push({ key: "review", text: t("session.reviewApproved"), tone: "ok" });
  } else if (livePr?.reviewDecision === "CHANGES_REQUESTED") {
    healthItems.push({ key: "review", text: t("session.reviewChangesRequested"), tone: "danger" });
  }
  if (livePr?.mergeable === "CONFLICTING") {
    healthItems.push({ key: "conflict", text: t("session.mergeConflict"), tone: "danger" });
  }
  if (livePr?.commentCount && livePr.commentCount > 0) {
    healthItems.push({
      key: "comments",
      text: t("session.prComments", { count: livePr.commentCount }),
    });
  }

  return (
    <HoverCard
      side="bottom"
      align="start"
      openDelay={180}
      closeDelay={160}
      width={340}
      content={
        <span {...stylex.props(styles.card)}>
          <span {...stylex.props(styles.head)}>
            <Badge size="sm" tone={PR_BADGE_TONE[tone]} dot={tone === "pending"} live={tone === "pending"}>
              {t(prStateKey(tone))}
            </Badge>
            <span {...stylex.props(styles.repo)}>{prRepoLabel(pr)}</span>
            {livePr?.additions !== undefined && livePr.deletions !== undefined && (
              <span {...stylex.props(styles.diff)}>
                <span {...stylex.props(styles.diffAdd)}>+{livePr.additions}</span>
                <span {...stylex.props(styles.diffDel)}>−{livePr.deletions}</span>
              </span>
            )}
          </span>
          {livePr?.title && <span {...stylex.props(styles.title)}>{livePr.title}</span>}
          {healthItems.length > 0 && (
            <span {...stylex.props(styles.health)}>
              {healthItems.map((item) => (
                <span
                  key={item.key}
                  {...stylex.props(
                    styles.healthChip,
                    item.tone === "ok" && styles.healthOk,
                    item.tone === "warn" && styles.healthWarn,
                    item.tone === "danger" && styles.healthDanger,
                  )}
                >
                  {item.text}
                </span>
              ))}
            </span>
          )}
          {(branch || livePr?.author) && (
            <span {...stylex.props(styles.foot)}>
              {branch ? (
                <Tooltip content={t("session.copyBranch")} side="top">
                  <button type="button" {...stylex.props(styles.branchBtn)} onClick={() => void branchCopy.copy(branch)}>
                    <Icon icon={branchCopy.copied ? IconCheckmark1 : IconBranch} size={11} />
                    <span {...stylex.props(styles.branchText)}>{base ? `${branch} → ${base}` : branch}</span>
                  </button>
                </Tooltip>
              ) : (
                <span />
              )}
              {livePr?.author && <span {...stylex.props(styles.author)}>{livePr.author}</span>}
            </span>
          )}
        </span>
      }
    >
      <button
        type="button"
        {...stylex.props(styles.prPill)}
        aria-label={t("session.openPr", { number: pr.number, state: t(prStateKey(tone)) })}
        onClick={() => openPr(pr.url)}
      >
        <PrMark number={pr.number} tone={tone} size="md" />
      </button>
    </HoverCard>
  );
}
