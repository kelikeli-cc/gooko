// External store bridging Electron main-process desktop updater state (`window.gooko`) to React views.
import { useSyncExternalStore } from "react";
import type { DesktopReleaseInfo, DesktopUpdateChannel, DesktopUpdateState } from "./clientTypes.ts";
import { language } from "./i18n.ts";

let state: DesktopUpdateState | undefined;
let initialized = false;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function setState(next: DesktopUpdateState | undefined) {
  if (!next) return;
  state = next;
  notify();
}

function ensureInit() {
  if (initialized) return;
  initialized = true;
  const bridge = window.gooko;
  if (!bridge) return;
  bridge.onUpdateState?.((next) => setState(next));
  void bridge.getUpdateState?.().then((initial) => setState(initial));
}

function subscribe(listener: () => void) {
  ensureInit();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  ensureInit();
  return state;
}

export function useDesktopUpdate(): DesktopUpdateState | undefined {
  return useSyncExternalStore(subscribe, getSnapshot, () => undefined);
}

export async function checkForDesktopUpdate(): Promise<DesktopUpdateState | undefined> {
  const next = await window.gooko?.checkForUpdate?.();
  if (next) setState(next);
  return next;
}

export async function installDesktopUpdate(): Promise<DesktopUpdateState | undefined> {
  const next = await window.gooko?.installUpdate?.();
  if (next) setState(next);
  return next;
}

export async function cancelDesktopUpdate(): Promise<DesktopUpdateState | undefined> {
  const next = await window.gooko?.cancelUpdate?.();
  if (next) setState(next);
  return next;
}

export async function dismissDesktopUpdate(): Promise<DesktopUpdateState | undefined> {
  const next = await window.gooko?.dismissUpdate?.();
  if (next) setState(next);
  return next;
}

/** Stable or Beta; the app checks again on the one chosen. */
export async function setDesktopUpdateChannel(channel: DesktopUpdateChannel): Promise<DesktopUpdateState | undefined> {
  const next = await window.gooko?.setUpdateChannel?.(channel);
  if (next) setState(next);
  return next;
}

export async function openDesktopUpdateDmg(): Promise<boolean> {
  return Boolean(await window.gooko?.openUpdateDmg?.());
}

/** A release's notes in the interface language, or in English when they have none in it. */
export function releaseNotes(release: DesktopReleaseInfo): string {
  return release.localizedNotes?.[language()] ?? release.notes;
}
