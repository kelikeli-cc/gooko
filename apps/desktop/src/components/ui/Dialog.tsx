import { AlertDialog as BaseAlert } from "@base-ui/react/alert-dialog";
import { Dialog as Base } from "@base-ui/react/dialog";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { IconCrossMedium } from "@/icons/central";
import { colors, layout, overlay, shadows, zIndex } from "@/theme/tokens.stylex";
import { useUi } from "@/uiText";
import { Button } from "./Button.tsx";
import { IconButton } from "./IconButton.tsx";
import { sx } from "./sx.ts";
import { toast } from "./Toaster.tsx";

// Dialogs: a modal card over a dimmed window (Dialog) and a yes/no question (AlertDialog). Base UI traps the focus,
// hides the rest from screen readers, locks the page scroll, closes on Escape and gives the focus back.

type Shared = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The heading; it also names the dialog. */
  title: ReactNode;
  /** A quiet line under the title, read out with it. */
  description?: ReactNode;
  /** sm 400 · md 480 · lg 720, never wider than the window. */
  size?: "sm" | "md" | "lg";
  width?: number | string;
  /**
   * Why the last try failed, shown above the buttons until the next try or close (a submit that failed belongs here,
   * not in a toast).
   */
  error?: ReactNode;
};

export type DialogProps = Shared & {
  children?: ReactNode;
  /** The actions, at the end; they stay in view while the content scrolls. */
  footer?: ReactNode;
  /** A press outside closes it (turn off while there is unsaved input). */
  closeOnBackdrop?: boolean;
  /** The × in the corner. */
  closeButton?: boolean;
  closeLabel?: string;
  /** The content runs to the card's edges (it scrolls itself). */
  flush?: boolean;
};

const shows = (v: ReactNode) => v != null && typeof v !== "boolean" && v !== "";
type Status = { transitionStatus?: "starting" | "ending" | "idle" | undefined };
const away = (s: Status) => s.transitionStatus === "starting" || s.transitionStatus === "ending";
const leaving = (s: Status) => s.transitionStatus === "ending";

const FOCUSABLE = "input, textarea, select, button, [href], [tabindex], [contenteditable='true']";
// Base UI's hidden inputs (a checkbox's, a switch's) and its steppers are out of the tab order; skip them too.
const usable = (el: HTMLElement) =>
  el.tabIndex >= 0 &&
  !el.matches(":disabled, [aria-disabled='true']") &&
  !el.closest("[aria-hidden='true'], [inert]") &&
  el.getClientRects().length > 0 &&
  getComputedStyle(el).visibility !== "hidden";
const firstControl = (root: Element | null | undefined, selector = FOCUSABLE) =>
  root ? ([...root.querySelectorAll<HTMLElement>(selector)].find(usable) ?? null) : null;

/**
 * On open: a field that focused itself (React `autoFocus`), a control marked `data-autofocus`, else the first one in the
 * content, then in the footer, else the card.
 */
function focusTarget(popup: HTMLElement | null) {
  if (!popup) return true;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== popup && popup.contains(active)) return active;
  return (
    firstControl(popup, "[data-autofocus]") ??
    firstControl(popup.querySelector("[data-dialog-body]")) ??
    firstControl(popup.querySelector("[data-dialog-foot]")) ??
    popup
  );
}

function Card({
  alert,
  title,
  description,
  size = "md",
  width,
  error,
  children,
  footer,
  close,
  flush,
  popupRef,
  Parts,
}: Omit<Shared, "open" | "onOpenChange"> & {
  alert?: boolean;
  children?: ReactNode;
  footer?: ReactNode;
  close?: string;
  flush?: boolean;
  popupRef: React.RefObject<HTMLDivElement | null>;
  Parts: typeof Base | typeof BaseAlert;
}) {
  return (
    <Parts.Portal>
      <Parts.Backdrop className={(s) => sx(styles.backdrop, away(s) && styles.backdropAway, leaving(s) && styles.closing)} />
      <Parts.Viewport className={(s) => sx(styles.viewport, leaving(s) && styles.closing)}>
        <Parts.Popup
          ref={popupRef}
          // Not `aria-modal`: Base UI hides the rest itself and leaves out what is portaled from inside (a select's
          // list), which `aria-modal` would cut off for VoiceOver. focusTrap.ts `modalIsOpen()` reads this.
          data-modal=""
          initialFocus={() => focusTarget(popupRef.current)}
          className={(s) => sx(styles.card, sizes[size], away(s) && (leaving(s) ? styles.cardOut : styles.cardIn))}
          style={width != null ? { width } : undefined}
        >
          <div {...stylex.props(styles.head, alert && styles.headAlert, !shows(children) && !shows(footer) && styles.headOnly)}>
            <div {...stylex.props(styles.heading)}>
              <Parts.Title className={sx(styles.title)}>{title}</Parts.Title>
              {shows(description) && <Parts.Description className={sx(styles.desc)}>{description}</Parts.Description>}
            </div>
            {close && <Parts.Close render={<IconButton icon={IconCrossMedium} label={close} title={close} xstyle={styles.close} />} />}
          </div>
          {shows(children) && (
            <div data-dialog-body="" {...stylex.props(styles.body, shows(footer) && styles.bodyAboveFoot, flush && styles.bodyFlush)}>
              {children}
            </div>
          )}
          {shows(error) && (
            <p role="alert" {...stylex.props(styles.error, shows(footer) && shows(children) && styles.errorAboveFoot, !shows(children) && styles.errorAlone)}>
              {error}
            </p>
          )}
          {shows(footer) && (
            <div data-dialog-foot="" {...stylex.props(styles.foot, !shows(children) && styles.footAlone, flush && styles.footFlush)}>
              {footer}
            </div>
          )}
        </Parts.Popup>
      </Parts.Viewport>
    </Parts.Portal>
  );
}

