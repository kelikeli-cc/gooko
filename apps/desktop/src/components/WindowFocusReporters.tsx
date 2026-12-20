// Isolated window focus / visibility reporters so Cmd+Tab blur/focus does not re-render Workspace.
import { useEffect, useState } from "react";
import type { ClientPresenceState } from "../../../../src/protocol.ts";
import type { GookoClient } from "../client.ts";
import { readerHere, watchPresence } from "../readPresence.ts";

/** Fallback focus reporter when running in a standalone browser without Electron main's powerMonitor tracker. */
export function ClientActiveReporter({ client, connected }: { client: GookoClient; connected: boolean }) {
  const focused = useFocused();
  useEffect(() => {
    if (!connected || (typeof window !== "undefined" && "gooko" in window)) return;
    let cancelled = false;
    const report = () => {
      void client.request("set_client_state", { state: focused ? "focused" : "away", active: focused }).catch(() => {
        if (!cancelled)
          setTimeout(
            () => !cancelled && void client.request("set_client_state", { state: focused ? "focused" : "away", active: focused }).catch(() => undefined),
            1_500,
          );
      });
    };
    report();
    return () => {
      cancelled = true;
    };
  }, [client, connected, focused]);
  return null;
}

/**
 * Marks the conversation on screen read while someone is reading it: in the app, while the Mac's presence is `focused`
 * (not merely the window focused, which an unattended Mac keeps), so the person's return sends the read. Isolated so
 * presence changes do not re-render Workspace.
 */
export function ReadMarker({
  client,
  connected,
  conversationId,
  unread,
}: {
  client: GookoClient;
  connected: boolean;
  conversationId?: string;
  unread: boolean;
}) {
  const windowFocused = useFocused();
  const presence = useDesktopPresence();
  const electron = typeof window !== "undefined" && "gooko" in window;
  const here = readerHere(electron ? { electron, presence } : { electron, windowFocused });
  useEffect(() => {
    if (connected && here && unread && conversationId) {
      client.markRead(conversationId);
    }
  }, [client, connected, here, conversationId, unread]);
  return null;
}

/** The Mac's presence as the main process last told the host; undefined outside the app and until it answers. */
function useDesktopPresence(): ClientPresenceState | undefined {
  const [presence, setPresence] = useState<ClientPresenceState | undefined>(undefined);
  useEffect(() => {
    const bridge = typeof window !== "undefined" ? window.gooko : undefined;
    return bridge ? watchPresence(bridge, setPresence) : undefined;
  }, []);
  return presence;
}

function useFocused(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus() && document.visibilityState === "visible");
  useEffect(() => {
    const update = () => setFocused(document.hasFocus() && document.visibilityState === "visible");
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return focused;
}
