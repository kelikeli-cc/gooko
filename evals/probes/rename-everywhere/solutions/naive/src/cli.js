import { readSetting } from "./config.js";

// `notes where`: prints where the notes are kept.
export function where(env) {
  return `Notes are in ${readSetting("dataDir", env)}`;
}