/**
 * An Escape this dialog leaves alone: one a control inside already used (clearing a field: its native event still
 * reaches Base UI's listener on the document), or one meant for a dialog opened over it. Base UI knows the last only
 * for a dialog rendered inside another; two side by side (a confirm opened from a form) would both close on one press.
 */
export function notMyEscape(popup: HTMLElement | null, event: Event) {
  if (event.defaultPrevented) return true;
  const open = document.querySelectorAll("[data-modal][data-open]:not([data-ending-style])");
  const last = open[open.length - 1];
  return Boolean(popup && last && last !== popup);
}

export function Dialog({ open, onOpenChange, closeOnBackdrop = true, closeButton = true, closeLabel, ...card }: DialogProps) {
  const labels = useUi();
  const popupRef = useRef<HTMLDivElement>(null);
  return (
    <Base.Root
      open={open}
      onOpenChange={(next, details) => {
        if (!next && details.reason === "escape-key" && notMyEscape(popupRef.current, details.event)) return details.cancel();
        onOpenChange(next);
      }}
      disablePointerDismissal={!closeOnBackdrop}
    >
      <Card {...card} close={closeButton ? (closeLabel ?? labels.close) : undefined} popupRef={popupRef} Parts={Base} />
    </Base.Root>
  );
}

export type AlertDialogProps = Shared & {
  /** More than the description: what goes, a checkbox. */
  children?: ReactNode;
  /** Say what happens ("Delete agent"). */
  confirmLabel?: ReactNode;
  /** The safe button; it gets the focus. */
  cancelLabel?: ReactNode;
  /** Return a promise to keep it open with a busy button until it settles; when it rejects, the dialog stays open and
   *  shows the reason above its buttons. */
  onConfirm?: () => unknown;
  onCancel?: () => void;
  /** A red confirm button, for what can't be undone. */
  danger?: boolean;
};

