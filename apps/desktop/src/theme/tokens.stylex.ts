// StyleX typed design tokens: maps directly to the single-source CSS variables in `src/styles/tokens.css`,
// while keeping the colors a conversation may change (its bubbles, its send button) in StyleX `defineVars`.
// Must live in a `*.stylex.ts` file so StyleX's compiler can statically resolve cross-file references.
import * as stylex from "@stylexjs/stylex";

export const colors = stylex.defineConsts({
  page: "var(--gooko-page)",
  panel: "var(--gooko-panel)",
  card: "var(--gooko-card)",
  tray: "var(--gooko-tray)",
  /** A row on the tray color, under the pointer. */
  trayHover: "var(--gooko-tray-hover)",
  composerTray: "var(--gooko-composer-tray)",
  composerCard: "var(--gooko-composer-card)",
  line: "var(--gooko-line)",
  lineStrong: "var(--gooko-line-strong)",
  strong: "var(--gooko-strong)",
  ink: "var(--gooko-ink)",
  text: "var(--gooko-text)",
  muted: "var(--gooko-muted)",
  hint: "var(--gooko-hint)",
  faint: "var(--gooko-faint)",
  chip: "var(--gooko-chip)",
  chipHover: "var(--gooko-chip-hover)",
  hover: "var(--gooko-hover)",
  select: "var(--gooko-select)",
  accent: "var(--gooko-accent)",
  accentSoft: "var(--gooko-accent-soft)",
  link: "var(--gooko-link)",
  linkHover: "var(--gooko-link-hover)",
  danger: "var(--gooko-danger)",
  dangerSoft: "var(--gooko-danger-soft)",
  warn: "var(--gooko-warn)",
  warnSoft: "var(--gooko-warn-soft)",
  ok: "var(--gooko-ok)",
  okSoft: "var(--gooko-ok-soft)",
  merged: "var(--gooko-merged)",
  /** Dots only (`components/ui/Dot.tsx`): not read yet, waits on the person. Text takes `warn`. */
  dotNew: "var(--gooko-dot-new)",
  dotWait: "var(--gooko-dot-wait)",
  button: "var(--gooko-button)",
  onButton: "var(--gooko-on-button)",
  focus: "var(--gooko-focus)",
  composerBorder: "var(--gooko-composer-border)",
  imgHairline: "var(--gooko-img-hairline)",
  cmdBackdrop: "var(--gooko-cmd-backdrop)",
  navAssistantHover: "var(--gooko-nav-assistant-hover)",
  navAssistantSelect: "var(--gooko-nav-assistant-select)",
  qrPaper: "var(--gooko-qr-paper)",
  qrInk: "var(--gooko-qr-ink)",
  /** The tile behind a brand's logo in its own colors: white in light and dark. */
  brandPaper: "var(--gooko-brand-paper)",
  /** A letter on that tile, for a service without a logo. */
  brandInk: "var(--gooko-brand-ink)",
  /** A soft hover fill for quiet controls (ghost buttons, icon buttons). */
  wash: "var(--gooko-wash)",
  /** The raised thumb of a segmented control or toggle group: the card in light, a lighter gray in dark. */
  raised: "var(--gooko-raised)",
  /** Menus, selects and popovers: the card in light, a step above it in dark. */
  popover: "var(--gooko-popover)",
  tooltip: "var(--gooko-tooltip)",
  onTooltip: "var(--gooko-on-tooltip)",
  skeleton: "var(--gooko-skeleton)",
  skeletonSheen: "var(--gooko-skeleton-sheen)",
  /** The light band that sweeps across a loading label. */
  shine: "var(--gooko-shine)",
  /** Behind a code block or a log. */
  codeBg: "var(--gooko-code-bg)",
  /** Behind the picture beside first-run setup only, with the cards on it and a background image over it. */
  stage: "var(--gooko-stage)",
  stageCard: "var(--gooko-stage-card)",
  stageWash: "var(--gooko-stage-wash)",
  /** An off switch's track, and under the pointer. */
  switchOff: "var(--gooko-switch-off)",
  switchOffHover: "var(--gooko-switch-off-hover)",
  /** A switch's or slider's thumb. */
  knob: "var(--gooko-knob)",
  /** A scroll area's thumb, and under the pointer. */
  scrollThumb: "var(--gooko-scroll-thumb)",
  scrollThumbHover: "var(--gooko-scroll-thumb-hover)",
  /** Hover of a solid (primary) control. */
  buttonHover: "color-mix(in srgb, var(--gooko-button) 91%, transparent)",
  checkEdge: "var(--gooko-check-edge)",
  kbdFill: "var(--gooko-kbd-fill)",
  kbdEdge: "var(--gooko-kbd-edge)",
});

