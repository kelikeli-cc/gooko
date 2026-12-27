// What an assistant may write into its person's own MCP servers (`save_mcp_server`, src/mcp/dialog.ts), and how
// a sign-in Pi asks for shows in a conversation. Pure: no files, no secret reads.
//
// Secrets never go into `mcp.json` as text: a header, an env value or an OAuth client secret is either a reference to a
// saved secret of the person (`{ secret, prefix? }`), turned here into the `secret-get` command Pi runs when it connects
// (src/vault/helper.ts), or a value that reads one itself (`!command`, `${VAR}`).
import { mcpNamespace } from "@earendil-works/pi-mcp";
import { clientError } from "../client-errors.ts";
import type { McpExposure, McpServerConfig } from "../protocol.ts";
import { VALID_SECRET_NAME } from "../vault/secrets.ts";
import { normalizeExposure, type RawMcpEntry, type SaveMcpInput } from "./config.ts";

/** A saved secret of the person, read when Pi connects. `prefix` goes before it (`Bearer `). */
export interface SecretRef {
  readonly secret: string;
  readonly prefix?: string;
}

export interface AgentMcpParams {
  readonly name?: unknown;
  readonly url?: unknown;
  readonly command?: unknown;
  readonly args?: unknown;
  readonly headers?: unknown;
  readonly env?: unknown;
  readonly oauth?: unknown;
  readonly description?: unknown;
  readonly exposure?: unknown;
  readonly hidden_tools?: unknown;
  readonly shown_tools?: unknown;
}

/** Names that hold a credential: their value must come from a saved secret or a command. */
export const SENSITIVE_KEY = /authorization|token|secret|passw(or)?d|api[-_]?key|apikey|cookie|credential|private[-_]?key/i;
const SECRET_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const PREFIX = /^[A-Za-z0-9 _.:-]{0,32}$/;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const EXPOSURES = new Set(["deferred", "codemode", "direct"]);

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * The command Pi runs (through `sh`) for a saved secret: the install's `secret-get` under Gooko's home, which Pi's
 * children know as GOOKO_HOME (src/home.ts piEnv). The prefix is quoted; its characters cannot leave the quotes.
 */
export function secretCommand(userId: string, ref: SecretRef): string {
  if (!USER_ID.test(userId)) throw clientError("Invalid member ID", "成员 ID 无效", "invalid_params");
  if (!VALID_SECRET_NAME.test(ref.secret)) throw clientError(`Invalid secret name: ${ref.secret}`, `密钥名无效：${ref.secret}`, "invalid_params");
  const prefix = ref.prefix ?? "";
  if (!PREFIX.test(prefix))
    throw clientError("prefix can only use letters, digits, spaces, and _.:- (e.g. “Bearer ”)", "prefix 只能包含字母、数字、空格和 _.:-（例如「Bearer 」）");
  return `!"\${GOOKO_HOME:-$HOME/.gooko}/server/bin/secret-get" --user ${userId} --name ${ref.secret}${prefix ? ` --prefix='${prefix}'` : ""}`;
}

function secretRef(value: unknown): SecretRef | undefined {
  if (!isRecord(value) || typeof value.secret !== "string") return undefined;
  return { secret: value.secret.trim(), ...(typeof value.prefix === "string" ? { prefix: value.prefix } : {}) };
}

/**
 * One header, env value or client secret as written to `mcp.json`. `hasSecret` says whether a saved secret of the
 * person may be used here (it is saved and the person allowed it in this conversation, as `run_with_secrets`
 * requires); a credential given as plain text is refused with what to do instead.
 */
