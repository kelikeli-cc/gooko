// Shared keyboard focus-trap helper for modal dialogs and overlays rendered outside native `<dialog>`.
const FOCUSABLE_SELECTOR =
  ':is(a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]):not([tabindex="-1"])';

/** Keeps Tab / Shift+Tab cycling inside `root`. Returns true when it handled the key event. */
export function handleFocusTrapTab(e: KeyboardEvent, root: HTMLElement | null): boolean {
  if (e.key !== "Tab" || !root) return false;
  // Not `offsetParent`: it is null for what is `position: fixed`, as the image viewer's close button and arrows are.
  const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el === document.activeElement || el.checkVisibility({ visibilityProperty: true }),
  );
  if (focusable.length === 0) {
    e.preventDefault();
    root.focus({ preventScroll: true });
    return true;
  }
  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  const inside = active !== null && focusable.includes(active);
  if (e.shiftKey) {
    if (active === first || !inside) {
      e.preventDefault();
      last.focus();
      return true;
    }
  } else if (active === last || !inside) {
    e.preventDefault();
    first.focus();
    return true;
  }
  return false;
}

/** A dialog that owns the keyboard is open (one on its way out doesn't count). The narrow session-details drawer is
 *  modal for focus but leaves the app's shortcuts working, so it doesn't count either. The dialogs in
 *  `components/ui/Dialog.tsx`, the palette and the video player are marked `data-modal`; the lightbox `aria-modal`. */
export const modalIsOpen = () =>
  Boolean(
    document.querySelector("[data-modal]:not([data-ending-style]), [role='dialog'][aria-modal='true']:not([data-details-drawer]):not([data-ending-style])"),
  );
