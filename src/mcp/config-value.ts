import { execSync } from "node:child_process";

/**
 * A header or a client secret of `mcp.json` as Pi reads it (it does not export this): `!command` is what the command
 * prints, `$NAME` and `${NAME}` come from the environment, `$$` and `$!` are a plain `$` and `!`. The errors are in
 * Pi's words, which src/mcp/problems.ts tells apart.
 */
export function configValue(value: string, what: string): string {
  if (value.startsWith("!")) {
    const command = value.slice(1);
    let printed = "";
    try {
      printed = execSync(command, { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {}
    if (!printed) throw new Error(`Failed to resolve ${what} from shell command: ${command}`);
    return printed;
  }
  const missing = new Set<string>();
  const resolved = value.replace(/\$(?:([$!])|\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (_, plain?: string, braced?: string, bare?: string) => {
    if (plain) return plain;
    const name = (braced ?? bare)!;
    if (!process.env[name]) missing.add(name);
    return process.env[name] ?? "";
  });
  if (missing.size > 0) throw new Error(`Failed to resolve ${what} from environment variable${missing.size > 1 ? "s" : ""}: ${[...missing].join(", ")}`);
  return resolved;
}
