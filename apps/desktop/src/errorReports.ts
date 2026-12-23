// Tells the main process of errors in the window, for its log (electron/error-log.ts): the packaged app has no
// developer tools. What of an error may be written is decided there, in one place.
import type { ErrorReport } from "../electron/error-log.ts";

export function reportError(source: ErrorReport["source"], thrown: unknown, componentStack?: string): void {
  const error = thrown instanceof Error ? thrown : undefined;
  window.gooko?.reportError?.({ source, name: error?.name, message: error?.message, stack: error?.stack, componentStack });
}

/** Errors no code caught: thrown in a handler or a timer, or a promise nobody handled. */
export function watchUncaughtErrors(): void {
  // Without an error it is a notice of the browser's (a ResizeObserver that needs another frame), not a failure.
  window.addEventListener("error", (event) => event.error && reportError("error", event.error));
  window.addEventListener("unhandledrejection", (event) => reportError("rejection", event.reason));
}
