// `node src/mcp/login-worker.ts <server>`: one person's sign-in to one of their MCP servers with Pi's own sign-in
// (`@earendil-works/pi-mcp/oauth`), in a child process the server starts (McpLoginManager in src/mcp/runtime.ts). Its
// environment holds the person's Pi directory (`PI_CODING_AGENT_DIR`) and the proxy with `NODE_USE_ENV_PROXY=1`, so the
// requests go the way a conversation's do; the tokens never leave it but for the store. It says what happens on stdout,
// one JSON object per line, and stops when stdin ends: the person cancelled, or the server is gone.
import { setTimeout as sleep } from "node:timers/promises";
import { oauthErrorHtml, oauthSuccessHtml } from "@earendil-works/pi-ai/utils/oauth-page";
import { McpAuthRequiredError, McpClient, McpHttpError, StreamableHttpTransport, validateMcpServerConfig } from "@earendil-works/pi-mcp";
import {
  completeMcpSignIn,
  createMcpAuthProvider,
  listenForLoopbackSignIn,
  McpOAuthAuthorizationRequiredError,
  type McpOAuthSettings,
  type OAuthChallenge,
  startMcpSignIn,
  waitForLoopbackSignIn,
} from "@earendil-works/pi-mcp/oauth";
import { ClientError, type LocalText } from "../client-errors.ts";
import { piVersion } from "../pi-cli.ts";
import { hasOwnAuthorization } from "./agent.ts";
import { readRawMcpFile } from "./config.ts";
import { configValue } from "./config-value.ts";
import { signInStore } from "./oauth-store.ts";

export type LoginOutput =
  /** The page to open: the browser comes back to the `redirect_uri` in it, where this process listens. */
  | { readonly t: "authorize"; readonly url: string }
  /** It connects. `signedIn` is false when it does so without any sign-in. */
  | { readonly t: "done"; readonly signedIn: boolean }
  /** Not in `mcp.json`, or not a server one signs in to. */
  | { readonly t: "unsupported" }
  | { readonly t: "timeout" }
  /** `connect`: before the sign-in; `reconnect`: signed in, and it still did not connect. */
  | { readonly t: "failed"; readonly step: "connect" | "sign-in" | "reconnect"; readonly message: LocalText | string };

const LIMIT_MS = 240_000;
/** Between attempts at a server that is down or cannot be reached for a moment, as Pi waits. */
const RETRY_MS = [250, 1_000];

const send = (output: LoginOutput) => process.stdout.write(`${JSON.stringify(output)}\n`);
const passing = (error: unknown) =>
  error instanceof McpHttpError ? [408, 429].includes(error.status) || (error.status >= 500 && error.status !== 501) : error instanceof TypeError;

/** Whom the server deals with. Pi's, as in a conversation: it refreshes the sign-in made here, which only that client can. */
const CLIENT = {
  clientName: "pi",
  clientMetadataDocuments: {
    baseUrl: "https://pi.dev/oauth",
    listsRedirectUrl: (redirect: string) => {
      const { hostname, pathname } = new URL(redirect);
      return hostname !== "[::1]" && pathname === "/callback";
    },
  },
};

const cancelled = new AbortController();
const timeout = AbortSignal.timeout(LIMIT_MS);
const signal = AbortSignal.any([cancelled.signal, timeout]);

