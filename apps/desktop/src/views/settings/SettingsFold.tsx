// A settings group folded away by default: a quiet heading that smoothly, interruptibly reveals what is rarely needed.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { IconChevronRightMedium } from "@/icons/central";
import { colors, layout, radii } from "@/theme/tokens.stylex";
import { Icon } from "../../icon.tsx";
import { settingsStyles } from "./settings.styles.ts";

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

export function SettingsFold({ title, desc, defaultOpen = false, children }: { title: string; desc?: string; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const [animated, setAnimated] = useState(false);
  const userToggledRef = useRef(false);
  const bodyId = useId();

  // If async settings arrive after mount and reveal a non-default choice, open once silently unless already toggled.
  useEffect(() => {
    if (defaultOpen && !userToggledRef.current) setOpen(true);
  }, [defaultOpen]);

  return (
    <>
      <header {...stylex.props(settingsStyles.head)}>
        <h3 {...stylex.props(settingsStyles.headTitle)}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            {...stylex.props(styles.toggle)}
            onClick={() => {
              userToggledRef.current = true;
              setAnimated(true);
              setOpen((v) => !v);
            }}
          >
            <Icon
              icon={IconChevronRightMedium}
              size={14}
              className={stylex.props(styles.chevron, open && styles.chevronOpen, !animated && styles.instant).className}
            />
            {title}
          </button>
        </h3>
        {desc && (
          <div {...stylex.props(styles.descReveal, open && styles.descRevealClosed, !animated && styles.instant)} inert={open} aria-hidden={open || undefined}>
            <div {...stylex.props(styles.descClip)}>
              <p {...stylex.props(settingsStyles.headDesc, styles.desc)}>{desc}</p>
            </div>
          </div>
        )}
      </header>
      <div id={bodyId} {...stylex.props(styles.body, open && styles.bodyOpen, !animated && styles.instant)} inert={!open} aria-hidden={!open || undefined}>
        <div {...stylex.props(styles.bodyClip)}>
          <div {...stylex.props(styles.bodyInner)}>{children}</div>
        </div>
      </div>
    </>
  );
}

const styles = stylex.create({
  toggle: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    marginInline: -2,
    padding: 2,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: "transparent",
    color: {
      default: colors.text,
      ":hover": colors.strong,
    },
    font: "inherit",
    textAlign: "left",
    transformOrigin: "left center",
    transform: { default: null, ":active": "scale(0.985)", [REDUCED_MOTION]: "none" },
    transitionProperty: "color, transform",
    transitionDuration: "140ms, 160ms",
    transitionTimingFunction: `ease, ${layout.ease}`,
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
  chevron: {
    color: colors.muted,
    transitionProperty: { default: "rotate", [REDUCED_MOTION]: "none" },
    transitionDuration: "180ms",
    transitionTimingFunction: layout.ease,
  },
  chevronOpen: {
    rotate: "90deg",
  },
  descReveal: {
    display: "grid",
    gridTemplateRows: "1fr",
    opacity: 1,
    visibility: "visible",
    transitionProperty: { default: "grid-template-rows, opacity, visibility", [REDUCED_MOTION]: "none" },
    transitionDuration: "220ms, 180ms, 0s",
    transitionDelay: "0s, 0s, 0s",
    transitionTimingFunction: `${layout.ease}, ease, linear`,
  },
  descRevealClosed: {
    gridTemplateRows: "0fr",
    opacity: 0,
    visibility: "hidden",
    transitionDelay: "0s, 0s, 220ms",
  },
  descClip: {
    minHeight: 0,
    overflow: "hidden",
  },
  desc: {
    paddingLeft: 20,
  },
  body: {
    display: "grid",
    gridTemplateRows: "0fr",
    opacity: 0,
    visibility: "hidden",
    transitionProperty: { default: "grid-template-rows, opacity, visibility", [REDUCED_MOTION]: "none" },
    transitionDuration: "220ms, 180ms, 0s",
    transitionDelay: "0s, 0s, 220ms",
    transitionTimingFunction: `${layout.ease}, ease, linear`,
  },
  bodyOpen: {
    gridTemplateRows: "1fr",
    opacity: 1,
    visibility: "visible",
    transitionDelay: "0s, 0s, 0s",
  },
  bodyClip: {
    minHeight: 0,
    overflow: "hidden",
    // Keep card shadows and 4px focus-visible rings on flush-edge controls unclipped while animating height.
    paddingInline: 6,
    marginInline: -6,
  },
  bodyInner: {
    paddingBottom: 2,
  },
  // Suppress load-time transitions until the person actually toggles the fold.
  instant: {
    transitionProperty: "none",
    transitionDelay: "0s",
  },
});
