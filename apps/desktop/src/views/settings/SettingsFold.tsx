// A settings group folded away by default: a quiet heading that opens what is rarely needed.
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { IconChevronDownMedium, IconChevronRightMedium } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import { Icon } from "../../icon.tsx";
import { settingsStyles } from "./settings.styles.ts";

export function SettingsFold({ title, desc, defaultOpen = false, children }: { title: string; desc?: string; defaultOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const userToggledRef = useRef(false);
  const bodyId = useId();

  // If async settings arrive after mount and reveal a non-default choice, open once unless the person already toggled it.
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
              setOpen((v) => !v);
            }}
          >
            <Icon icon={open ? IconChevronDownMedium : IconChevronRightMedium} size={14} className={stylex.props(styles.chevron).className} />
            {title}
          </button>
        </h3>
        {!open && desc && <p {...stylex.props(settingsStyles.headDesc, styles.desc)}>{desc}</p>}
      </header>
      <div id={bodyId} hidden={!open}>
        {children}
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
    color: "inherit",
    font: "inherit",
    textAlign: "left",
    ":focus-visible": { outline: `2px solid ${colors.focus}`, outlineOffset: 2 },
  },
  chevron: {
    color: colors.muted,
  },
  desc: {
    paddingLeft: 20,
  },
});
