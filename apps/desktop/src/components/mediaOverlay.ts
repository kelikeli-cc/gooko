// Ref-counted stack of active full-window media overlays (ImageLightbox & VideoViewer).
// Syncs stack depth to Electron's main process so macOS traffic lights hide while any overlay is open
// and Cmd+W / window close dismisses the topmost overlay (clearing pending dismiss state as depth drops).
import { useEffect, useRef } from "react";
import { isPrimaryModifier } from "../keys.ts";

interface OverlayEntry {
  dismiss: () => void;
}

const stack: OverlayEntry[] = [];
let unsubscribeBridge: (() => void) | null = null;

function syncElectronOverlay(): void {
  const bridge = typeof window !== "undefined" ? window.gooko : undefined;
  const depth = stack.length;
  if (depth > 0) {
    if (!unsubscribeBridge && bridge?.onDismissMediaOverlay) {
      unsubscribeBridge = bridge.onDismissMediaOverlay(() => {
        stack[stack.length - 1]?.dismiss();
      });
    }
    bridge?.setMediaOverlayOpen?.(depth);
  } else {
    unsubscribeBridge?.();
    unsubscribeBridge = null;
    bridge?.setMediaOverlayOpen?.(0);
  }
}

/** Registers an active full-window media overlay and returns an idempotent cleanup callback. */
export function registerMediaOverlay(dismiss: () => void): () => void {
  const entry: OverlayEntry = { dismiss };
  stack.push(entry);
  syncElectronOverlay();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const idx = stack.lastIndexOf(entry);
    if (idx !== -1) stack.splice(idx, 1);
    syncElectronOverlay();
  };
}

/** Keeps Electron's traffic-light visibility and Cmd+W close guard synchronized while `active` is true. */
export function useMediaOverlay(active: boolean, onDismiss: () => void): void {
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!active) return;
    return registerMediaOverlay(() => dismissRef.current());
  }, [active]);
}

/** Returns true when a keydown event is the platform's primary close-window chord (Cmd+W on macOS, Ctrl+W elsewhere). */
export function isPlatformCloseChord(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "key">): boolean {
  return isPrimaryModifier(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "w";
}