export const shadows = stylex.defineConsts({
  card: "var(--gooko-card-shadow)",
  composer: "var(--gooko-composer-shadow)",
  pop: "var(--gooko-pop-shadow)",
  /** Level 2: dialogs (docs/design-system.md §2). */
  modal: "var(--gooko-modal-shadow)",
  /** A secondary button or a field at rest, and hovered. */
  control: "var(--gooko-control-shadow)",
  controlHover: "var(--gooko-control-shadow-hover)",
  /** The thumb of a segmented control. */
  thumb: "var(--gooko-thumb-shadow)",
  /** A focused text field. */
  fieldFocus: "var(--gooko-field-focus)",
  fieldInvalid: "var(--gooko-field-invalid)",
  fieldInvalidFocus: "var(--gooko-field-invalid-focus)",
  /** A panel sliding in over the conversation from the right. */
  drawer: "-8px 0 24px -12px rgba(0, 0, 0, 0.22)",
  /** A tooltip: dark on light and on dark, so one soft drop. */
  tooltip: "0 4px 12px -4px rgba(0, 0, 0, 0.24)",
  /** One device pixel around something, outside or inside its edge. It takes no room. */
  hairline: "0 0 0 0.5px var(--gooko-line)",
  hairlineStrong: "0 0 0 0.5px var(--gooko-line-strong)",
  hairlineInset: "inset 0 0 0 0.5px var(--gooko-line)",
  hairlineInsetStrong: "inset 0 0 0 0.5px var(--gooko-line-strong)",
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

/** What the person wrote; `chatColors.ts` gives an assistant's chat its own. */
export const bubbleColors = stylex.defineVars({
  bg: "var(--gooko-bubble)",
  hover: "var(--gooko-bubble-hover)",
  ink: "var(--gooko-on-bubble)",
  muted: "var(--gooko-on-bubble-muted)",
  selection: "var(--gooko-bubble-selection)",
  border: "var(--gooko-bubble-edge)",
});

/** The composer's send button: ink, except in an assistant's chat (`chatColors.ts`). */
export const sendColors = stylex.defineVars({
  bg: "var(--gooko-button)",
  ink: "var(--gooko-on-button)",
});

/** What the keys have reached. `inside` for what fills its row or stands in something that clips. */
export const focusRing = stylex.defineConsts({
  line: "2px solid var(--gooko-focus)",
  outside: "2px",
  inside: "-2px",
});

/**
 * Text (docs/design-system.md §4): a size and the line that goes with it have the same name. `message` is a ratio, so
 * that smaller text inside a reply keeps it.
 */
export const fontSize = stylex.defineConsts({
  caption: "11px",
  small: "12px",
  code: "12px",
  body: "13px",
  title: "14px",
  input: "14px",
  message: "14px",
  heading: "16px",
  page: "20px",
});

export const lineHeight = stylex.defineConsts({
  caption: "16px",
  small: "16px",
  code: "20px",
  body: "20px",
  title: "20px",
  input: "22px",
  message: "calc(24 / 14)",
  heading: "24px",
  page: "28px",
});

export const typography = stylex.defineConsts({
  sans: "var(--gooko-font)",
  mono: "var(--gooko-mono)",
});

export const layout = stylex.defineConsts({
  headHeight: "var(--gooko-head-height)",
  gap: "var(--gooko-gap)",
  ease: "var(--gooko-ease)",
  /** At the sides of a conversation, its docks and its composer: one column of 680 px in the middle, 24 px clear of the edges when there is less. */
  columnInset: "max(24px, calc((100% - 680px) / 2))",
});

/** Durations (docs/design-system.md §5): `fast` for what is done often, `base` and `panel` for what opens, `slow` for what crosses the window. */
export const motion = stylex.defineConsts({
  fast: "120ms",
  base: "180ms",
  panel: "220ms",
  slow: "320ms",
});

/** How high a control is: a button, a field, a select and a segmented control of one size stand in one line. */
export const controlHeight = stylex.defineConsts({
  sm: "24px",
  md: "28px",
  lg: "32px",
});

export const radii = stylex.defineConsts({
  xs: "5px",
  sm: "7px",
  md: "10px",
  lg: "14px",
  xl: "18px",
  pill: "999px",
});

/** The bubbles of Gooko's own chat. */
export const mainBubble = stylex.createTheme(bubbleColors, {
  bg: "var(--gooko-bubble-main)",
  hover: "var(--gooko-bubble-main-hover)",
  border: "var(--gooko-bubble-main-edge)",
});
