// StyleX typed design tokens: maps directly to the single-source CSS variables in `src/styles/tokens.css`,
// while keeping the colors a conversation may change (its bubbles, its send button) in StyleX `defineVars`.
// Must live in a `*.stylex.ts` file so StyleX's compiler can statically resolve cross-file references.
import * as stylex from "@stylexjs/stylex";

export const colors = stylex.defineConsts({
  page: "var(--page)",
  panel: "var(--panel)",
  card: "var(--card)",
  tray: "var(--tray)",
  /** A row on the tray color, under the pointer. */
  trayHover: "var(--tray-hover)",
  composerTray: "var(--composer-tray)",
  composerCard: "var(--composer-card)",
  line: "var(--line)",
  lineStrong: "var(--line-strong)",
  strong: "var(--strong)",
  ink: "var(--ink)",
  text: "var(--text)",
  muted: "var(--muted)",
  hint: "var(--hint)",
  faint: "var(--faint)",
  chip: "var(--chip)",
  chipHover: "var(--chip-hover)",
  hover: "var(--hover)",
  select: "var(--select)",
  accent: "var(--accent)",
  accentSoft: "var(--accent-soft)",
  link: "var(--link)",
  linkHover: "var(--link-hover)",
  danger: "var(--danger)",
  dangerSoft: "var(--danger-soft)",
  warn: "var(--warn)",
  warnSoft: "var(--warn-soft)",
  ok: "var(--ok)",
  okSoft: "var(--ok-soft)",
  merged: "var(--merged)",
  mergedSoft: "var(--merged-soft)",
  /** Dots only (`components/ui/Dot.tsx`): not read yet, waits on the person. Text takes `warn`. */
  dotNew: "var(--dot-new)",
  dotWait: "var(--dot-wait)",
  button: "var(--button)",
  onButton: "var(--on-button)",
  focus: "var(--focus)",
  composerBorder: "var(--composer-border)",
  imgHairline: "var(--img-hairline)",
  cmdBackdrop: "var(--cmd-backdrop)",
  navAssistantHover: "var(--nav-assistant-hover)",
  navAssistantSelect: "var(--nav-assistant-select)",
  qrPaper: "var(--qr-paper)",
  qrInk: "var(--qr-ink)",
  /** The tile behind a brand's logo in its own colors: white in light and dark. */
  brandPaper: "var(--brand-paper)",
  /** A letter on that tile, for a service without a logo. */
  brandInk: "var(--brand-ink)",
  /** A soft hover fill for quiet controls (ghost buttons, icon buttons). */
  wash: "var(--wash)",
  /** The raised thumb of a segmented control or toggle group: the card in light, a lighter gray in dark. */
  raised: "var(--raised)",
  /** Menus, selects and popovers: the card in light, a step above it in dark. */
  popover: "var(--popover)",
  tooltip: "var(--tooltip)",
  onTooltip: "var(--on-tooltip)",
  skeleton: "var(--skeleton)",
  skeletonSheen: "var(--skeleton-sheen)",
  /** The light band that sweeps across a loading label. */
  shine: "var(--shine)",
  /** Behind a code block or a log. */
  codeBg: "var(--code-bg)",
  /** Behind the picture beside first-run setup only, with the cards on it and a background image over it. */
  stage: "var(--stage)",
  stageCard: "var(--stage-card)",
  stageWash: "var(--stage-wash)",
  /** An off switch's track, and under the pointer. */
  switchOff: "var(--switch-off)",
  switchOffHover: "var(--switch-off-hover)",
  /** A switch's or slider's thumb. */
  knob: "var(--knob)",
  /** A scroll area's thumb, and under the pointer. */
  scrollThumb: "var(--scroll-thumb)",
  scrollThumbHover: "var(--scroll-thumb-hover)",
  /** Hover of a solid (primary) control. */
  buttonHover: "color-mix(in srgb, var(--button) 91%, transparent)",
  checkEdge: "var(--check-edge)",
  kbdFill: "var(--kbd-fill)",
  kbdEdge: "var(--kbd-edge)",
});

export const shadows = stylex.defineConsts({
  card: "var(--card-shadow)",
  composer: "var(--composer-shadow)",
  pop: "var(--pop-shadow)",
  /** Level 2: dialogs (docs/design-system.md §2). */
  modal: "var(--modal-shadow)",
  /** A secondary button or a field at rest, and hovered. */
  control: "var(--control-shadow)",
  controlHover: "var(--control-shadow-hover)",
  /** The thumb of a segmented control. */
  thumb: "var(--thumb-shadow)",
  /** A focused text field. */
  fieldFocus: "var(--field-focus)",
  fieldInvalid: "var(--field-invalid)",
  fieldInvalidFocus: "var(--field-invalid-focus)",
  /** A panel sliding in over the conversation from the right. */
  drawer: "-8px 0 24px -12px rgba(0, 0, 0, 0.22)",
  /** A tooltip: dark on light and on dark, so one soft drop. */
  tooltip: "0 4px 12px -4px rgba(0, 0, 0, 0.24)",
});