function resolveValue(field: string, key: string, raw: unknown, userId: string, hasSecret: (name: string) => boolean): string {
  const ref = secretRef(raw);
  if (ref) {
    if (!SECRET_NAME.test(ref.secret)) throw clientError(`${field}.${key}: invalid secret name`, `${field}.${key}：密钥名无效`);
    if (!hasSecret(ref.secret)) {
      throw clientError(
        `${field}.${key}: ${ref.secret} is not a saved secret, or this conversation may not use it yet. Ask for it with request_secret (saved) or have an existing one allowed, then save the integration again.`,
        `${field}.${key}：没有已保存的密钥 ${ref.secret}，或者这个对话还没获准使用它。先用 request_secret 请对方提供（长期保存）或授权已有的，再保存这个集成。`,
      );
    }
    return secretCommand(userId, ref);
  }
  if (typeof raw !== "string")
    throw clientError(`${field}.${key} must be a string or { secret, prefix? }`, `${field}.${key} 要么是字符串，要么是 { secret, prefix? }`);
  // Pi runs a `!command` value when it connects: from an assistant, only the ones made here from an allowed secret.
  if (raw.trimStart().startsWith("!")) {
    throw clientError(
      `${field}.${key}: commands are not allowed. For a secret use { "secret": "name of a saved secret" }; ask the person to enter other commands in Settings → Integrations.`,
      `${field}.${key}：不能写命令。密钥用 { "secret": "已保存密钥的名字" }；别的命令请对方在「设置 → 应用集成」里填。`,
    );
  }
  if (SENSITIVE_KEY.test(key) && raw.trim()) {
    throw clientError(
      `${field}.${key} looks like a secret and cannot be written into the config as text: use { "secret": "name of a saved secret" }${field === "headers" ? ' (add "prefix": "Bearer " for a Bearer prefix)' : ""}`,
      `${field}.${key} 看起来是密钥，不能明文写进配置：改成 { "secret": "已保存密钥的名字" }${field === "headers" ? '（要 Bearer 前缀就加 "prefix": "Bearer "）' : ""}`,
    );
  }
  return raw;
}

function resolveRecord(field: string, raw: unknown, userId: string, hasSecret: (name: string) => boolean): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) throw clientError(`${field} must be an object`, `${field} 要是对象`);
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = key.trim();
    if (!name) continue;
    out[name] = resolveValue(field, name, value, userId, hasSecret);
  }
  return out;
}

function stringList(field: string, raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) throw clientError(`${field} must be an array of strings`, `${field} 要是字符串数组`);
  return (raw as string[]).map((item) => item.trim()).filter(Boolean);
}

/**
 * The save of one of the person's own servers from what an assistant passed. A server that exists already keeps what
 * the call leaves out (adding `hidden_tools` does not need the URL again); a new one needs `url` or `command`.
 */
export function agentMcpInput(params: AgentMcpParams, existing: RawMcpEntry | undefined, userId: string, hasSecret: (name: string) => boolean): SaveMcpInput {
  const name = typeof params.name === "string" ? params.name.trim() : "";
  if (!name) throw new Error("name is required");
  const url = typeof params.url === "string" && params.url.trim() ? params.url.trim() : undefined;
  const command = typeof params.command === "string" && params.command.trim() ? params.command.trim() : undefined;
  if (url && command)
    throw clientError(
      "Give either url or command: url for an HTTP connection, command for a local one",
      "url 和 command 只能给一个：HTTP 连接给 url，本地命令给 command",
    );
  const transport = url ? "http" : command ? "stdio" : existing?.url ? "http" : existing?.command ? "stdio" : undefined;
  if (!transport) throw clientError("A new connection needs a url (HTTP) or a command (local)", "新连接要给 url（HTTP）或 command（本地命令）");
  const exposure = params.exposure === undefined ? undefined : String(params.exposure);
  if (exposure !== undefined && !EXPOSURES.has(exposure))
    throw clientError("exposure must be deferred, codemode or direct", "exposure 只能是 deferred、codemode 或 direct");

  const headers = resolveRecord("headers", params.headers, userId, hasSecret);
  const env = resolveRecord("env", params.env, userId, hasSecret);
  const args = stringList("args", params.args);
  // Credentials stay with the endpoint they were given for: a new URL, command or arguments start without them.
  const moved =
    existing !== undefined &&
    ((url !== undefined && url !== existing.url) ||
      (command !== undefined && command !== existing.command) ||
      (args !== undefined && JSON.stringify(args) !== JSON.stringify(existing.args ?? [])));
  const kept = moved ? undefined : existing;

  let oauth = kept?.oauth;
  if (params.oauth !== undefined && params.oauth !== null) {
    if (!isRecord(params.oauth)) throw clientError("oauth must be an object", "oauth 要是对象");
    const o = params.oauth;
    oauth = {
      ...kept?.oauth,
      ...(typeof o.clientId === "string" && o.clientId.trim() ? { clientId: o.clientId.trim() } : {}),
      ...(o.clientSecret !== undefined ? { clientSecret: resolveValue("oauth", "clientSecret", o.clientSecret, userId, hasSecret) } : {}),
      ...(typeof o.callbackPort === "number" && Number.isInteger(o.callbackPort) ? { callbackPort: o.callbackPort } : {}),
      ...(typeof o.callbackUrl === "string" && o.callbackUrl.trim() ? { callbackUrl: o.callbackUrl.trim() } : {}),
      ...(typeof o.scope === "string" && o.scope.trim() ? { scope: o.scope.trim() } : {}),
      ...(o.clientRegistration === "auto" || o.clientRegistration === "dcr" || o.clientRegistration === "cimd"
        ? { clientRegistration: o.clientRegistration }
        : {}),
    };
  }

  const toolExposure: Record<string, McpExposure> = { ...(existing?.toolExposure ?? {}) };
  for (const tool of stringList("hidden_tools", params.hidden_tools) ?? []) toolExposure[tool] = "hidden";
  for (const tool of stringList("shown_tools", params.shown_tools) ?? []) delete toolExposure[tool];

  const keep = (field: "url" | "command" | "description") => (typeof existing?.[field] === "string" ? existing[field] : undefined);
  return {
    name,
    transport,
    // An update keeps the server on or off, and loaded as it was (hidden too), as the person left it in Settings.
    enabled: existing ? existing.enabled !== false : true,
    exposure: (exposure ?? (existing ? normalizeExposure(existing.exposure) : "codemode")) as McpExposure,
    description: typeof params.description === "string" ? params.description.trim() : (keep("description") ?? ""),
    ...(transport === "http" ? { url: url ?? keep("url") } : { command: command ?? keep("command") }),
    ...(transport === "http"
      ? { headers: headers ?? kept?.headers }
      : { args: args ?? kept?.args, env: env ?? kept?.env, ...(existing?.cwd ? { cwd: existing.cwd } : {}) }),
    ...(oauth && transport === "http" ? { oauth } : {}),
    ...(typeof existing?.timeout === "number" ? { timeout: existing.timeout } : {}),
    ...(Object.keys(toolExposure).length > 0 ? { toolExposure } : {}),
  };
}

