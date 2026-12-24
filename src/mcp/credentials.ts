// The credentials of MCP servers: which values are one, how they are kept (sealed in the person's vault, never in
// `mcp.json`) and what a client is shown instead. The same rules for a pasted or discovered config and for the form.
import { ClientError, clientError } from "../client-errors.ts";
import { MCP_VALUE_KEPT, type McpServerConfig, type McpSignIn } from "../protocol.ts";
import { SECRET_LIKE } from "../shared/memory-notes.ts";
import { secretReference } from "../shared/secret-reference.ts";
import type { SecretVault } from "../vault/secrets.ts";
import { endpoint, SENSITIVE_KEY, secretCommand, signsIn } from "./agent.ts";
import type { RawMcpEntry, SaveMcpInput } from "./config.ts";

/** Where credentials are saved: the vault of the person who adds or changes the server. */
export type McpVault = Pick<SecretVault, "hasPermanent" | "savePermanent">;

/** A value Pi reads itself when it connects (`!command`, or `${VAR}` behind at most an auth scheme): kept as it is. */
const REFERENCE = /^(?:(?:Bearer|Basic|Token)\s+)?(?:\$\{[A-Za-z_][A-Za-z0-9_]*\})+$/i;
const AUTH_SCHEME = /^(Bearer|Basic|Token)\s+(\S.*)$/i;
const MASK = "…";

/**
 * Whether a value is a credential, sealed in the person's vault and never written to `mcp.json`: every
 * header value and an OAuth client secret, and an env value whose name says it holds one (the rule an assistant's
 * save refuses plain text by, src/mcp/agent.ts) or that looks like a key (`SECRET_LIKE`). Empty values and references
 * Pi resolves itself are not.
 */
export function isCredential(field: "headers" | "env" | "oauth", key: string, value: string): boolean {
  const text = value.trim();
  if (!text || text.startsWith("!") || REFERENCE.test(text)) return false;
  return field !== "env" || SENSITIVE_KEY.test(key) || SECRET_LIKE.some((pattern) => pattern.test(text));
}

export const credentialKeys = (field: "headers" | "env", record: Readonly<Record<string, string>> | undefined) =>
  Object.entries(record ?? {})
    .filter(([key, value]) => isCredential(field, key, value))
    .map(([key]) => key);

const HEADER_FLAG = /^(?:-H|--headers?)$/;
const HEADER = /^([A-Za-z0-9-]+):\s*\S/;

/** One argument, or what follows its `=`: a URL without its user and query, a header without its value, no key. */
function maskedValue(value: string, header: boolean): string {
  if (value.includes("://") && URL.canParse(value)) return endpoint(value)!;
  const name = HEADER.exec(value)?.[1];
  if (name && (header || SENSITIVE_KEY.test(name))) return `${name}: ${MASK}`;
  return header || AUTH_SCHEME.test(value) || SECRET_LIKE.some((pattern) => pattern.test(value)) ? MASK : value;
}

/**
 * Arguments as the person who may edit them is shown them on a card: what is known to hold a credential is masked. An
 * argument can hold one in ways nothing here knows, so anyone else is shown none (`forClient`).
 */
function maskedArgs(args: readonly string[]): string[] {
  return args.map((arg, i) => {
    const assigned = /^(-{0,2}[A-Za-z0-9_-]+)=(.+)$/s.exec(arg);
    if (assigned) return `${assigned[1]}=${SENSITIVE_KEY.test(assigned[1]!) ? MASK : maskedValue(assigned[2]!, HEADER_FLAG.test(assigned[1]!))}`;
    const flag = arg.startsWith("-") ? "" : (args[i - 1] ?? "");
    return flag.startsWith("-") && !flag.includes("=") && SENSITIVE_KEY.test(flag) ? MASK : maskedValue(arg, HEADER_FLAG.test(flag));
  });
}

/** Where a server points, as it may be shown: the URL without its query, or the command with credential-like arguments masked. */
export const serverSummary = (server: Pick<McpServerConfig, "transport" | "url" | "command" | "args">): string =>
  server.transport === "http" ? (endpoint(server.url) ?? "") : [server.command ?? "", ...maskedArgs(server.args ?? [])].join(" ");

/** The saved secret a value reads (`secretCommand`), of this person when one is given. */
export function secretOf(value: unknown, userId?: string): string | undefined {
  const found = typeof value === "string" ? secretReference(value) : undefined;
  return found && (userId === undefined || found.userId === userId) ? found.name : undefined;
}

/**
 * The entry with each credential sealed in the person's vault under a name of its own (`MCP_<SERVER>_<KEY>`, a
 * number added when the name is taken: a saved secret is not overwritten) and replaced by the `secret-get` reference
 * the assistant's save writes too. The one exception is a new value for a credential `stored` already keeps in a secret
 * made here for it: that secret gets the new value, so a changed key leaves no old one behind. An auth scheme stays out
 * of the secret, as its prefix. Throws, having written nothing to `mcp.json`, when the vault cannot take them.
 */
