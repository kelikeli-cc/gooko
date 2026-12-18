import { useCallback, useEffect, useRef, useState } from "react";

/** How long a copy button shows its check. */
export const COPIED_MS = 1500;

/**
 * Copies text and reports `copied` for a moment, so the button that did it can show a check in place of a toast.
 * `copy` resolves false when the clipboard refused (the button just stays as it was).
 */
export function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);
  // For a copy done some other way (an image): just the check.
  const mark = useCallback(() => {
    // The clipboard can answer after the button is gone.
    if (!mounted.current) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  }, []);
  const copy = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        return false;
      }
      mark();
      return true;
    },
    [mark],
  );
  return { copied, copy, mark };
}
