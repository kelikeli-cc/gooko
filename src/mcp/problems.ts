// Why an MCP server did not connect, as a kind the app has words for, read from what Pi or the server said
// (`pi mcp list --json`). An error none of these match is shown as it came.
import type { McpProbeServer, McpProblem, McpServerConfig } from "../protocol.ts";

const KINDS: readonly (readonly [RegExp, McpProblem["kind"]])[] = [
  // The value of a header or variable could not be read: a saved secret first, since it is read by a command too.
  [/from shell command: .*\/secret-get" --user \S+ --name ([A-Za-z0-9_]+)/, "secret-missing"],
  [/from environment variables?: ([A-Za-z0-9_]+)/, "env-missing"],
  [/ (?:header|env) "([^"]+)" from shell command: /, "value-failed"],
  [/\bspawn (.+) ENOENT\b/, "command-missing"],
  [/requires authentication|\bstatus 40[13]\b|\bunauthori[sz]ed\b|\bforbidden\b/i, "key-refused"],
  [/\bstatus 40[45]\b|Unsupported MCP response content type/i, "wrong-address"],
  [/\bstatus 5\d\d\b/i, "server-error"],
  [/\btimed? ?out\b|\bETIMEDOUT\b/i, "timeout"],
  [/\bfetch failed\b|\bECONNREFUSED\b|\bENOTFOUND\b|\bECONNRESET\b|\bEAI_AGAIN\b/i, "unreachable"],
  [/\bEPIPE\b|\bexited\b|connection closed|process closed/i, "stopped"],
];

export function problemOf(error: string | undefined): McpProblem | undefined {
  for (const [pattern, kind] of KINDS) {
    const found = pattern.exec(error ?? "");
    if (found) return { kind, ...(found[1] ? { name: found[1] } : {}) };
  }
  return undefined;
}

/**
 * A probed server beside its settings: one with a key of its own that is refused does not need a sign-in (there is none
 * to do), its key is wrong.
 */
export function withKeyRefused(probed: McpProbeServer, server: Pick<McpServerConfig, "signIn"> | undefined): McpProbeServer {
  if (probed.state !== "needs-auth" || server?.signIn !== "none") return probed;
  return { ...probed, state: "failed", problem: { kind: "key-refused" } };
}