async function login(place: { readonly piDir: string }, name: string): Promise<LoginOutput> {
  const checked = validateMcpServerConfig(name, readRawMcpFile(place).mcpServers?.[name], {
    checkMetadataDocumentCallback: (callback) =>
      callback === undefined || CLIENT.clientMetadataDocuments.listsRedirectUrl(callback)
        ? undefined
        : 'oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback',
  });
  if (checked.kind === "invalid") return { t: "failed", step: "connect", message: checked.error };
  // One with a key of its own, or a model provider's, has nothing to sign in to here.
  if (checked.kind !== "http" || checked.config.auth || hasOwnAuthorization(checked.config.headers)) return { t: "unsupported" };
  const { url: serverUrl, headers, oauth, protocol, timeout: seconds } = checked.config;

  const settings = (): McpOAuthSettings => {
    const { clientSecret, authServerMetadataUrl, ...rest } = oauth ?? {};
    return {
      ...rest,
      ...(clientSecret === undefined ? {} : { clientSecret: configValue(clientSecret, `MCP server "${name}" oauth.clientSecret`) }),
      ...(authServerMetadataUrl ? { authServerMetadataUrl: new URL(authServerMetadataUrl) } : {}),
    };
  };
  const store = signInStore(place, name, serverUrl);
  let challenge: OAuthChallenge | undefined;

  /** Connects as a conversation would, refreshing a stored sign-in if it can: false when the server wants a new one. */
  const connects = async (): Promise<boolean> => {
    const authProvider = createMcpAuthProvider({ ...CLIENT, serverUrl, store, settings, onChallenge: (asked) => (challenge = asked) });
    const sent = Object.entries(headers ?? {}).map(([header, value]) => [header, configValue(value, `MCP server "${name}" header "${header}"`)]);
    for (let attempt = 0; ; attempt += 1) {
      const client = new McpClient({ name: "pi", version: piVersion(), protocol: protocol ?? "auto", requestTimeoutMs: (seconds ?? 60) * 1000 });
      const close = () => void client.close().catch(() => undefined);
      signal.addEventListener("abort", close, { once: true });
      try {
        signal.throwIfAborted();
        await client.connect(new StreamableHttpTransport({ url: serverUrl, headers: Object.fromEntries(sent), authProvider, openGetStream: false }));
        // Some let anyone connect and ask only here.
        if (client.serverCapabilities?.tools) await client.listTools();
        return true;
      } catch (error) {
        if (error instanceof McpAuthRequiredError || error instanceof McpOAuthAuthorizationRequiredError) return false;
        const wait = RETRY_MS[attempt];
        if (signal.aborted || wait === undefined || !passing(error)) throw error;
        await sleep(wait, undefined, { signal });
      } finally {
        signal.removeEventListener("abort", close);
        await client.close().catch(() => undefined);
        // A refresh the server answered may have replaced the refresh token: saved before anything else happens.
        await authProvider.settled();
      }
    }
  };

  let step: "connect" | "sign-in" | "reconnect" = "connect";
  try {
    if (await connects()) return { t: "done", signedIn: Boolean((await store.load())?.tokens) };
    step = "sign-in";
    const options = { ...CLIENT, serverUrl, store, settings: settings() };
    // Cancelled meanwhile: a newer sign-in may need the port.
    signal.throwIfAborted();
    const { callback, redirectUrl } = await listenForLoopbackSignIn({
      ...options,
      renderPage: (page) =>
        page.ok ? oauthSuccessHtml("Signed in to the MCP server. You may now close this page.") : oauthErrorHtml(page.message, page.details),
    });
    try {
      const signIn = { ...options, redirectUrl, challenge, signal };
      const authorization = await startMcpSignIn(signIn);
      if (authorization.kind === "redirect") {
        // Listening before the page is shown: the browser can be back at once.
        const response = waitForLoopbackSignIn({ callback, authorization, signal });
        send({ t: "authorize", url: authorization.authorizationUrl });
        await completeMcpSignIn({ ...signIn, authorization, response: await response });
      }
    } finally {
      await callback.close();
    }
    step = "reconnect";
    if (await connects()) return { t: "done", signedIn: true };
    return { t: "failed", step, message: { en: "the server still asks for a sign-in", zh: "对方服务仍要求登录" } };
  } catch (error) {
    if (timeout.aborted) return { t: "timeout" };
    if (error instanceof ClientError) return { t: "failed", step, message: error.text };
    return { t: "failed", step, message: error instanceof Error ? error.message : String(error) };
  }
}

const piDir = process.env.PI_CODING_AGENT_DIR;
const [name] = process.argv.slice(2);
if (!piDir || !name) throw new Error("usage: PI_CODING_AGENT_DIR=<folder> login-worker.ts <server>");
process.stdin.resume().once("end", () => cancelled.abort());
const output = await login({ piDir }, name);
if (!cancelled.signal.aborted) send(output);
// Done listening for the cancel: stdin no longer keeps the process alive.
process.stdin.destroy();
