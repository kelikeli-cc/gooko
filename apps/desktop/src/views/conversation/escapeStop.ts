// What Esc does while a turn runs (or a queued message is being edited). It stops the run only when the person is in
// the conversation: nothing that takes Esc for itself is open (a dialog, menu, popover, picker, the lightbox, the
// search bar, the details drawer), focus is in the composer or the conversation (not in another field, the sidebar or
// the header), and no text is selected in the conversation, which Esc clears first. The decision reads no DOM (tested
// from Node); `windowEscContext` reads the window for it.
import { modalIsOpen } from "../../components/focusTrap.ts";

/** Where focus is when Esc is pressed. */
export type EscFocus =
  /** The composer, or something inside it. */
  | "composer"
  /** The conversation's column (a message, a card in it), not a text field. */
  | "conversation"
  /** Nothing in particular: the page itself. */
  | "page"
  /** A text field, select or editable area outside the composer. */
  | "field"
  /** Anywhere else: the sidebar, the header, another pane. */
  | "elsewhere";

export interface EscContext {
  /** A dialog, menu, popover, picker, lightbox, search bar, drawer or open list is on screen. */
  readonly overlayOpen: boolean;
  readonly focus: EscFocus;
  /** Text is selected in the conversation (outside any field). */
  readonly textSelected: boolean;
}

/** `stop`: stop the run (or end the queue edit); `clearSelection`: only drop the selection; `pass`: leave Esc alone. */
export type EscOutcome = "stop" | "clearSelection" | "pass";

export function escapeOutcome({ overlayOpen, focus, textSelected }: EscContext): EscOutcome {
  if (overlayOpen) return "pass";
  if (focus === "field" || focus === "elsewhere") return "pass";
  if (textSelected) return "clearSelection";
  return "stop";
}

/** Something that can hold focus, as far as `escFocusOf` asks (a DOM element in the window). */
interface Focusable {
  contains(other: Focusable | null): boolean;
}

/** Where focus is, given the composer's root and how to tell a text field and the conversation column. */
export function escFocusOf<T extends Focusable>(
  active: T | null,
  { composer, body, isField, inConversation }: { composer: T | null; body: T | null; isField: (el: T) => boolean; inConversation: (el: T) => boolean },
): EscFocus {
  if (!active || active === body) return "page";
  if (composer?.contains(active)) return "composer";
  if (isField(active)) return "field";
  if (inConversation(active)) return "conversation";
  return "elsewhere";
}

/** Something on screen takes Esc for itself: a modal (dialog, lightbox, palette), menu, picker, the details drawer, the
 *  search bar, or an open list. A toast is a non-modal dialog, so only modal ones count. */
function overlayOpen(): boolean {
  if (modalIsOpen()) return true;
  if (
    document.querySelector(
      "[data-model-picker]:not([data-ending-style]), [data-menu]:not([data-ending-style]), [data-details-drawer]:not([data-ending-style]), search[aria-label]",
    )
  ) {
    return true;
  }
  // A select's list stays in the page once opened; only one on screen counts.
  return [...document.querySelectorAll<HTMLElement>('[role="listbox"]')].some((el) => !el.closest("[inert],[hidden]") && el.checkVisibility());
}

/** A place to type outside the composer: a text input, text area, select or editable area. */
const isTextField = (el: Element): boolean =>
  el.matches('textarea, select, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"])') ||
  (el instanceof HTMLElement && el.isContentEditable);

/** The window as `escapeOutcome` reads it, for a composer whose root is `composer` (in a `[data-chat-column]`). */
export function windowEscContext(composer: HTMLElement | null): EscContext {
  const selection = window.getSelection();
  const anchor = selection?.anchorNode ?? null;
  const anchorEl = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
  return {
    overlayOpen: overlayOpen(),
    focus: escFocusOf<Node>(document.activeElement, {
      composer,
      body: document.body,
      isField: (el) => el instanceof Element && isTextField(el),
      inConversation: (el) => el instanceof Element && Boolean(el.closest("[data-chat-column]")),
    }),
    textSelected: Boolean(
      selection && !selection.isCollapsed && selection.toString().trim() && !composer?.contains(anchor) && !(anchorEl && isTextField(anchorEl)),
    ),
  };
}
