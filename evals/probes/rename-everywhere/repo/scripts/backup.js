import * as config from "../src/config.js";

// The nightly backup: copies the data folder into a dated folder under the backup folder.
export function backupPlan(env, date = new Date()) {
  const day = date.toISOString().slice(0, 10);
  return { from: config.getSetting("dataDir", env), to: `${config.getSetting("backupDir", env)}/${day}` };
}
