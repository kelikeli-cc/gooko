// A settings group folded away by default: a quiet heading that smoothly, interruptibly reveals what is rarely needed.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { colors, radii } from "@/theme/tokens.stylex";
import { Fold, FoldChevron } from "../../components/ui/Fold.tsx";
import { settingsStyles } from "./settings.styles.ts";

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
            <FoldChevron open={open} xstyle={[styles.chevron, !animated && styles.instant]} />
            {title}
          </button>
        </h3>
        {desc && (
          <Fold open={!open} xstyle={!animated && styles.instant}>
            <p {...stylex.props(settingsStyles.headDesc, styles.desc)}>{desc}</p>
          </Fold>
        )}
      </header>
      <Fold id={bodyId} open={open} xstyle={!animated && styles.instant} clip={styles.bodyClip}>
        <div {...stylex.props(styles.bodyInner)}>{children}</div>
      </Fold>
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
    transitionProperty: "color",
    transitionDuration: "140ms",
    transitionTimingFunction: "ease",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
  chevron: { color: colors.muted },
  desc: {
    paddingLeft: 20,
  },
  bodyClip: {
    // Keep card shadows and 4px focus-visible rings on flush-edge controls unclipped while animating height.
    paddingInline: 6,
    marginInline: -6,
  },
  bodyInner: {
    paddingBottom: 2,
  },
  // Suppress load-time transitions until the person actually toggles the fold.
  instant: { transitionProperty: "none" },
});
