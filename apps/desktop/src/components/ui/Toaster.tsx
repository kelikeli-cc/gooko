import { Toast } from "@base-ui/react/toast";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useLayoutEffect, useState } from "react";
import { Icon } from "@/icon";
import { IconCheckmark1, IconCrossMedium, IconExclamationTriangle } from "@/icons/central";
import { colors, layout, radii, shadows, zIndex } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { sx } from "./sx.ts";

// Toasts are the last resort (docs/design-system.md, feedback rules): for what has an action or an undo, for things
// done without a visible control (a menu item, a shortcut), and for what happened elsewhere with no place on the page.
// One stack in the bottom right corner, over the composer where the window is too narrow for both; the same text again
// within 2 s shows once.

type Kind = "default" | "success" | "error" | "info";
export type ToastAction = { label: string; onClick: () => void };
export type ToastOptions = {
  action?: ToastAction;
  description?: ReactNode;
  /** In ms; 2.2 s by default, 5 s for errors and toasts with a button. */
  duration?: number;
};

const manager = Toast.createToastManager();
const recent = new Map<string, number>();
const DEDUPE_MS = 2000;

function show(type: Kind, title: ReactNode, options?: ToastOptions) {
  // The same words twice in a row show once; one with a button (Undo) always shows.
  const key =
    typeof title === "string" && !options?.action && (options?.description == null || typeof options.description === "string")
      ? `${type}\0${title}\0${options?.description ?? ""}`
      : null;
  const now = Date.now();
  if (key) {
    if ((recent.get(key) ?? 0) > now - DEDUPE_MS) return;
    recent.set(key, now);
    for (const [k, at] of recent) if (at < now - DEDUPE_MS) recent.delete(k);
  }
  const action = options?.action;
  const id = manager.add({
    title,
    description: options?.description,
    type,
    // Errors and anything with a button stay long enough to read and press.
    timeout: options?.duration ?? (type === "error" || action ? 5000 : 2200),
    priority: type === "error" ? "high" : "low",
    // Pressed once: the toast goes, so an undo can't run twice.
    actionProps: action
      ? {
          children: action.label,
          onClick: () => {
            manager.close(id);
            action.onClick();
          },
        }
      : undefined,
  });
}

/** A notice that stays while something runs: `describe` says how far it is, `close` ends it. Its button stops the work. */
function progress(title: ReactNode, action: ToastAction): { readonly describe: (text: string) => void; readonly close: () => void } {
  const id = manager.add({
    title,
    type: "info",
    timeout: 0,
    priority: "low",
    actionProps: {
      children: action.label,
      onClick: () => {
        manager.close(id);
        action.onClick();
      },
    },
  });
  return { describe: (text) => manager.update(id, { description: text }), close: () => manager.close(id) };
}

/** toast("Saved"), toast.success(…), toast.error(…), toast.info(…); `{ action }` adds a button (Undo). */
export const toast = Object.assign((title: ReactNode, options?: ToastOptions) => show("default", title, options), {
  success: (title: ReactNode, options?: ToastOptions) => show("success", title, options),
  error: (title: ReactNode, options?: ToastOptions) => show("error", title, options),
  info: (title: ReactNode, options?: ToastOptions) => show("info", title, options),
  progress,
});

/** Mount once at the app's root. */
export function Toaster() {
  const labels = useUi();
  return (
    <Toast.Provider toastManager={manager} limit={3}>
      <Toast.Portal>
        <Corner label={labels.notifications} />
      </Toast.Portal>
    </Toast.Provider>
  );
}

const EDGE = 16;
const WIDTH = 356;

/** How far up the stack starts: the corner, or above a composer that reaches into it (its Send button is there). */
function bottomEdge(): number {
  const composer = document.querySelector("[data-composer]")?.getBoundingClientRect();
  const isUnder = composer && composer.height > 0 && composer.right > window.innerWidth - EDGE - WIDTH;
  return isUnder ? window.innerHeight - composer.top + 8 : EDGE;
}

function Corner({ label }: { label: string }) {
  const { toasts } = Toast.useToastManager();
  const [bottom, setBottom] = useState(EDGE);
  const isShown = toasts.length > 0;
  // Looked at again while one is up: a download's stays for long, and meanwhile another page opens, the panel beside
  // the chat closes or the composer grows.
  useLayoutEffect(() => {
    if (!isShown) return;
    const place = () => setBottom(bottomEdge());
    place();
    const timer = setInterval(place, 200);
    return () => clearInterval(timer);
  }, [isShown]);
  return (
    <Toast.Viewport aria-label={label} className={sx(styles.viewport)} style={{ bottom }}>
      <List />
    </Toast.Viewport>
  );
}

