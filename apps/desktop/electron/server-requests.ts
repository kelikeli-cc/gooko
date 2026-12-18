// The two requests the main process itself makes of the server over the window's connection: revoking this device when
// it unpairs, and asking which proxy update traffic takes.
import type { ClientMessage, ServerMessage } from "../../../src/protocol.ts";
import { say } from "./main-text.ts";
import type { Connection, TransportStatus } from "./transport.ts";

type RequestConnection = Pick<Connection, "on" | "off" | "send">;

export type RevokeOutcome = { kind: "offline" } | { kind: "revoked" } | { kind: "refused"; error: string };

/** Asks the server to revoke this device; `offline` when it does not answer within 2.5 s or the request cannot be sent. */
export function revokeDeviceOnServer(conn: RequestConnection, deviceId: string): Promise<RevokeOutcome> {
  const key = `unpair-${Date.now().toString(36)}`;
  return new Promise((resolve) => {
    const finish = (res: RevokeOutcome) => {
      clearTimeout(timer);
      conn.off("message", onMessage);
      conn.off("status", onStatus);
      resolve(res);
    };
    const onMessage = (msg: ServerMessage) => {
      if (msg.t === "response" && msg.key === key) {
        finish(msg.error ? { kind: "refused", error: String(msg.error) } : { kind: "revoked" });
      }
    };
    const onStatus = (next: TransportStatus) => {
      if (next === "revoked") finish({ kind: "revoked" });
    };
    const timer = setTimeout(() => finish({ kind: "offline" }), 2500);
    conn.on("message", onMessage);
    conn.on("status", onStatus);
    if (!conn.send({ t: "request", key, method: "revoke_device", params: { id: deviceId } })) finish({ kind: "offline" });
  });
}

/**
 * The proxy update traffic takes (`update_proxy`: the host's own, to the app on the host Mac), handed to `takeAnswer`;
 * rejects after 8 s, or with the error of a server that does not answer it.
 */
export function requestUpdateProxy(conn: RequestConnection, takeAnswer: (answer: unknown) => Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const key = `upd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      conn.off("message", onMessage);
      settle();
    };
    const onMessage = (msg: ServerMessage) => {
      if (msg.t !== "response" || msg.key !== key) return;
      finish(() => (msg.error ? reject(new Error(String(msg.error))) : resolve(takeAnswer(msg.result))));
    };
    const timer = setTimeout(() => finish(() => reject(new Error(say("checkTimeout")))), 8_000);
    conn.on("message", onMessage);
    const request: ClientMessage = { t: "request", key, method: "update_proxy", params: {} };
    if (!conn.send(request)) finish(() => reject(new Error(say("notConnected"))));
  });
}