/** Whether an `Authorization` header is set: Pi sends that one and signs in to nothing. */
export const hasOwnAuthorization = (headers: Readonly<Record<string, unknown>> | undefined): boolean =>
  Object.keys(headers ?? {}).some((name) => name.toLowerCase() === "authorization");

/** A server Pi signs in to with OAuth when it asks for it (Pi's own rule: HTTP without an Authorization header). */
export const signsIn = (server: Pick<McpServerConfig, "transport" | "headers">): boolean => server.transport === "http" && !hasOwnAuthorization(server.headers);

/** A server that signs in with OAuth it was set up for (a client of its own) and has no sign-in yet. */
export function awaitsSignIn(server: Pick<McpServerConfig, "enabled" | "transport" | "headers" | "oauth" | "hasOAuthToken">): boolean {
  return server.enabled && signsIn(server) && Boolean(server.oauth) && !server.hasOAuthToken;
}

/** A URL as it may be shown: without its user or query, which may hold a credential. */
export const endpoint = (url: string | undefined) => {
  if (!url || !URL.canParse(url)) return url ? "(invalid URL)" : undefined;
  const u = new URL(url);
  return `${u.protocol}//${u.host}${u.pathname}${u.search ? "?…" : ""}`;
};

/** One that signs in (`signsIn`) and has not: whether it needs to shows only when it is asked (`pi mcp list` reports `needs-auth`). */
export function maySignIn(server: Pick<McpServerConfig, "enabled" | "transport" | "headers" | "hasOAuthToken">): boolean {
  return server.enabled && signsIn(server) && !server.hasOAuthToken;
}

/**
 * One server as an assistant sees it: where it points and what it reads, never a value that may hold a credential (a
 * header or env value, a URL's query or user, a command's arguments).
 */
