// When the window may mark the conversation on screen read (docs/plans/2026-12-20-push-notices.md, D9). In the app it is
// the main process's presence (electron/presence.ts): a Mac left unlocked with Gooko in front goes `away` after its idle
// time, and a read from it would take the notification off the phone of someone who is not there. A plain browser has
// no presence and keeps window focus.
import type { ClientPresenceState } from "../../../src/protocol.ts";
import type { Bridge } from "./clientBridge.ts";

type PresenceBridge = Pick<Bridge, "presence" | "onPresence">;

/** Whether someone is reading what the window shows. `presence` is undefined until the main process has answered. */
export function readerHere(
  source: { readonly electron: true; readonly presence: ClientPresenceState | undefined } | { readonly electron: false; readonly windowFocused: boolean },
): boolean {
  return source.electron ? source.presence === "focused" : source.windowFocused;
}

/**
 * Follows the main process's presence: every change it pushes, and the state now. A change that comes while the first
 * answer is on its way wins over that answer, which may be older. Returns how to stop.
 */
export function watchPresence(bridge: PresenceBridge, onChange: (state: ClientPresenceState) => void): () => void {
  let heard = false;
  let stopped = false;
  const off = bridge.onPresence?.((state) => {
    heard = true;
    if (!stopped) onChange(state);
  });
  void bridge
    .presence?.()
    .then((state) => {
      if (state && !heard && !stopped) onChange(state);
    })
    .catch(() => undefined);
  return () => {
    stopped = true;
    off?.();
  };
}
