// Link previews on hover: on unless the person turned them off. This Mac's own choice, kept by the app like the theme.
import { useSyncExternalStore } from "react";

export const LINK_PREVIEWS_KEY = "gooko.linkPreviews";
const listeners = new Set<() => void>();

/** What the stored value means: only an explicit "0" turns previews off. */
export const linkPreviewsOn = (stored: string | null): boolean => stored !== "0";

const read = () => linkPreviewsOn(localStorage.getItem(LINK_PREVIEWS_KEY));

export function setLinkPreviews(on: boolean): void {
  localStorage.setItem(LINK_PREVIEWS_KEY, on ? "1" : "0");
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useLinkPreviews(): boolean {
  return useSyncExternalStore(subscribe, read);
}
