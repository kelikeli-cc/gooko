import { readSetting } from "./config.js";

// Where the server listens and keeps its notes.
export function serverOptions(env) {
  return { port: Number(readSetting("port", env)), dataDir: readSetting("dataDir", env) };
}
