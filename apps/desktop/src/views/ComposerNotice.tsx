// A line at the top of the composer for what it could not do (too many files, sending while one still uploads): it sits
// where the person is looking, instead of a toast across the window, and goes after a while. What is wrong with one file
// is said on that file (components/FileCard.tsx).
import * as stylex from "@stylexjs/stylex";
import { useCallback, useEffect, useRef, useState } from "react";
import { IconCrossMedium, IconExclamationTriangle } from "@/icons/central";
import { colors, radii } from "@/theme/tokens.stylex";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";

const SHOWN_MS = 6000;

export function useComposerNotice() {
  const [notice, setNotice] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const clear = useCallback(() => {
    clearTimeout(timer.current);
    setNotice("");
  }, []);
  const say = useCallback((text: string) => {
    clearTimeout(timer.current);
    setNotice(text);
    timer.current = setTimeout(() => setNotice(""), SHOWN_MS);
  }, []);
  return { notice, say, clear };
}

export function ComposerNotice({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  const t = useT();
  return (
    <div role="alert" {...stylex.props(styles.notice)}>
      <Icon icon={IconExclamationTriangle} size={14} className={stylex.props(styles.mark).className} />
      <span {...stylex.props(styles.text)}>{text}</span>
      <button type="button" aria-label={t("common.close")} onClick={onDismiss} {...stylex.props(styles.close)}>
        <Icon icon={IconCrossMedium} size={14} />
      </button>
    </div>
  );
}

const styles = stylex.create({
  notice: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    paddingTop: 10,
    paddingRight: 10,
    paddingLeft: 16,
    color: colors.strong,
    fontSize: 12.5,
    lineHeight: "18px",
  },
  mark: { flex: "none", marginTop: 2, color: colors.danger },
  text: { flex: 1, minWidth: 0, overflowWrap: "anywhere" },
  close: {
    display: "inline-grid",
    flex: "none",
    placeItems: "center",
    width: 18,
    height: 18,
    padding: 0,
    borderWidth: 0,
    borderRadius: radii.xs,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.muted, ":hover": colors.ink },
    transitionProperty: "background-color, color",
    transitionDuration: "120ms",
  },
});
