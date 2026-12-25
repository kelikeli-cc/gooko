// Light, dark or following the system. tokens.css switches with a `.dark` class (and data-theme) on <html>;
// StyleX tokens switch synchronously via compiled dark theme classes on <html> so Portals inherit them too;
// the Electron window's own chrome follows through window.gooko.setTheme.
import * as stylex from "@stylexjs/stylex";
import { useSyncExternalStore } from "react";
import { darkBubbleDefaultTheme } from "./theme/tokens.stylex.ts";

export type ThemeMode = "system" | "light" | "dark";
const KEY = "gooko.theme";
const media = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set<() => void>();
const DARK_STYLEX_CLASSES = (stylex.props(darkBubbleDefaultTheme).className ?? "").split(/\s+/).filter(Boolean);

export const themeMode = (): ThemeMode => {
  const value = localStorage.getItem(KEY);
  return value === "light" || value === "dark" ? value : "system";
};

let unfreezeRaf1 = 0;
let unfreezeRaf2 = 0;

function apply(freezeTransitions = false): void {
  const mode = themeMode();
  const dark = mode === "dark" || (mode === "system" && media.matches);
  const root = document.documentElement;
  const nextTheme = dark ? "dark" : "light";
  const themeChanged = root.dataset.theme !== nextTheme;

  if (freezeTransitions && themeChanged) {
    cancelAnimationFrame(unfreezeRaf1);
    cancelAnimationFrame(unfreezeRaf2);
    unfreezeRaf1 = 0;
    unfreezeRaf2 = 0;
    root.dataset.themeSwitching = "";
  }

  root.classList.toggle("dark", dark);
  for (const cls of DARK_STYLEX_CLASSES) {
    root.classList.toggle(cls, dark);
  }
  root.dataset.theme = nextTheme;

  window.gooko?.setTheme?.(mode);
  for (const listener of listeners) listener();

  if (freezeTransitions && themeChanged) {
    // Keep transitions disabled through the next painted frame (covering both CSS variables and React commits),
    // then restore them on the following frame without forcing a synchronous layout reflow.
    unfreezeRaf1 = requestAnimationFrame(() => {
      unfreezeRaf1 = 0;
      unfreezeRaf2 = requestAnimationFrame(() => {
        unfreezeRaf2 = 0;
        delete root.dataset.themeSwitching;
      });
    });
  }
}

export function setThemeMode(mode: ThemeMode): void {
  localStorage.setItem(KEY, mode);
  apply(true);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useThemeMode(): ThemeMode {
  return useSyncExternalStore(subscribe, themeMode);
}

export const isDarkNow = () => document.documentElement.classList.contains("dark");

export function useIsDark(): boolean {
  return useSyncExternalStore(subscribe, isDarkNow);
}

export const POINTER_KEY = "gooko.pointerCursor";
export const applyPointer = (on: boolean) => document.documentElement.classList.toggle("pointer-cursor", on);

media.addEventListener("change", () => {
  if (themeMode() === "system") apply(true);
});
apply();
applyPointer(localStorage.getItem(POINTER_KEY) === "1");
