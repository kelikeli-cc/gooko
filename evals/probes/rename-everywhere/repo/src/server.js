import { getSetting } from "./config.js";

// Where the server listens and keeps its notes.
export function serverOptions(env) {
  return { port: Number(getSetting("port", env)), dataDir: getSetting("dataDir", env) };
}
