import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { IconFileText } from "@/icons/central";
import { colors, typography } from "@/theme/tokens.stylex";
import { Glyph, type GlyphSource } from "./glyph.tsx";
import { withClass, type XStyle } from "./sx.ts";

export type EmptyStateProps = Omit<ComponentPropsWithRef<"div">, "title"> & {
  title: ReactNode;
  text?: ReactNode;
  action?: ReactNode;
  /** null: no icon tile, the title moves up. */
  icon?: GlyphSource;
  /** No frame: the panel or page around it is the frame. */
  bare?: boolean;
  /** Fills its parent's height, the content in the middle. */
  tall?: boolean;
  xstyle?: XStyle;
};

/** What a list or page says when there is nothing in it yet, and what to do about it. */
export function EmptyState({ title, text, action, icon = IconFileText, bare, tall, className, xstyle, ...rest }: EmptyStateProps) {
  const hasIcon = icon != null && icon !== false;
  return (
    <div {...rest} {...withClass(className, stylex.props(styles.root, bare ? styles.bare : styles.framed, tall && styles.tall, xstyle))}>
      {hasIcon && (
        <span {...stylex.props(styles.icon)} aria-hidden="true">
          <span {...stylex.props(styles.glyph)}>
            <Glyph icon={icon} size={20} />
          </span>
        </span>
      )}
      <p {...stylex.props(styles.title, hasIcon && styles.titleAfterIcon)}>{title}</p>
      {text != null && text !== false && <p {...stylex.props(styles.text)}>{text}</p>}
      {action != null && action !== false && <div {...stylex.props(styles.action)}>{action}</div>}
    </div>
  );
}

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    minWidth: 0,
    fontFamily: typography.sans,
    fontSize: 13,
    lineHeight: "20px",
    textAlign: "center",
  },
  framed: {
    paddingTop: { default: 48, "@media (max-width: 560px)": 36 },
    paddingInline: { default: 24, "@media (max-width: 560px)": 18 },
    paddingBottom: { default: 52, "@media (max-width: 560px)": 40 },
    borderRadius: 12,
    backgroundColor: `color-mix(in srgb, ${colors.strong} 2.5%, transparent)`,
    boxShadow: `inset 0 0 0 0.5px ${colors.line}`,
  },
  bare: { padding: 0 },
  tall: { justifyContent: "center", minHeight: "100%" },
  icon: {
    display: "grid",
    placeItems: "center",
    flex: "none",
    width: 42,
    height: 42,
    borderRadius: 11,
    backgroundColor: colors.chip,
    color: colors.muted,
  },
  glyph: { display: "grid", width: 20, height: 20 },
  title: { maxWidth: "100%", margin: 0, fontWeight: 500, color: colors.strong, overflowWrap: "anywhere" },
  titleAfterIcon: { marginTop: 16 },
  text: { maxWidth: 430, marginTop: 4, marginBottom: 0, marginInline: 0, color: colors.muted, textWrap: "balance", overflowWrap: "anywhere" },
  action: { display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8, marginTop: 18 },
});