/** Marks drawn over photos, video and the dark message bubble, and the dim behind a drawer: the same in both themes. */
export const overlay = stylex.defineConsts({
  /** Behind a panel that slides in over the conversation. */
  backdrop: "rgba(0, 0, 0, 0.24)",
  /** Behind a dialog. */
  dialog: "rgba(0, 0, 0, 0.16)",
  ink: "#ffffff",
  inkMuted: "rgba(255, 255, 255, 0.78)",
  /** Behind a label or a play mark on a picture. */
  scrim: "rgba(20, 20, 22, 0.56)",
  /** Over a whole thumbnail while it uploads. */
  dim: "rgba(0, 0, 0, 0.25)",
  /** A small button on a thumbnail. */
  button: "rgba(0, 0, 0, 0.62)",
  buttonHover: "rgba(0, 0, 0, 0.84)",
  /** Behind a video that fills the screen. */
  stage: "#000000",
  /** A player's time line, and the part of it that has been loaded. */
  track: "rgba(255, 255, 255, 0.2)",
  trackLoaded: "rgba(255, 255, 255, 0.24)",
});

/** Fixed light/dark miniature-window colors for the appearance theme cards (same palette as tokens.css). */
export const themePreview = stylex.defineConsts({
  lightSidebar: "#f4f4f5",
  lightCanvas: "#ffffff",
  lightLine: "rgba(0, 0, 0, 0.08)",
  lightBar: "rgba(0, 0, 0, 0.14)",
  lightBarMuted: "rgba(0, 0, 0, 0.08)",
  lightBubble: "#18181b",
  darkSidebar: "#141416",
  darkCanvas: "#1b1b1e",
  darkLine: "rgba(255, 255, 255, 0.1)",
  darkBar: "rgba(255, 255, 255, 0.2)",
  darkBarMuted: "rgba(255, 255, 255, 0.1)",
  darkBubble: "#3f3f46",
});

/**
 * Stacking order (docs/design-system.md §7). Inside `#root` (isolated) the app's own layers go up to 20; the command
 * palette, also in `#root`, takes `overlay` there. Everything portaled to `body` (menus, selects, tooltips, dialogs,
 * the lightbox, the video player) shares `overlay` and stacks by the order it opened, as the browser's top layer did;
 * toasts sit above all of them.
 */
export const zIndex = stylex.defineConsts({
  sticky: "10",
  header: "20",
  overlay: "1000",
  toast: "1100",
});

export const bubbleColors = stylex.defineVars({
  bg: "#0a0a0c",
  hover: "#1a1a1e",
  ink: "rgba(255, 255, 255, 0.95)",
  muted: "rgba(255, 255, 255, 0.62)",
  selection: "rgba(255, 255, 255, 0.24)",
  border: "transparent",
});

/** The composer's send button: ink, except in an assistant's chat (`chatColors.ts`). */
export const sendColors = stylex.defineVars({
  bg: "var(--button)",
  ink: "var(--on-button)",
});

export const typography = stylex.defineConsts({
  sans: "var(--font)",
  mono: "var(--mono)",
});

export const layout = stylex.defineConsts({
  headHeight: "var(--head-height)",
  gap: "var(--gap)",
  ease: "var(--ease)",
});

/** Durations (docs/design-system.md §5): `fast` for what is done often, `base` and `panel` for what opens. */
export const motion = stylex.defineConsts({
  fast: "120ms",
  base: "180ms",
  panel: "220ms",
});

export const radii = stylex.defineConsts({
  xs: "5px",
  sm: "7px",
  md: "10px",
  lg: "14px",
  xl: "18px",
  pill: "999px",
});

export const darkBubbleDefaultTheme = stylex.createTheme(bubbleColors, {
  bg: "#2a2a2f",
  hover: "#333339",
  ink: "rgba(255, 255, 255, 0.92)",
  border: "rgba(255, 255, 255, 0.08)",
});

export const lightBubbleMain = stylex.createTheme(bubbleColors, { bg: "#0d1620", hover: "#152230" });

export const darkBubbleMain = stylex.createTheme(bubbleColors, {
  bg: "#213040",
  hover: "#293b4f",
  ink: "rgba(255, 255, 255, 0.92)",
  border: "rgba(164, 200, 236, 0.14)",
});
