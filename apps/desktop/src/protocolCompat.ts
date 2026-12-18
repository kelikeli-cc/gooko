// Whether this app and the server it is connected to speak the same protocol (src/protocol.ts PROTOCOL_VERSION).
// The apps and the server are updated together and nothing bridges two versions: while one side is still behind
// (the server's update waits until nothing runs), the sidebar says which one to update.
import { type HostInfo, PROTOCOL_VERSION } from "../../../src/protocol.ts";

export type ServerCompat = "ok" | "serverOlder" | "appOlder";

export function serverCompat(host: HostInfo | undefined): ServerCompat {
  if (!host) return "ok";
  const server = host.protocol ?? 0;
  if (server < PROTOCOL_VERSION) return "serverOlder";
  if (server > PROTOCOL_VERSION) return "appOlder";
  return "ok";
}
