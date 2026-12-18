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
    gap: 6,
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
        <Skeleton width={titleW} height={12} line />
        <Skeleton width={descW} height={10} line />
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
          <Skeleton width={160} height={30} radius={7} />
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
        <Skeleton width={136} height={24} radius={6} />
        {showSubtitle && <Skeleton width={240} height={12} line />}
      </header>
      <header {...stylex.props(settingsStyles.head, settingsStyles.headFirst)}>
        <Skeleton width={88} height={13} line />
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
    height: 128,
    paddingBlock: 12,
    paddingInline: 12,
  },
  foot: {
    display: "flex",
    justifyContent: "space-between",
  },
  bars: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 12,
    height: 124,
  },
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
  catalogBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
});

/** A multi-line text field (minRows 5) with its hint line under it. */
export function TextAreaSkeleton({ label }: { readonly label: string }) {
  return (
    <Loading label={label} xstyle={settingsStyles.standaloneField}>
      <div {...stylex.props(settingsStyles.card, shapeStyles.textArea, shapeStyles.flush)}>
        <Skeleton width="58%" height={12} line />
      </div>
      <div {...stylex.props(shapeStyles.foot)}>
        <Skeleton width={96} height={10} line />
        <Skeleton width={64} height={10} line />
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
          <Skeleton width={120} height={22} radius={6} />
        </div>
        <div {...stylex.props(settingsStyles.usageDays)}>
          <Skeleton width={84} height={10} line />
          <div {...stylex.props(shapeStyles.bars, shapeStyles.below)}>
            {BAR_HEIGHTS.map((h, i) => (
              <Skeleton key={i} width="100%" height={h} radius={4} />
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
            <Skeleton width={TITLE_WIDTHS[i % TITLE_WIDTHS.length]} height={12} line />
            <Skeleton width={DESC_WIDTHS[i % DESC_WIDTHS.length]} height={10} line />
          </span>
          <span {...stylex.props(shapeStyles.splitControls)}>
            <Skeleton width={180} height={30} radius={7} />
            <Skeleton width={96} height={30} radius={7} />
          </span>
        </div>
      ))}
    </Loading>
  );
}

/** The model list: its filter and search bar, then two folded provider headers. */
export function ModelCatalogSkeleton({ label }: { readonly label: string }) {
  return (
    <Loading label={label}>
      <div {...stylex.props(shapeStyles.catalogBar, shapeStyles.below)}>
        <Skeleton width={220} height={28} radius={7} />
        <Skeleton width={200} height={28} radius={7} />
      </div>
      <CardSkeleton rows={2} variant="list" label={label} bare />
    </Loading>
  );
}

/** People: a round picture, their name and a line under it, an action on the right. */
export function AvatarListSkeleton({ label, rows = 2 }: { readonly label: string; readonly rows?: number }) {
  return (
    <Loading label={label} xstyle={settingsStyles.card}>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} {...stylex.props(settingsStyles.row, i > 0 && settingsStyles.rowDivider)}>
          <span {...stylex.props(settingsStyles.rowMain)}>
            <Skeleton width={24} height={24} radius={12} />
            <span {...stylex.props(settingsStyles.label)}>
              <Skeleton width={TITLE_WIDTHS[i % TITLE_WIDTHS.length]} height={12} line />
              <Skeleton width={DESC_WIDTHS[i % DESC_WIDTHS.length]} height={10} line />
            </span>
          </span>
          <Skeleton width={24} height={24} radius={6} />
        </div>
      ))}
    </Loading>
  );
}
