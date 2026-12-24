import { join } from "node:path";

/** Where the agents keep their compiled code (start.ts). The server clears it as it starts, so no old version's stays. */
export const compileCache = (home: string): string => join(home, "server", "compile-cache");