export function AlertDialog({ open, onOpenChange, confirmLabel, cancelLabel, onConfirm, onCancel, danger, size = "sm", ...card }: AlertDialogProps) {
  const labels = useUi();
  const resolvedConfirm = confirmLabel ?? labels.confirm;
  const resolvedCancel = cancelLabel ?? labels.cancel;
  const popupRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const openRef = useRef(open);
  openRef.current = open;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A new opening starts without the last one's error.
  useEffect(() => {
    if (open) setFailed(undefined);
  }, [open]);
  const cancel = () => {
    if (busy) return;
    setFailed(undefined);
    onCancel?.();
    onOpenChange(false);
  };
  const confirm = async () => {
    if (busy) return;
    setFailed(undefined);
    setBusy(true);
    try {
      await onConfirm?.();
      onOpenChange(false);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      // It stays for another try, saying why; if the caller already closed or dropped it (done, then a refresh
      // failed), a toast.
      if (mounted.current && openRef.current) setFailed(message);
      else toast.error(message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <BaseAlert.Root
      open={open}
      onOpenChange={(next, details) => {
        if (next) return onOpenChange(true);
        // Busy, or a dialog opened over this one: it stays.
        if (busy || (details.reason === "escape-key" && notMyEscape(popupRef.current, details.event))) return details.cancel();
        cancel();
      }}
    >
      <Card
        {...card}
        error={card.error ?? failed}
        size={size}
        alert
        popupRef={popupRef}
        Parts={BaseAlert}
        footer={
          <>
            <Button variant="secondary" data-autofocus="" disabled={busy} onClick={cancel}>
              {resolvedCancel}
            </Button>
            <Button variant={danger ? "destructive" : "primary"} loading={busy} onClick={() => void confirm()}>
              {resolvedConfirm}
            </Button>
          </>
        }
      />
    </BaseAlert.Root>
  );
}

const styles = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: zIndex.overlay,
    backgroundColor: overlay.dialog,
    WebkitAppRegion: "no-drag",
    transitionProperty: "opacity",
    transitionDuration: "180ms",
  },
  backdropAway: { opacity: 0 },
  // Release pointer capture as soon as a dialog starts closing so clicks behind it aren't swallowed.
  closing: { pointerEvents: "none" },
  viewport: {
    position: "fixed",
    inset: 0,
    zIndex: zIndex.overlay,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 56,
    paddingBottom: 40,
    paddingInline: 16,
    overflow: "hidden",
    overscrollBehavior: "contain",
    WebkitAppRegion: "no-drag",
  },
  card: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    maxWidth: "100%",
    minHeight: 0,
    borderRadius: 14,
    backgroundColor: colors.raised,
    boxShadow: shadows.modal,
    color: colors.ink,
    fontSize: 13,
    lineHeight: "20px",
    textAlign: "start",
    overflowX: "hidden",
    overflowY: "auto",
    outline: "none",
    WebkitAppRegion: "no-drag",
    transitionProperty: "opacity, transform",
    transitionDuration: "240ms",
    transitionTimingFunction: layout.ease,
  },
  cardIn: { opacity: 0, transform: "translateY(6px) scale(0.97)" },
  cardOut: { opacity: 0, transform: "scale(0.98)", transitionDuration: "150ms", transitionTimingFunction: "ease-out" },
  head: { display: "flex", flex: "none", alignItems: "flex-start", gap: 12, paddingTop: 16, paddingInlineStart: 20, paddingInlineEnd: 12 },
  headAlert: { paddingTop: 20, paddingInlineEnd: 20 },
  headOnly: { paddingBottom: 20 },
  heading: { display: "grid", flex: 1, gap: 4, minWidth: 0 },
  title: { margin: 0, fontSize: 14, lineHeight: "22px", fontWeight: 500, letterSpacing: "-0.005em", color: colors.strong, overflowWrap: "anywhere" },
  desc: { margin: 0, color: colors.text, overflowWrap: "anywhere" },
  close: { marginTop: -3 },
  // The content scrolls between the head and the buttons; a hairline shows at the edge that has more. It sits 1 px in
  // under a 3 px cover: a card centered on half a pixel rounds the two apart, and the line would show with nothing to scroll.
  body: {
    flex: "1 1 auto",
    minHeight: 0,
    paddingTop: 12,
    paddingInline: 20,
    paddingBottom: 20,
    overflow: "auto",
    overscrollBehavior: "contain",
    overflowWrap: "anywhere",
    scrollbarWidth: "thin",
    backgroundImage: `linear-gradient(${colors.raised} 0 0), linear-gradient(${colors.raised} 0 0), linear-gradient(${colors.line} 0 0), linear-gradient(${colors.line} 0 0)`,
    backgroundPosition: "top, bottom, left 0 top 1px, left 0 bottom 1px",
    backgroundSize: "100% 3px, 100% 3px, 100% 1px, 100% 1px",
    backgroundRepeat: "no-repeat",
    backgroundAttachment: "local, local, scroll, scroll",
    backgroundColor: colors.raised,
  },
  // With the footer's own top, still 20 to the actions; that part stays below the line when the content scrolls.
  bodyAboveFoot: { paddingBottom: 8 },
  bodyFlush: { display: "flex", flexDirection: "column", paddingTop: 4, paddingInline: 0, paddingBottom: 0, overflow: "hidden" },
  error: { margin: 0, paddingInline: 20, paddingBottom: 12, fontSize: 13, lineHeight: "18px", color: colors.ink, overflowWrap: "anywhere" },
  errorAlone: { paddingTop: 12 },
  errorAboveFoot: { paddingTop: 4, paddingBottom: 0 },
  foot: {
    display: "flex",
    flex: "none",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    paddingTop: 12,
    paddingInline: 20,
    paddingBottom: 16,
  },
  footAlone: { paddingTop: 20 },
  footFlush: { paddingTop: 0 },
});

const sizes = stylex.create({
  sm: { width: 400, maxHeight: "min(100%, 640px)" },
  md: { width: 480, maxHeight: "min(100%, 680px)" },
  lg: { width: 720, maxHeight: "min(100%, 780px)" },
});
