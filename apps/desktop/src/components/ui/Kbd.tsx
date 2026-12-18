import * as stylex from "@stylexjs/stylex";
import { type ComponentPropsWithRef, useSyncExternalStore } from "react";
import { colors, typography } from "@/theme/tokens.stylex";
import { withClass, type XStyle } from "./sx.ts";

export type KbdPlatform = "mac" | "other";

export type KbdProps = ComponentPropsWithRef<"kbd"> & {
  /** One key or a combination: "mod" is ⌘ on a Mac and Ctrl elsewhere. */
  keys?: string | readonly string[];
  size?: "sm" | "md";
  platform?: KbdPlatform;
  xstyle?: XStyle;
};

/** A keyboard shortcut in one chip (⌘K). The chip takes its tint from the text around it. */
export function Kbd({ keys, size = "sm", platform, className, xstyle, children, ...rest }: KbdProps) {
  const detected = usePlatform();
  const os = platform ?? detected;
  const list = keys == null ? [] : (typeof keys === "string" ? [keys] : [...keys]).filter((k) => k.trim() !== "");
  const parts = list.map((k) => describe(k, os));
  if (!parts.length && (children == null || children === false || children === "")) return null;
  return (
    <kbd {...rest} {...withClass(className, stylex.props(styles.kbd, size === "md" && styles.md, xstyle))}>
      {parts.length ? (
        <>
          {/* The glyphs are for the eye; the spelled-out names for screen readers ("Command Shift P") */}
          <span {...stylex.props(styles.keys, os === "other" && styles.keysSpaced)} aria-hidden="true">
            {parts.map((p, i) => (
              <span key={i} {...stylex.props(p.glyph && styles.glyph)}>
                {p.label}
              </span>
            ))}
          </span>
          <span {...stylex.props(styles.sr)}>{parts.map((p) => p.spoken).join(" ")}</span>
        </>
      ) : (
        children
      )}
    </kbd>
  );
}

type Named = { mac: string; other: string; spoken: [mac: string, other: string]; glyph?: boolean };

const NAMED: Record<string, Named> = {
  mod: { mac: "⌘", other: "Ctrl", spoken: ["Command", "Control"], glyph: true },
  cmd: { mac: "⌘", other: "⌘", spoken: ["Command", "Command"], glyph: true },
  ctrl: { mac: "⌃", other: "Ctrl", spoken: ["Control", "Control"], glyph: true },
  alt: { mac: "⌥", other: "Alt", spoken: ["Option", "Alt"], glyph: true },
  shift: { mac: "⇧", other: "Shift", spoken: ["Shift", "Shift"], glyph: true },
  enter: { mac: "↵", other: "Enter", spoken: ["Return", "Enter"], glyph: true },
  esc: { mac: "Esc", other: "Esc", spoken: ["Escape", "Escape"] },
  tab: { mac: "Tab", other: "Tab", spoken: ["Tab", "Tab"] },
  space: { mac: "Space", other: "Space", spoken: ["Space", "Space"] },
  backspace: { mac: "⌫", other: "Backspace", spoken: ["Delete", "Backspace"], glyph: true },
  up: { mac: "↑", other: "↑", spoken: ["Up arrow", "Up arrow"], glyph: true },
  down: { mac: "↓", other: "↓", spoken: ["Down arrow", "Down arrow"], glyph: true },
  left: { mac: "←", other: "←", spoken: ["Left arrow", "Left arrow"], glyph: true },
  right: { mac: "→", other: "→", spoken: ["Right arrow", "Right arrow"], glyph: true },
};

const ALIAS: Record<string, string> = {
  command: "cmd",
  meta: "cmd",
  "⌘": "cmd",
  control: "ctrl",
  option: "alt",
  opt: "alt",
  return: "enter",
  escape: "esc",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
};

const describe = (raw: string, os: KbdPlatform) => {
  const key = raw.trim();
  const named = NAMED[ALIAS[key.toLowerCase()] ?? key.toLowerCase()];
  if (named) {
    const mac = os === "mac";
    const label = mac ? named.mac : named.other;
    return { label, spoken: named.spoken[mac ? 0 : 1], glyph: Boolean(named.glyph) && label.length === 1 };
  }
  const label = key.length === 1 ? key.toUpperCase() : key;
  return { label, spoken: label, glyph: false };
};

const noop = () => () => {};
const isMac = () => typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
const usePlatform = (): KbdPlatform => (useSyncExternalStore(noop, isMac, () => false) ? "mac" : "other");

const styles = stylex.create({
  kbd: {
    position: "relative",
    display: "inline-flex",
    flex: "none",
    alignItems: "center",
    justifyContent: "center",
    minWidth: 16,
    height: 16,
    margin: 0,
    paddingBlock: 0,
    paddingInline: 4,
    borderRadius: 4,
    backgroundColor: colors.kbdFill,
    boxShadow: `inset 0 0 0 0.5px ${colors.kbdEdge}`,
    fontFamily: typography.sans,
    fontSize: 10.5,
    fontWeight: 500,
    fontStyle: "normal",
    lineHeight: 1,
    letterSpacing: "0.02em",
    whiteSpace: "nowrap",
    verticalAlign: "middle",
    fontVariantNumeric: "tabular-nums",
    userSelect: "none",
  },
  md: { minWidth: 20, height: 20, paddingInline: 5, borderRadius: 5, fontSize: 12 },
  keys: { display: "inline-flex", alignItems: "center", gap: 1, direction: "ltr", unicodeBidi: "isolate" },
  keysSpaced: { gap: 3 },
  glyph: { fontSize: "1.1em" },
  sr: {
    position: "absolute",
    width: 1,
    height: 1,
    margin: -1,
    padding: 0,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
    borderWidth: 0,
  },
});