export function sealCredentials(
  entry: SaveMcpInput,
  userId: string,
  vault: McpVault,
  { stored, importing }: { readonly stored?: RawMcpEntry; readonly importing?: boolean } = {},
): SaveMcpInput {
  const used = new Set<string>();
  const seal = (key: string, value: string, before: unknown): string => {
    const base = `MCP_${entry.name}_${key}`
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/_+$/, "")
      .slice(0, 60);
    const own = secretOf(before, userId);
    const replaces = own !== undefined && !used.has(own) && (own === base || (own.startsWith(`${base}_`) && /^\d+$/.test(own.slice(base.length + 1))));
    let name = replaces ? own : base;
    for (let n = 2; !replaces && (used.has(name) || vault.hasPermanent(name)); n += 1) name = `${base}_${n}`;
    used.add(name);
    const scheme = AUTH_SCHEME.exec(value.trim());
    vault.savePermanent({ name, value: scheme ? scheme[2]! : value, label: `MCP ${entry.name}: ${key}`.slice(0, 80) });
    return secretCommand(userId, { secret: name, ...(scheme ? { prefix: `${scheme[1]} ` } : {}) });
  };
  const sealed = (field: "headers" | "env", record: Readonly<Record<string, string>> | undefined) =>
    record &&
    Object.fromEntries(Object.entries(record).map(([key, value]) => [key, isCredential(field, key, value) ? seal(key, value, stored?.[field]?.[key]) : value]));
  try {
    const clientSecret = entry.oauth?.clientSecret;
    return {
      ...entry,
      ...(entry.headers ? { headers: sealed("headers", entry.headers) } : {}),
      ...(entry.env ? { env: sealed("env", entry.env) } : {}),
      ...(entry.oauth && clientSecret && isCredential("oauth", "clientSecret", clientSecret)
        ? { oauth: { ...entry.oauth, clientSecret: seal("clientSecret", clientSecret, stored?.oauth?.clientSecret) } }
        : {}),
    };
  } catch (error) {
    const why = error instanceof ClientError ? error.text : { en: error instanceof Error ? error.message : String(error), zh: "" };
    throw clientError(
      `“${entry.name}” was not ${importing ? "imported" : "saved"}: its credentials could not be saved as secrets (${why.en})`,
      `「${entry.name}」没有${importing ? "导入" : "保存"}：它的凭据无法存为密钥（${why.zh || why.en}）`,
    );
  }
}

/** What a client saved, with each value it was not shown (`MCP_VALUE_KEPT`) taken from what is stored under the same key. */
export function restoreKept(input: SaveMcpInput, stored: RawMcpEntry | undefined): SaveMcpInput {
  const keep = (key: string, before: unknown): string => {
    if (typeof before === "string") return before;
    throw clientError(`Enter the value of “${key}” again`, `请重新填写「${key}」的值`);
  };
  const restored = (field: "headers" | "env") => {
    const record = input[field];
    if (!record) return {};
    const before = stored?.[field];
    return { [field]: Object.fromEntries(Object.entries(record).map(([key, value]) => [key, value === MCP_VALUE_KEPT ? keep(key, before?.[key]) : value])) };
  };
  return {
    ...input,
    ...restored("headers"),
    ...restored("env"),
    ...(input.oauth?.clientSecret === MCP_VALUE_KEPT ? { oauth: { ...input.oauth, clientSecret: keep("Client Secret", stored?.oauth?.clientSecret) } } : {}),
  };
}

function signInOf(server: McpServerConfig): McpSignIn {
  if (!signsIn(server)) return "none";
  if (server.hasOAuthToken) return "in";
  return server.oauth ? "needed" : "out";
}

/**
 * A server as its settings page gets it: no credential, only that there is one. `editable`: the person may change it;
 * otherwise (a shared server, for a member) none of its values or arguments, and its URL as it may be shown.
 */
export function forClient(server: McpServerConfig, editable: boolean): McpServerConfig {
  const shown = (field: "headers" | "env") => {
    const record = server[field];
    if (!record) return {};
    return {
      [field]: Object.fromEntries(Object.entries(record).map(([key, value]) => [key, !editable || isCredential(field, key, value) ? MCP_VALUE_KEPT : value])),
    };
  };
  const secret = server.oauth?.clientSecret;
  const secretNames = [...Object.values(server.headers ?? {}), ...Object.values(server.env ?? {}), secret].flatMap((value) => secretOf(value) ?? []);
  const { args, ...rest } = server;
  return {
    ...rest,
    ...(editable && args ? { args } : {}),
    ...shown("headers"),
    ...shown("env"),
    ...(!editable && server.url ? { url: endpoint(server.url) } : {}),
    ...(secret && (!editable || isCredential("oauth", "clientSecret", secret)) ? { oauth: { ...server.oauth, clientSecret: MCP_VALUE_KEPT } } : {}),
    summary: serverSummary(editable ? server : rest),
    signIn: signInOf(server),
    ...(editable && secretNames.length > 0 ? { secretNames: [...new Set(secretNames)] } : {}),
  };
}
