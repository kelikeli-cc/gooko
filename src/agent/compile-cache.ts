import { rmSync } from "node:fs";
import { join } from "node:path";

/**
 * Where the agents keep their compiled code, once for all conversations: they start in two thirds of the time. In
 * Gooko's own folder, not the shared temporary one: whoever can write there would have their code run in them.
 */
export const compileCache = (home: string): string => join(home, "server", "compile-cache");

/** The server does this as it starts, so no old version's stays. Never a reason not to start: an agent it left behind may still write there. */
export function clearCompileCache(home: string): void {
  try {
    rmSync(compileCache(home), { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    console.error(`${new Date().toISOString()} the agents' compile cache stays as it is:`, error);
  }
}
