import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef, ElementType, ReactNode } from "react";
import { colors, radii, shadows, typography } from "@/theme/tokens.stylex";
import { withClass, type XStyle } from "./sx.ts";

/** Secondary text inside a card (description, footer, icon); a caller may set `"--card-muted"` in its xstyle. */
const MUTED = "var(--card-muted)";

export type CardProps = ComponentPropsWithRef<"div"> & {
  as?: "div" | "section" | "article" | "li";
  selected?: boolean;
  xstyle?: XStyle;
};

/** A surface at level 0 (docs/design-system.md §2): a hairline ring, no drop shadow. */
export function Card({ as = "div", selected, className, xstyle, children, ...rest }: CardProps) {
  const Tag = as as ElementType;
  return (
    <Tag {...rest} {...withClass(className, stylex.props(styles.card, selected && styles.selected, xstyle))}>
      {children}
    </Tag>
  );
}

export type CardHeaderProps = Omit<ComponentPropsWithRef<"div">, "title"> & {
  title?: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  titleAs?: "h2" | "h3" | "h4" | "p";
  xstyle?: XStyle;
};

const has = (n: ReactNode) => n != null && n !== false && n !== "";

export function CardHeader({ title, description, icon, action, titleAs = "h3", className, xstyle, children, ...rest }: CardHeaderProps) {
  const Title = titleAs as ElementType;
  return (
    <div {...rest} {...withClass(className, stylex.props(styles.head, xstyle))}>
      {has(icon) && <span {...stylex.props(styles.icon)}>{icon}</span>}
      <div {...stylex.props(styles.titles)}>
        {has(title) && <Title {...stylex.props(styles.title)}>{title}</Title>}
        {has(description) && <p {...stylex.props(styles.desc)}>{description}</p>}
        {children}
      </div>
      {has(action) && <div {...stylex.props(styles.action)}>{action}</div>}
    </div>
  );
}

export type CardSectionProps = ComponentPropsWithRef<"div"> & { xstyle?: XStyle };

export function CardContent({ className, xstyle, ...rest }: CardSectionProps) {
  return <div {...rest} {...withClass(className, stylex.props(styles.body, xstyle))} />;
}

export function CardFooter({ className, xstyle, ...rest }: CardSectionProps) {
  return <div {...rest} {...withClass(className, stylex.props(styles.foot, xstyle))} />;
}

const styles = stylex.create({
  card: {
    "--card-muted": colors.muted,
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: 12,
    minWidth: 0,
    margin: 0,
    padding: 16,
    borderRadius: radii.md,
    backgroundColor: colors.card,
    boxShadow: shadows.card,
    color: colors.ink,
    fontFamily: typography.sans,
    fontSize: 13,
    lineHeight: "20px",
    textAlign: "start",
    listStyle: "none",
    transitionProperty: "background-color",
    transitionDuration: "160ms",
  },
  selected: {
    backgroundColor: `color-mix(in srgb, ${colors.ink} 3.5%, ${colors.card})`,
    boxShadow: `0 0 0 0.5px ${colors.lineStrong}`,
  },
  head: { display: "flex", alignItems: "flex-start", gap: 12, minWidth: 0 },
  icon: {
    display: "flex",
    flex: "none",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 20,
    minHeight: 20,
    color: MUTED,
  },
  titles: { display: "grid", flex: 1, gap: 2, minWidth: 0 },
  title: {
    margin: 0,
    fontSize: 13,
    lineHeight: "20px",
    fontWeight: 500,
    color: colors.strong,
    overflowWrap: "anywhere",
  },
  desc: { margin: 0, fontSize: 13, lineHeight: "20px", color: MUTED, overflowWrap: "anywhere" },
  action: { display: "flex", flex: "none", alignItems: "center", gap: 4, height: 20 },
  body: { minWidth: 0, overflowWrap: "anywhere" },
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
    minHeight: 28,
    fontSize: 12,
    lineHeight: "16px",
    color: MUTED,
  },
});
