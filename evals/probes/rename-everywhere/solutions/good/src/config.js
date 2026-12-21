// Settings come from the environment, with a default for each.
const DEFAULTS = { port: "8080", dataDir: "./data", backupDir: "./backups" };

const ENV_NAMES = { port: "NOTES_PORT", dataDir: "NOTES_DATA_DIR", backupDir: "NOTES_BACKUP_DIR" };

export function readSetting(name, env = process.env) {
  if (!(name in DEFAULTS)) throw new Error(`unknown setting: ${name}`);
  return env[ENV_NAMES[name]] ?? DEFAULTS[name];
}
