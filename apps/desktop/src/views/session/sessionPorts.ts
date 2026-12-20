// Whether the session's Branch tab shows its ports ($GOOKO_PORT and the range after it). Every session has them, but
// they mean something only to a project that serves something: one with a start script, or a runner that is up or
// printed an address.
import type { SessionInfoData } from "./sessionPrompts.ts";

export function showsPorts(data: Pick<SessionInfoData, "port" | "hasStartScript" | "runner"> | undefined): boolean {
  if (!data?.port) return false;
  const runner = data.runner;
  return Boolean(data.hasStartScript || runner?.configured || runner?.status === "running" || (runner?.urls.length ?? 0) > 0);
}
