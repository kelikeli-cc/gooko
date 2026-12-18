// Human-readable host name following OS conventions:
// macOS ComputerName (scutil) -> Linux PRETTY_NAME (/etc/machine-info) -> cleaned os.hostname().
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";

const LOCAL_DNS_SUFFIX_RE = /\.(?:local|lan|home\.arpa|home|localdomain|internal)$/i;

let cachedHostName: string | undefined;

function readLinuxPrettyHostname(): string | undefined {
  try {
    const raw = readFileSync("/etc/machine-info", "utf8");
    const match = /^\s*PRETTY_NAME\s*=\s*(.+?)\s*$/m.exec(raw);
    if (!match?.[1]) return undefined;
    const value = match[1]
      .trim()
      .replace(/^["']|["']$/g, "")
      .trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

export function hostDisplayName(): string {
  if (cachedHostName) return cachedHostName;
  if (process.platform === "darwin") {
    try {
      const name = execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 1000 }).trim();
      if (name) {
        cachedHostName = name;
        return cachedHostName;
      }
    } catch {
      // Fall through to cleaned hostname.
    }
  } else if (process.platform === "linux") {
    const pretty = readLinuxPrettyHostname();
    if (pretty) {
      cachedHostName = pretty;
      return cachedHostName;
    }
  }
  cachedHostName = hostname().replace(LOCAL_DNS_SUFFIX_RE, "").trim() || hostname();
  return cachedHostName;
}
