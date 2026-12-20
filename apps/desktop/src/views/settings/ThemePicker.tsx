// Visual theme picker (Settings → General → Appearance): three miniature Gooko window cards (System, Light, Dark)
// built on Base UI's RadioGroup so keyboard arrows and radio semantics match native macOS preferences.

import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import * as stylex from "@stylexjs/stylex";
import { sx } from "@/components/ui/sx";
import { IconCheckmark1, IconImac, IconMoon, IconSun } from "@/icons/central";
import { colors, layout, motion, radii, themePreview } from "@/theme/tokens.stylex";
import { useT } from "../../i18n.ts";
import { Icon, type IconComponent } from "../../icon.tsx";
import type { ThemeMode } from "../../theme.ts";

export interface ThemePickerProps {
  readonly value: ThemeMode;
  readonly onChange: (mode: ThemeMode) => void;
  readonly labelledBy?: string;
}

/** Miniature Gooko window schematic: sidebar + dialogue bubbles + composer bar in either fixed palette. */
function MiniWindow({ tone }: { readonly tone: "light" | "dark" }) {
  const dark = tone === "dark";
  return (
    <span aria-hidden="true" {...stylex.props(styles.mini, dark ? styles.miniDark : styles.miniLight)}>
      <span {...stylex.props(styles.miniSidebar, dark ? styles.miniSidebarDark : styles.miniSidebarLight)}>
        <span {...stylex.props(styles.miniDots)}>
          <span {...stylex.props(styles.miniDot, dark ? styles.miniBarDark : styles.miniBarLight)} />
          <span {...stylex.props(styles.miniDot, dark ? styles.miniBarDark : styles.miniBarLight)} />
          <span {...stylex.props(styles.miniDot, dark ? styles.miniBarDark : styles.miniBarLight)} />
        </span>
        <span {...stylex.props(styles.miniNavActive, dark ? styles.miniBarDark : styles.miniBarLight)} />
        <span {...stylex.props(styles.miniNavLine, dark ? styles.miniBarMutedDark : styles.miniBarMutedLight)} />
        <span {...stylex.props(styles.miniNavLineShort, dark ? styles.miniBarMutedDark : styles.miniBarMutedLight)} />
      </span>
      <span {...stylex.props(styles.miniMain)}>
        <span {...stylex.props(styles.miniUserBubble, dark ? styles.miniBubbleDark : styles.miniBubbleLight)} />
        <span {...stylex.props(styles.miniReplyGroup)}>
          <span {...stylex.props(styles.miniReplyLong, dark ? styles.miniBarDark : styles.miniBarLight)} />
          <span {...stylex.props(styles.miniReplyShort, dark ? styles.miniBarMutedDark : styles.miniBarMutedLight)} />
        </span>
        <span {...stylex.props(styles.miniComposer, dark ? styles.miniComposerDark : styles.miniComposerLight)} />
      </span>
    </span>
  );
}

/** Split-surface preview for System mode: fixed Light on the left half, fixed Dark on the right half. */
function SystemPreview() {
  return (
    <span aria-hidden="true" {...stylex.props(styles.splitWrap)}>
      <span {...stylex.props(styles.splitLayer)}>
        <MiniWindow tone="light" />
      </span>
      <span {...stylex.props(styles.splitLayer, styles.splitRight)}>
        <MiniWindow tone="dark" />
      </span>
    </span>
  );
}

export function ThemePicker({ value, onChange, labelledBy }: ThemePickerProps) {
  const t = useT();
  const options: readonly { readonly value: ThemeMode; readonly label: string; readonly icon: IconComponent }[] = [
    { value: "system", label: t("settings.themeSystem"), icon: IconImac },
    { value: "light", label: t("settings.themeLight"), icon: IconSun },
    { value: "dark", label: t("settings.themeDark"), icon: IconMoon },
  ];

  return (
    <RadioGroup
      value={value}
      onValueChange={(next) => onChange(next as ThemeMode)}
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : t("settings.theme")}
      className={sx(styles.grid)}
    >
      {options.map((opt) => (
        <Radio.Root
          key={opt.value}
          value={opt.value}
          className={sx(stylex.defaultMarker(), styles.card)}
          render={(props, state) => (
            <span {...props}>
              <span aria-hidden="true" {...stylex.props(styles.frame, state.checked && styles.frameChecked)}>
                {opt.value === "system" ? <SystemPreview /> : <MiniWindow tone={opt.value} />}
              </span>
              <span {...stylex.props(styles.captionRow)}>
                <span {...stylex.props(styles.captionLabel)}>
                  <Icon icon={opt.icon} size={13} className={sx(styles.captionIcon, state.checked && styles.captionIconChecked)} />
                  <span {...stylex.props(styles.caption, state.checked && styles.captionChecked)}>{opt.label}</span>
                </span>
                <span aria-hidden="true" {...stylex.props(styles.check, state.checked && styles.checkOn)}>
                  <Icon icon={IconCheckmark1} size={11} />
                </span>
              </span>
            </span>
          )}
        />
      ))}
    </RadioGroup>
  );
}

const COMPACT = "@container (max-width: 440px)" as const;
const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;

