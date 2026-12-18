// The platform's command modifier: Cmd on macOS, where Ctrl+B/F/K/N belong to text fields (move and kill keys); Ctrl elsewhere.

export const isMacPlatform = (): boolean => typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);

/** True when only the platform's command modifier is held among Cmd and Ctrl (Alt and Shift are the caller's to check). */
export function isPrimaryModifier(e: Pick<KeyboardEvent, "metaKey" | "ctrlKey">, mac = isMacPlatform()): boolean {
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}
