// Shared loading skeletons for Settings sections and lazy page fallbacks.
// Always uses a single <Loading> wrapper per region so the 150ms anti-flash fade-in fires once.
import * as stylex from "@stylexjs/stylex";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { settingsStyles } from "./settings.styles.ts";

export type CardSkeletonVariant = "input" | "toggle" | "list";

const TITLE_WIDTHS = [112, 136, 104, 128] as const;
const DESC_WIDTHS = [212, 176, 232, 196] as const;

const skelStyles = stylex.create({
  pageHeader: {
    display: "flex",
    flexDirection: "column",
    gap: 4,
  },
});

export interface CardSkeletonProps {
  readonly rows?: number;
  readonly variant?: CardSkeletonVariant;
  readonly label: string;
  /** Render as a plain card without its own <Loading> wrapper when nested inside PageSkeleton. */
  readonly bare?: boolean;
  readonly xstyle?: stylex.StyleXStyles;
}

export function CardSkeleton({ rows = 2, variant = "input", label, bare = false, xstyle }: CardSkeletonProps) {
  const content = Array.from({ length: rows }, (_, i) => {
    const titleW = TITLE_WIDTHS[i % TITLE_WIDTHS.length];
    const descW = DESC_WIDTHS[i % DESC_WIDTHS.length];
    const textBlock = (
      <span {...stylex.props(settingsStyles.label)}>
        <Skeleton width={titleW} height={12} line={20} />
        <Skeleton width={descW} height={10} line={16} />
      </span>
    );
    return (
      <div key={i} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
        {variant === "list" ? (
          <span {...stylex.props(settingsStyles.rowMain)}>
            <Skeleton width={28} height={28} radius={7} />
            {textBlock}
          </span>
        ) : (
          textBlock
        )}
        {variant === "list" ? (
          <span {...stylex.props(settingsStyles.control)}>
            <Skeleton width={24} height={24} radius={6} />
            <Skeleton width={28} height={18} radius={9} />
          </span>
        ) : variant === "toggle" ? (
          <Skeleton width={i === 0 ? 36 : 132} height={i === 0 ? 20 : 28} radius={i === 0 ? 10 : 7} />
        ) : (
          <Skeleton width={160} height={28} radius={6} />
        )}
      </div>
    );
  });

  if (bare) {
    return <section {...stylex.props(settingsStyles.card, xstyle)}>{content}</section>;
  }
  return (
    <Loading label={label} xstyle={[settingsStyles.card, xstyle]}>
      {content}
    </Loading>
  );
}

export interface PageSkeletonProps {
  readonly label: string;
  readonly rows?: number;
  readonly variant?: CardSkeletonVariant;
  readonly showSubtitle?: boolean;
}

export function PageSkeleton({ label, rows = 2, variant = "input", showSubtitle = false }: PageSkeletonProps) {
  return (
    <Loading label={label}>
      <header {...stylex.props(skelStyles.pageHeader)}>
        <Skeleton width={136} height={24} radius={6} line={32} />
        {showSubtitle && <Skeleton width={240} height={12} line={20} />}
      </header>
      <header {...stylex.props(settingsStyles.head, settingsStyles.headFirst)}>
        <Skeleton width={88} height={13} line={20} />
      </header>
      <CardSkeleton rows={rows} variant={variant} label={label} bare />
    </Loading>
  );
}

const shapeStyles = stylex.create({
  textArea: {
    display: "grid",
    alignContent: "start",
    gap: 10,
    boxSizing: "border-box",
    height: 74,
    paddingBlock: 6,
    paddingInline: 10,
  },
  // Its foot stands as near as that of a TextArea.
  textField: { gap: 6 },
  foot: {
    display: "flex",
    justifyContent: "space-between",
  },
  bars: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 12,
    height: 149,
    // The dates under the bars.
    paddingBottom: 24,
  },
  bar: { flex: 1 },
  splitControls: {
    display: "flex",
    gap: 8,
  },
  flush: {
    marginTop: 0,
  },
  below: {
    marginTop: 12,
  },
});

/** A multi-line text field (minRows 5) with its hint line under it. */
export function TextAreaSkeleton({ label }: { readonly label: string }) {
  return (
    <Loading label={label} xstyle={[settingsStyles.standaloneField, shapeStyles.textField]}>
      <div {...stylex.props(settingsStyles.card, shapeStyles.textArea, shapeStyles.flush)}>
        <Skeleton width="58%" height={12} line={20} />
      </div>
      <div {...stylex.props(shapeStyles.foot)}>
        <Skeleton width={96} height={10} line={16} />
        <Skeleton width={64} height={10} line={16} />
      </div>
    </Loading>
  );
}

const BAR_HEIGHTS = [38, 64, 22, 88, 52, 104, 70] as const;

/** Today's number, then the last seven days as columns. */
export function UsageSkeleton({ label }: { readonly label: string }) {
  return (
    <Loading label={label}>
      <section {...stylex.props(settingsStyles.card)}>
        <div {...stylex.props(settingsStyles.usageHero)}>
          <Skeleton width={120} height={22} radius={6} line={28} />
        </div>
        <div {...stylex.props(settingsStyles.usageDays, settingsStyles.rowDivider)}>
          <Skeleton width={84} height={10} line={16} />
          <div {...stylex.props(shapeStyles.bars, shapeStyles.below)}>
            {BAR_HEIGHTS.map((h, i) => (
              <Skeleton key={i} height={h} radius={4} xstyle={shapeStyles.bar} />
            ))}
          </div>
        </div>
      </section>
    </Loading>
  );
}

/** The default model rows: a label on the left, two selects side by side on the right. */
export function ModelDefaultsSkeleton({ label, rows = 2 }: { readonly label: string; readonly rows?: number }) {
  return (
    <Loading label={label} xstyle={settingsStyles.card}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.label)}>
            <Skeleton width={TITLE_WIDTHS[i % TITLE_WIDTHS.length]} height={12} line={20} />
            <Skeleton width={DESC_WIDTHS[i % DESC_WIDTHS.length]} height={10} line={16} />
          </span>
          <span {...stylex.props(shapeStyles.splitControls)}>
            <Skeleton width={248} height={28} radius={6} />
            <Skeleton width={112} height={28} radius={6} />
          </span>
        </div>
      ))}
    </Loading>
  );
}

/** People: a round picture, their name and a line under it, an action on the right. */
export function AvatarListSkeleton({ label, rows = 2 }: { readonly label: string; readonly rows?: number }) {
  return (
    <Loading label={label} xstyle={[settingsStyles.card, settingsStyles.headFirst]}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.rowMain)}>
            <Skeleton width={24} height={24} radius={12} />
            <span {...stylex.props(settingsStyles.label)}>
              <Skeleton width={TITLE_WIDTHS[i % TITLE_WIDTHS.length]} height={12} line={20} />
              <Skeleton width={DESC_WIDTHS[i % DESC_WIDTHS.length]} height={10} line={16} />
            </span>
          </span>
          <Skeleton width={24} height={24} radius={6} />
        </div>
      ))}
    </Loading>
  );
}
