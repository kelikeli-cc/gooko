// "Test connection" for the proxy setting: can the host reach the model providers and GitHub, through a given proxy
// or directly (GitHub directly as well when the proxy is for conversations only). Any HTTP answer counts as reachable
// (an API without a key answers 401); a timeout or a refused connection does not. Uses the system curl, so it checks
// the same way a CLI tool on the host would connect.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { withoutProxy } from "./home.ts";
import type { ProxyScope } from "./settings.ts";

const run = promisify(execFile);

export const PROXY_CHECK_TARGETS = [
  { name: "Anthropic", url: "https://api.anthropic.com", model: true },
  { name: "OpenAI", url: "https://api.openai.com", model: true },
  { name: "Google", url: "https://generativelanguage.googleapis.com", model: true },
  { name: "GitHub", url: "https://github.com", model: false },
] as const;

export interface ProxyCheckResult {
  readonly name: string;
  readonly url: string;
  readonly ok: boolean;
  /** The HTTP status when there was an answer. */
  readonly status?: number;
  readonly error?: string;
  readonly ms: number;
  /** Checked without the proxy although there is one: the proxy is for conversations only and this is no model provider. */
  readonly direct?: true;
}

/**
 * Checks every target at once, through `proxy` (undefined: directly, as a conversation without one does whatever proxy the
 * host's environment names). With the proxy for conversations only (`conversations`), what is not a model provider is
 * checked the way the server reaches it then: without it.
 */
export async function checkProxy(
  proxy: string | undefined,
  scope: ProxyScope = "all",
  timeoutSeconds = 8,
  curl: (args: string[], env: NodeJS.ProcessEnv) => Promise<{ stdout: string }> = (args, env) => run("/usr/bin/curl", args, { env }),
): Promise<ProxyCheckResult[]> {
  return Promise.all(
    PROXY_CHECK_TARGETS.map(async ({ name, url, model }) => {
      const started = Date.now();
      const through = model || scope === "all" ? proxy : undefined;
      const how = proxy && !through ? { direct: true as const } : {};
      try {
        // The proxy goes in curl's environment, not its arguments: a password in it would show in `ps`.
        const env = !proxy
          ? withoutProxy()
          : through
            ? { ...process.env, https_proxy: through, HTTPS_PROXY: through, ALL_PROXY: "", all_proxy: "" }
            : process.env;
        const { stdout } = await curl(["-sS", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", String(timeoutSeconds), url], env);
        const status = Number(stdout.trim());
        return { name, url, ok: status > 0, ...(status > 0 ? { status } : { error: "no answer" }), ms: Date.now() - started, ...how };
      } catch (error) {
        // curl's own words (never the command line, which Node's error message repeats).
        const { stderr, code } = error as { stderr?: string; code?: number | string };
        return { name, url, ok: false, error: stderr?.trim() || `curl exit ${code ?? "?"}`, ms: Date.now() - started, ...how };
      }
    }),
  );
}