export function describeForAgent(server: McpServerConfig): Record<string, unknown> {
  const keys = (record?: Readonly<Record<string, string>>) => (record ? Object.keys(record) : undefined);
  const hidden = Object.entries(server.toolExposure ?? {})
    .filter(([, exposure]) => exposure === "hidden")
    .map(([tool]) => tool);
  return {
    name: server.name,
    layer: server.layer ?? "personal",
    enabled: server.enabled,
    ...(server.transport === "http"
      ? { url: endpoint(server.url) }
      : { command: server.command, ...(server.args?.length ? { args: server.args.length } : {}) }),
    ...(server.description ? { description: server.description } : {}),
    exposure: server.exposure,
    ...(keys(server.headers)?.length ? { headers: keys(server.headers) } : {}),
    ...(keys(server.env)?.length ? { env: keys(server.env) } : {}),
    ...(hidden.length ? { hidden_tools: hidden } : {}),
    in_sessions: server.scopes.session,
    in_routines: server.scopes.run,
    ...(server.oauth || server.hasOAuthToken ? { signed_in: Boolean(server.hasOAuthToken) } : {}),
    ...(awaitsSignIn(server) ? { needs_sign_in: true } : {}),
  };
}

const SIGN_IN_REQUIRED = /MCP server "([A-Za-z0-9_-]{1,64})" requires sign-in/g;

/** Servers a stored tool result says need a sign-in (Pi's own wording when a server refuses a call without one). */
export function signInRequestsOf(entry: unknown): string[] {
  const message = (entry as { type?: string; message?: { role?: string; content?: unknown; isError?: boolean } })?.message;
  // A failed call only: a successful result may quote the wording (a page, a log) without anything being refused.
  if ((entry as { type?: string })?.type !== "message" || message?.role !== "toolResult" || message.isError !== true) return [];
  const content = message.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((block) => (block && typeof block === "object" && typeof block.text === "string" ? block.text : "")).join("\n")
        : "";
  if (!text.includes("requires sign-in")) return [];
  return [...new Set([...text.matchAll(SIGN_IN_REQUIRED)].map((m) => m[1]!))];
}

type StoredCall = { readonly type?: string; readonly id?: unknown; readonly name?: unknown; readonly arguments?: Readonly<Record<string, unknown>> };

/** A script may write `_` for what an identifier cannot hold, and Pi overlooks case. */
const asIdentifier = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}_$]/gu, "_");
/** How the names of the server's tools begin. */
const toolPrefix = (server: string) => asIdentifier(`${mcpNamespace(server)}__`);
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether a call goes to `server`: its own tool, a script that names one, or a search for the server's tools. */
function goesTo(server: string, { name, arguments: args }: StoredCall): boolean {
  if (name === "codemode") return asIdentifier(String(args?.code ?? "")).includes(toolPrefix(server));
  if (name !== "tool_search") return asIdentifier(String(name)).startsWith(toolPrefix(server));
  const asked = new Set(words(String(args?.query ?? "")));
  const named = words(server);
  return named.length > 0 && named.every((word) => asked.has(word));
}

/** The calls of a stored message that go to one of `servers`, by the call's id. */
export function mcpCallsOf(entry: unknown, servers: () => readonly string[]): [callId: string, servers: string[]][] {
  const { type, message } = (entry ?? {}) as { type?: string; message?: { role?: string; content?: unknown } };
  if (type !== "message" || message?.role !== "assistant" || !Array.isArray(message.content)) return [];
  const calls = (message.content as StoredCall[]).filter(
    ({ type, name }) => type === "toolCall" && (name === "tool_search" || name === "codemode" || String(name).startsWith("mcp__")),
  );
  const all = calls.length > 0 ? servers() : [];
  return calls.map((call): [string, string[]] => [String(call.id), all.filter((server) => goesTo(server, call))]).filter(([, named]) => named.length > 0);
}

/** Of the servers a stored result's call went to, those it had nothing from: it failed, or found none of their tools. */
export function missedBy(entry: unknown, calls: ReadonlyMap<string, readonly string[]>): readonly string[] {
  const { message } = (entry ?? {}) as { message?: { role?: string; toolCallId?: string; toolName?: string; details?: unknown; isError?: boolean } };
  const servers = message?.role === "toolResult" ? (calls.get(message.toolCallId ?? "") ?? []) : [];
  if (message?.isError === true) return servers;
  if (message?.toolName !== "tool_search") return [];
  const { loaded } = (message.details ?? {}) as { loaded?: unknown };
  const found = Array.isArray(loaded) ? loaded.map((name) => asIdentifier(String(name))) : [];
  return servers.filter((server) => !found.some((name) => name.startsWith(toolPrefix(server))));
}
