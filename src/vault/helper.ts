// `server/bin/secret-get`: the stable command Pi's MCP servers run for a saved secret (src/mcp/agent.ts secretCommand).
// It is written at every start, so it always runs this install's Node and code, wherever an update put them (the app's
// copy sits under a path with spaces: every path is quoted).
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { keyFilePath } from "./master-key.ts";

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

export const secretGetPath = (root: string): string => join(root, "server", "bin", "secret-get");

/**
 * The script runs in Pi's environment, which carries a project's variables: it sets Gooko's own home and key file and
 * drops what could load other code into Node or point it at another key.
 */
export function writeSecretGet(root: string, node = process.execPath, env: NodeJS.ProcessEnv = process.env): void {
  const path = secretGetPath(root);
  const entry = fileURLToPath(new URL("./secret-get.ts", import.meta.url));
  const keyFile = env.GOOKO_VAULT_KEY_FILE?.trim() ? keyFilePath(root, env) : undefined;
  const script = [
    "#!/bin/sh",
    "# Written by the Gooko server at start: prints one saved secret for Pi's MCP servers.",
    "unset NODE_OPTIONS NODE_PATH GOOKO_VAULT_KEY GOOKO_VAULT_KEY_FILE",
    `GOOKO_HOME=${quote(root)}; export GOOKO_HOME`,
    ...(keyFile ? [`GOOKO_VAULT_KEY_FILE=${quote(keyFile)}; export GOOKO_VAULT_KEY_FILE`] : []),
    `exec ${quote(node)} ${quote(entry)} "$@"`,
    "",
  ].join("\n");
  let current = "";
  try {
    current = readFileSync(path, "utf8");
  } catch {}
  if (current === script) return;
  mkdirSync(join(root, "server", "bin"), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, script, { mode: 0o700 });
  chmodSync(tmp, 0o700);
  renameSync(tmp, path);
}
