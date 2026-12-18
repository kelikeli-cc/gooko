// Isolated window focus / visibility reporters so Cmd+Tab blur/focus does not re-render Workspace.
import { useEffect, useState } from "react";
import type { GookoClient } from "../client.ts";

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

/** Isolated focus subscriber so Cmd+Tab blur/focus only checks mark_read without re-rendering Workspace. */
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
  const focused = useFocused();
  useEffect(() => {
    if (connected && focused && unread && conversationId) {
      client.markRead(conversationId);
    }
  }, [client, connected, focused, conversationId, unread]);
  return null;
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
