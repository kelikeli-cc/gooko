// The panel beside the chat (history, session details) on a page too narrow for both: it slides over the chat.
import { Dialog } from "@base-ui/react/dialog";
import * as stylex from "@stylexjs/stylex";
import { type ReactNode, type RefObject, useRef } from "react";
import { notMyEscape } from "@/components/ui/Dialog";
import { away } from "@/components/ui/floating";
import { sx } from "@/components/ui/sx";
import { colors, layout, motion, overlay, shadows, zIndex } from "@/theme/tokens.stylex";

export function SideDrawer({
  open,
  label,
  container,
  finalFocus,
  onClose,
  children,
}: {
  open: boolean;
  label: string;
  /** The page it lies in: the sidebar and the header beside it stay in reach of the pointer. */
  container: RefObject<HTMLElement | null>;
  /** Where the focus goes as it closes; without it the caller moves it. */
  finalFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  // What it held is still in it while it slides out.
  const held = useRef<{ children: ReactNode; finalFocus?: RefObject<HTMLElement | null> }>(undefined);
  if (open) held.current = { children, finalFocus };
  return (
    <Dialog.Root
      open={open}
      modal="trap-focus"
      onOpenChange={(_, details) => {
        // Not a press outside the page: the button in the header that toggles the panel would open it again.
        const { event, reason } = details;
        const notMine = reason === "outside-press" ? event.target !== backdrop.current : reason === "escape-key" && notMyEscape(popup.current, event);
        if (notMine) details.cancel();
        else onClose();
      }}
    >
      <Dialog.Portal container={container}>
        <Dialog.Backdrop ref={backdrop} className={(s) => sx(styles.backdrop, away(s) && styles.backdropAway)} />
        <Dialog.Popup
          ref={popup}
          aria-label={label}
          // Not `data-modal`: the app's shortcuts go on working. escapeStop.ts looks for this.
          data-details-drawer=""
          // The panel puts the focus on its own first control (the search field, the close button).
          initialFocus={() => (popup.current?.contains(document.activeElement) ? false : popup.current)}
          finalFocus={() => held.current?.finalFocus?.current ?? false}
          className={(s) => sx(styles.drawer, away(s) && styles.drawerAway)}
        >
          {held.current?.children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const styles = stylex.create({
  backdrop: {
    position: "absolute",
    inset: 0,
    zIndex: 9,
    backgroundColor: overlay.backdrop,
    transitionProperty: "opacity",
    transitionDuration: motion.base,
  },
  backdropAway: { opacity: 0, pointerEvents: "none" },
  drawer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: "auto",
    width: "min(360px, 86%)",
    zIndex: zIndex.sticky,
    backgroundColor: colors.panel,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: colors.line,
    boxShadow: shadows.drawer,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    outline: "none",
    transitionProperty: "opacity, transform",
    transitionDuration: motion.base,
    transitionTimingFunction: layout.ease,
  },
  drawerAway: { opacity: 0, transform: "translateX(24px)", pointerEvents: "none" },
});
