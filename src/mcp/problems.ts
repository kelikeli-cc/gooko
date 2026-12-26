// Why an MCP server did not connect, as a kind the app has words for, read from what Pi or the server said
// (`pi mcp list --json`). An error none of these match is shown as it came.
import type { LocalText } from "../local-text.ts";
import type { McpProblem } from "../protocol.ts";
import { secretReference } from "../shared/secret-reference.ts";

const KINDS: readonly (readonly [RegExp, McpProblem["kind"]])[] = [
  [/from environment variables?: ([A-Za-z0-9_]+)/, "env-missing"],
  [/ from shell command: .*\bgh auth token\b/, "gh-login"],
  [/ (?:header|env) "([^"]+)" from shell command: /, "value-failed"],
  [/ (oauth\.clientSecret) from shell command: /, "value-failed"],
  [/\bspawn (.+) ENOENT\b/, "command-missing"],
  [/requires authentication|\bstatus 40[13]\b|\bunauthori[sz]ed\b|\bforbidden\b/i, "key-refused"],
  [/\bstatus 40[45]\b|Unsupported MCP response content type/i, "wrong-address"],
  [/\bstatus 5\d\d\b/i, "server-error"],
  [/\btimed? ?out\b|\bETIMEDOUT\b/i, "timeout"],
  [/\bfetch failed\b|\bECONNREFUSED\b|\bENOTFOUND\b|\bECONNRESET\b|\bEAI_AGAIN\b/i, "unreachable"],
  [/\bEPIPE\b|\bexited\b|connection closed|process closed/i, "stopped"],
];

export function problemOf(error: string | undefined): McpProblem | undefined {
  // The value of a header or variable could not be read: a saved secret first, since a command reads it too.
  const secret = error?.includes("from shell command: ") ? secretReference(error) : undefined;
  if (secret) return { kind: "secret-missing", name: secret.name };
  for (const [pattern, kind] of KINDS) {
    const found = pattern.exec(error ?? "");
    if (found) return { kind, ...(found[1] ? { name: found[1] } : {}) };
  }
  return undefined;
}

/**
 * The words for a value of `mcp.json` that could not be read, where the server words the error itself; the app's are
 * `mcp.problem…`. The error names the command, and with it the person whose secret it reads.
 */
export function unreadValueText(error: string): LocalText | undefined {
  const problem = problemOf(error);
  const name = problem?.name ?? "";
  switch (problem?.kind) {
    case "secret-missing":
      return { en: `Saved secret ${name} not found. Enter it again.`, zh: `找不到已保存的密钥 ${name}，需要重新填写` };
    case "env-missing":
      return { en: `Environment variable ${name} isn’t set`, zh: `未设置环境变量 ${name}` };
    case "gh-login":
      return { en: "Install the GitHub CLI and sign in with gh auth login", zh: "需要安装 GitHub CLI，并用 gh auth login 登录" };
    case "value-failed":
      return { en: `The command that reads ${name} failed`, zh: `读取 ${name} 的命令执行失败` };
    default:
      return undefined;
  }
}