const styles = stylex.create({
  grid: {
    containerType: "inline-size",
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: { default: 10, [COMPACT]: 8 },
    width: "100%",
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: 7,
    minWidth: 0,
    padding: 0,
    margin: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    textAlign: "left",
    color: colors.text,
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 3,
    borderRadius: radii.sm,
    userSelect: "none",
  },
  frame: {
    position: "relative",
    display: "block",
    width: "100%",
    height: { default: 76, [COMPACT]: 62 },
    borderRadius: radii.sm,
    overflow: "hidden",
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: {
      default: colors.lineStrong,
      [stylex.when.ancestor(":hover")]: colors.muted,
    },
    transform: {
      default: null,
      [stylex.when.ancestor(":active")]: "scale(0.985)",
      [REDUCED_MOTION]: "none",
    },
    transitionProperty: "border-color, transform",
    transitionDuration: "140ms, 160ms",
    transitionTimingFunction: `ease, ${layout.ease}`,
  },
  frameChecked: {
    borderColor: {
      default: colors.ink,
      [stylex.when.ancestor(":hover")]: colors.ink,
    },
  },
  mini: {
    display: "flex",
    width: "100%",
    height: "100%",
  },
  miniLight: {
    backgroundColor: themePreview.lightCanvas,
  },
  miniDark: {
    backgroundColor: themePreview.darkCanvas,
  },
  miniSidebar: {
    width: "30%",
    height: "100%",
    overflow: "hidden",
    paddingTop: { default: 7, [COMPACT]: 6 },
    paddingInline: { default: 6, [COMPACT]: 4 },
    display: "flex",
    flexDirection: "column",
    gap: { default: 5, [COMPACT]: 4 },
    borderRightWidth: "0.5px",
    borderRightStyle: "solid",
  },
  miniDots: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    marginBottom: { default: 2, [COMPACT]: 1 },
    flexShrink: 0,
  },
  miniDot: {
    width: 3,
    height: 3,
    borderRadius: "50%",
    flexShrink: 0,
  },
  miniSidebarLight: {
    backgroundColor: themePreview.lightSidebar,
    borderRightColor: themePreview.lightLine,
  },
  miniSidebarDark: {
    backgroundColor: themePreview.darkSidebar,
    borderRightColor: themePreview.darkLine,
  },
  miniNavActive: {
    height: 5,
    width: "82%",
    borderRadius: 2,
  },
  miniNavLine: {
    height: 4,
    width: "68%",
    borderRadius: 2,
  },
  miniNavLineShort: {
    height: 4,
    width: "50%",
    borderRadius: 2,
  },
  miniMain: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    paddingTop: { default: 10, [COMPACT]: 7 },
    paddingBottom: { default: 7, [COMPACT]: 5 },
    paddingInline: { default: 8, [COMPACT]: 6 },
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    gap: { default: 5, [COMPACT]: 3 },
  },
  miniUserBubble: {
    alignSelf: "flex-end",
    width: "44%",
    height: { default: 9, [COMPACT]: 7 },
    borderRadius: 4,
    flexShrink: 0,
  },
  miniBubbleLight: {
    backgroundColor: themePreview.lightBubble,
  },
  miniBubbleDark: {
    backgroundColor: themePreview.darkBubble,
  },
  miniReplyGroup: {
    display: "flex",
    flexDirection: "column",
    gap: { default: 4, [COMPACT]: 3 },
    flexShrink: 0,
  },
  miniReplyLong: {
    width: "78%",
    height: 4,
    borderRadius: 2,
  },
  miniReplyShort: {
    width: "54%",
    height: 4,
    borderRadius: 2,
  },
  miniComposer: {
    height: { default: 12, [COMPACT]: 10 },
    width: "100%",
    borderRadius: 4,
    borderWidth: "0.5px",
    borderStyle: "solid",
    flexShrink: 0,
  },
  miniComposerLight: {
    backgroundColor: themePreview.lightSidebar,
    borderColor: themePreview.lightLine,
  },
  miniComposerDark: {
    backgroundColor: themePreview.darkSidebar,
    borderColor: themePreview.darkLine,
  },
  miniBarLight: {
    backgroundColor: themePreview.lightBar,
  },
  miniBarDark: {
    backgroundColor: themePreview.darkBar,
  },
  miniBarMutedLight: {
    backgroundColor: themePreview.lightBarMuted,
  },
  miniBarMutedDark: {
    backgroundColor: themePreview.darkBarMuted,
  },
  splitWrap: {
    position: "relative",
    display: "block",
    width: "100%",
    height: "100%",
  },
  splitLayer: {
    position: "absolute",
    inset: 0,
  },
  splitRight: {
    clipPath: "inset(0 0 0 50%)",
  },
  captionRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 4,
    minWidth: 0,
    paddingInline: 2,
  },
  captionLabel: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    minWidth: 0,
    flex: 1,
  },
  captionIcon: {
    flexShrink: 0,
    color: colors.muted,
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  captionIconChecked: {
    color: colors.strong,
  },
  caption: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
    fontSize: 12.5,
    lineHeight: "18px",
    fontWeight: 500,
    color: colors.text,
    transitionProperty: "color",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  captionChecked: {
    color: colors.strong,
  },
  check: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: 16,
    height: 16,
    borderRadius: "50%",
    backgroundColor: colors.button,
    color: colors.onButton,
    opacity: 0,
    transform: { default: "scale(0.75)", [REDUCED_MOTION]: "none" },
    transitionProperty: "opacity, transform",
    transitionDuration: motion.fast,
    transitionTimingFunction: layout.ease,
  },
  checkOn: {
    opacity: 1,
    transform: { default: "scale(1)", [REDUCED_MOTION]: "none" },
  },
});
