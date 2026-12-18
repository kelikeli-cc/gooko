import * as stylex from "@stylexjs/stylex";
import type { ComponentPropsWithRef, MouseEvent } from "react";
import { colors, radii } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { withClass, type XStyle } from "./sx.ts";

export type BreadcrumbItem = {
  label: string;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
};

export type BreadcrumbProps = Omit<ComponentPropsWithRef<"nav">, "children"> & {
  items: readonly BreadcrumbItem[];
  xstyle?: XStyle;
};

/** Where a page sits, on one line; the current (last) item shortens before anything wraps. */
export function Breadcrumb({ items, className, xstyle, "aria-label": ariaLabel, ...rest }: BreadcrumbProps) {
  const labels = useUi();
  if (items.length === 0) return null;
  return (
    <nav {...rest} aria-label={ariaLabel ?? labels.breadcrumb} {...withClass(className, stylex.props(styles.nav, xstyle))}>
      <ol {...stylex.props(styles.list)}>
        {items.map((item, i) => {
          const current = i === items.length - 1;
          return (
            <li key={`${i}-${item.label}`} {...stylex.props(styles.item, current && styles.itemCurrent)}>
              {i > 0 && (
                <span {...stylex.props(styles.sep)} aria-hidden="true">
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    width={14}
                    height={14}
                  >
                    <path d="M9 6s6 4.42 6 6-6 6-6 6" />
                  </svg>
                </span>
              )}
              {current ? (
                <span {...stylex.props(styles.crumb, styles.current)} aria-current="page" title={item.label}>
                  <span {...stylex.props(styles.label)}>{item.label}</span>
                </span>
              ) : item.onClick ? (
                <button type="button" {...stylex.props(styles.crumb, styles.link)} onClick={item.onClick} title={item.label}>
                  <span {...stylex.props(styles.label, styles.labelShort)}>{item.label}</span>
                </button>
              ) : (
                <span {...stylex.props(styles.crumb)} title={item.label}>
                  <span {...stylex.props(styles.label, styles.labelShort)}>{item.label}</span>
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const styles = stylex.create({
  nav: { display: "block", minWidth: 0, fontSize: 13, lineHeight: "20px", color: colors.muted },
  list: { display: "flex", alignItems: "center", minWidth: 0, margin: 0, padding: 0, listStyle: "none", whiteSpace: "nowrap" },
  item: { display: "flex", flex: "none", alignItems: "center", minWidth: 0 },
  itemCurrent: { flex: "0 1 auto" },
  sep: { display: "grid", flex: "none", placeItems: "center", width: 20, color: colors.faint },
  crumb: {
    display: "inline-flex",
    alignItems: "center",
    maxWidth: "100%",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    font: "inherit",
    color: "inherit",
  },
  link: {
    color: { default: "inherit", ":hover": colors.ink },
    transitionProperty: "color",
    transitionDuration: "120ms",
  },
  current: { fontWeight: 500, color: colors.ink },
  label: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  labelShort: { maxWidth: 200 },
});