function List() {
  const labels = useUi();
  const { toasts } = Toast.useToastManager();
  return toasts.map((t) => (
    <Toast.Root
      key={t.id}
      toast={t}
      swipeDirection="right"
      className={(s) =>
        sx(
          styles.toast,
          s.expanded && styles.expanded,
          (s.transitionStatus === "starting" || s.transitionStatus === "ending") && styles.away,
          s.limited && styles.limited,
        )
      }
    >
      <Toast.Content className={(s) => sx(styles.content, s.behind && !s.expanded && styles.behind)}>
        {t.type === "success" || t.type === "error" ? (
          <span {...stylex.props(styles.mark, t.type === "error" ? styles.markError : styles.markOk)} aria-hidden="true">
            {t.type === "error" ? <Icon icon={IconExclamationTriangle} /> : <Icon icon={IconCheckmark1} />}
          </span>
        ) : null}
        <div {...stylex.props(styles.text)}>
          <Toast.Title className={sx(styles.title)} />
          <Toast.Description className={sx(styles.desc)} />
        </div>
        <Toast.Action className={sx(styles.action)} />
        <Toast.Close aria-label={labels.close} className={sx(styles.close)}>
          <Icon icon={IconCrossMedium} size={12} />
        </Toast.Close>
      </Toast.Content>
    </Toast.Root>
  ));
}

const styles = stylex.create({
  // Above every other layer.
  viewport: {
    position: "fixed",
    right: 16,
    zIndex: zIndex.toast,
    width: 356,
    maxWidth: "calc(100vw - 48px)",
    outline: "none",
  },
  toast: {
    position: "absolute",
    bottom: 0,
    left: 0,
    right: 0,
    zIndex: "calc(1000 - var(--toast-index))",
    borderRadius: radii.md,
    backgroundColor: colors.popover,
    boxShadow: shadows.pop,
    color: colors.text,
    fontSize: 13,
    lineHeight: "20px",
    userSelect: "none",
    WebkitAppRegion: "no-drag",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
    // Collapsed: the ones behind peek out over the front one, a little smaller.
    height: "var(--toast-frontmost-height, var(--toast-height))",
    transformOrigin: "50% 0",
    transform: "translate(var(--toast-swipe-movement-x), calc(var(--toast-index) * -8px)) scale(calc(max(0, 1 - var(--toast-index) * 0.05)))",
    // Bridges the gap to the next toast, so moving between them keeps the stack open.
    "::after": { content: '""', position: "absolute", bottom: "100%", left: 0, right: 0, height: 9 },
    transitionProperty: "transform, opacity",
    transitionDuration: "440ms, 320ms",
    transitionTimingFunction: `${layout.ease}, ease`,
  },
  // Hovered or focused: the stack spreads out.
  expanded: {
    height: "var(--toast-height)",
    transform: "translate(var(--toast-swipe-movement-x), calc((var(--toast-offset-y) + var(--toast-index) * 8px) * -1))",
  },
  // Off the right edge; a swipe keeps going from where the finger let go instead of snapping back first.
  away: { opacity: 0, transform: "translateX(calc(var(--toast-swipe-movement-x, 0px) + 110%))" },
  limited: { opacity: 0 },
  content: {
    display: "flex",
    alignItems: "flex-start",
    gap: 8,
    paddingBlock: 12,
    paddingInlineStart: 12,
    paddingInlineEnd: 10,
    overflow: "hidden",
    transitionProperty: "opacity",
    transitionDuration: "260ms",
  },
  behind: { opacity: 0 },
  mark: { display: "grid", flex: "none", placeItems: "center", width: 20, height: 20 },
  markOk: { color: colors.ok },
  markError: { color: colors.warn },
  text: { display: "grid", flex: 1, minWidth: 0 },
  title: { margin: 0, fontSize: "inherit", fontWeight: 500, color: colors.strong, overflowWrap: "anywhere" },
  desc: { margin: 0, color: colors.text, overflowWrap: "anywhere", fontVariantNumeric: "tabular-nums" },
  action: {
    flex: "0 1 auto",
    alignSelf: "center",
    minWidth: 0,
    height: 28,
    marginBlock: -4,
    paddingBlock: 0,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: colors.card,
    boxShadow: { default: shadows.control, ":hover": shadows.controlHover },
    color: colors.strong,
    font: "inherit",
    fontWeight: 500,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: 2,
  },
  close: {
    display: "grid",
    flex: "none",
    placeItems: "center",
    alignSelf: "center",
    width: 20,
    height: 20,
    padding: 0,
    borderWidth: 0,
    borderRadius: 5,
    backgroundColor: { default: "transparent", ":hover": colors.hover },
    color: { default: colors.faint, ":hover": colors.ink },
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    transitionProperty: "background-color, color",
    transitionDuration: "140ms",
  },
});
