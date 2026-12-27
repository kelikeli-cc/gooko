// MCP configuration CRUD on one `mcp.json` (the pinned Pi's format) and per-role launch scopes. The file is a Pi agent
// directory's (the one Pi reads) or a layer's source (src/mcp/layers.ts): `place.piDir` is the folder that holds it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import type { AgentSetup } from "../agent/channel.ts";
import { clientError } from "../client-errors.ts";
import type { GookoHome } from "../home.ts";

/** The folder of an `mcp.json`: a Pi agent directory, or a layer's source folder. */
export type McpPlace = Pick<GookoHome, "piDir">;

import { writeFileAtomic } from "../atomic-write.ts";
import type { McpExposure, McpOAuthConfig, McpRoleScope, McpServerConfig, McpTransport } from "../protocol.ts";
import { DEFAULT_MCP_SCOPE } from "../settings.ts";
import type { Kind } from "../store.ts";

export const VALID_SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;
export const VALID_EXPOSURES = new Set<McpExposure>(["deferred", "codemode", "direct", "hidden"]);

export interface RawMcpEntry {
  type?: string;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeout?: number;
  enabled?: boolean;
  exposure?: string;
  description?: string;
  oauth?: McpOAuthConfig;
  toolExposure?: Record<string, McpExposure>;
  [key: string]: unknown;
}

export interface RawMcpFile {
  mcpServers?: Record<string, RawMcpEntry>;
  [key: string]: unknown;
}

export interface SaveMcpInput {
  readonly name: string;
  readonly previousName?: string;
  readonly transport: McpTransport;
  readonly enabled?: boolean;
  readonly exposure?: McpExposure;
  readonly description?: string;
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly timeout?: number;
  readonly oauth?: McpOAuthConfig;
  readonly toolExposure?: Readonly<Record<string, McpExposure>>;
  readonly scopes?: McpRoleScope;
  /** A new server: refused when one of this name is there already, rather than replacing it. */
  readonly create?: boolean;
}

export const mcpConfigPath = (home: McpPlace) => join(home.piDir, "mcp.json");
export const mcpAuthPath = (home: McpPlace) => join(home.piDir, "mcp-auth.json");
export const normalizeNameKey = (name: string) => name.replace(/-/g, "_");

export function readRawMcpFile(home: McpPlace): RawMcpFile {
  const file = mcpConfigPath(home);
  if (!existsSync(file)) return { mcpServers: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as RawMcpFile;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { mcpServers: {} };
    return { ...parsed, mcpServers: parsed.mcpServers && typeof parsed.mcpServers === "object" ? { ...parsed.mcpServers } : {} };
  } catch {
    return { mcpServers: {} };
  }
}

export function writeRawMcpFile(home: McpPlace, data: RawMcpFile): void {
  const file = mcpConfigPath(home);
  writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
}

/**
 * Whether Pi has a sign-in stored for the server of this name at this URL, by the key Pi's credential store gives it:
 * `<namespace>|<parsed URL>`, or the bare URL an older Pi wrote (Pi takes that over on first use). Pi keeps one per name
 * and URL, so a sign-in to an earlier URL under the same name does not count. Only an HTTP server signs in.
 */
export function hasTokenFor(signedIn: ReadonlySet<string>, name: string, url: string | undefined): boolean {
  if (!url || !URL.canParse(url)) return false;
  const at = String(new URL(url));
  return signedIn.has(`${mcpNamespace(name)}|${at}`) || signedIn.has(at);
}

/** The keys of Pi's `mcp-auth.json` that hold tokens (never the tokens): entries without are a sign-in under way. */
export function readOAuthPresence(home: McpPlace): Set<string> {
  const present = new Set<string>();
  const file = mcpAuthPath(home);
  if (!existsSync(file)) return present;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return present;
    for (const [key, val] of Object.entries(parsed)) {
      const tokens = val && typeof val === "object" ? (val as { tokens?: unknown }).tokens : undefined;
      if (tokens && typeof tokens === "object") present.add(key);
    }
  } catch {}
  return present;
}

export function normalizeExposure(raw: unknown): McpExposure {
  if (typeof raw === "string" && VALID_EXPOSURES.has(raw as McpExposure)) return raw as McpExposure;
  return "codemode";
}

export function sanitizeStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || typeof v !== "string") continue;
    out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function sanitizeToolExposure(raw: unknown): Record<string, McpExposure> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, McpExposure> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || typeof v !== "string" || !VALID_EXPOSURES.has(v as McpExposure)) continue;
    out[key] = v as McpExposure;
  }
  return Object.keys(out).length ? out : undefined;
}

export function listMcpServers(home: McpPlace, mcpScopes: Readonly<Record<string, McpRoleScope>>): McpServerConfig[] {
  const file = readRawMcpFile(home);
  const auth = readOAuthPresence(home);
  const entries = file.mcpServers ?? {};
  const out: McpServerConfig[] = [];
  for (const [name, raw] of Object.entries(entries)) {
    if (!raw || typeof raw !== "object") continue;
    const transport: McpTransport = raw.url ? "http" : "stdio";
    out.push({
      name,
      transport,
      enabled: raw.enabled !== false,
      exposure: normalizeExposure(raw.exposure),
      description: typeof raw.description === "string" ? raw.description : "",
      ...(raw.url ? { url: raw.url } : {}),
      ...(raw.headers ? { headers: sanitizeStringRecord(raw.headers) } : {}),
      ...(raw.command ? { command: raw.command } : {}),
      ...(Array.isArray(raw.args) ? { args: raw.args.filter((a): a is string => typeof a === "string") } : {}),
      ...(raw.env ? { env: sanitizeStringRecord(raw.env) } : {}),
      ...(typeof raw.cwd === "string" && raw.cwd.trim() ? { cwd: raw.cwd.trim() } : {}),
      ...(typeof raw.timeout === "number" && raw.timeout > 0 ? { timeout: raw.timeout } : {}),
      ...(raw.oauth && typeof raw.oauth === "object" ? { oauth: raw.oauth } : {}),
      ...(raw.toolExposure ? { toolExposure: sanitizeToolExposure(raw.toolExposure) } : {}),
      scopes: mcpScopes[name] ?? DEFAULT_MCP_SCOPE,
      hasOAuthToken: hasTokenFor(auth, name, typeof raw.url === "string" ? raw.url : undefined),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What `mcp.json` holds after this save, or why it cannot be saved; nothing is written. `before`: the entry it replaces
 * when that is not in this file (a server moved from the other layer).
 */
export function mcpFileWith(home: McpPlace, input: SaveMcpInput, before?: RawMcpEntry): { readonly name: string; readonly file: RawMcpFile } {
  const name = input.name.trim();
  if (!VALID_SERVER_NAME.test(name)) {
    throw clientError(
      "Integration names use letters, digits, underscores, and hyphens (1–64 characters)",
      "集成名称只能包含字母、数字、下划线和连字符（1–64 位）",
    );
  }
  const exposure = input.exposure ?? "codemode";
  if (!VALID_EXPOSURES.has(exposure)) throw clientError(`Invalid loading mode: ${String(exposure)}`, `无效的加载方式：${String(exposure)}`, "invalid_params");

  const raw = readRawMcpFile(home);
  const servers = raw.mcpServers ?? {};
  const previous = input.previousName?.trim();
  if (((previous && previous !== name) || input.create || before) && Object.hasOwn(servers, name)) {
    throw clientError(`Integration “${name}” already exists`, `集成「${name}」已存在`, "conflict");
  }
  for (const existingName of Object.keys(servers)) {
    if (existingName === name || (previous && existingName === previous)) continue;
    if (normalizeNameKey(existingName) === normalizeNameKey(name)) {
      throw clientError(
        `Integration name “${name}” clashes with “${existingName}” (- and _ count as the same)`,
        `集成名称「${name}」与已有集成「${existingName}」冲突（- 和 _ 视为同名）`,
      );
    }
  }

  const nextEntry: RawMcpEntry = {
    enabled: input.enabled ?? true,
    exposure,
  };
  // Fields the app has no form for, set by hand in mcp.json: an edit keeps them.
  const replaced = before ?? servers[previous || name];
  if (replaced?.protocol !== undefined) nextEntry.protocol = replaced.protocol;
  const desc = (input.description ?? "").trim().slice(0, 240);
  if (desc) nextEntry.description = desc;

  if (input.transport === "http") {
    const url = input.url?.trim();
    if (!url) throw clientError("Enter the remote MCP address (URL)", "请填写远程 MCP 地址（URL）");
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw clientError(`Invalid URL: ${url}`, `无效的 URL：${url}`, "invalid_params");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw clientError("A remote MCP address must start with https:// or http://", "远程 MCP 地址必须以 https:// 或 http:// 开头");
    }
    nextEntry.url = url;
    const headers = sanitizeStringRecord(input.headers);
    if (headers) nextEntry.headers = headers;
    if (input.oauth && Object.keys(input.oauth).length > 0) nextEntry.oauth = input.oauth;
    // A provider token goes to `url`: it stays only while the URL does.
    if (replaced?.url === url && replaced.auth !== undefined) nextEntry.auth = replaced.auth;
  } else {
    const command = input.command?.trim();
    if (!command) throw clientError("Enter the command that starts it (npx, uvx or a path to a program)", "请填写启动命令（如 npx、uvx 或可执行文件路径）");
    nextEntry.command = command;
    const args = (input.args ?? []).map((a) => String(a)).filter((a) => a.length > 0);
    if (args.length > 0) nextEntry.args = args;
    const env = sanitizeStringRecord(input.env);
    if (env) nextEntry.env = env;
    if (input.cwd?.trim()) nextEntry.cwd = input.cwd.trim();
  }

  if (typeof input.timeout === "number" && Number.isFinite(input.timeout) && input.timeout > 0) nextEntry.timeout = Math.round(input.timeout);
  else if (replaced?.timeout !== undefined) nextEntry.timeout = replaced.timeout;
  const toolExposure = sanitizeToolExposure(input.toolExposure);
  if (toolExposure) nextEntry.toolExposure = toolExposure;

  if (previous && previous !== name) delete servers[previous];
  servers[name] = nextEntry;
  return { name, file: { ...raw, mcpServers: servers } };
}

export function saveMcpServer(home: McpPlace, input: SaveMcpInput, before?: RawMcpEntry): McpServerConfig {
  const { name, file } = mcpFileWith(home, input, before);
  writeRawMcpFile(home, file);
  return listMcpServers(home, input.scopes ? { [name]: input.scopes } : {}).find((s) => s.name === name)!;
}

export function deleteMcpServer(home: McpPlace, name: string): boolean {
  const raw = readRawMcpFile(home);
  const servers = raw.mcpServers ?? {};
  if (!Object.hasOwn(servers, name)) return false;
  delete servers[name];
  writeRawMcpFile(home, { ...raw, mcpServers: servers });
  return true;
}

export function toggleMcpServer(home: McpPlace, name: string, enabled: boolean): boolean {
  if (!VALID_SERVER_NAME.test(name)) return false;
  const raw = readRawMcpFile(home);
  const servers = raw.mcpServers ?? {};
  if (!Object.hasOwn(servers, name)) return false;
  const entry = servers[name];
  if (!entry) return false;
  servers[name] = { ...entry, enabled };
  writeRawMcpFile(home, { ...raw, mcpServers: servers });
  return true;
}

/** What a conversation of this kind gets of the MCP servers, by the scopes set for each. */
export function mcpSetup(home: McpPlace, kind: Kind, mcpScopes: Readonly<Record<string, McpRoleScope>>): Pick<AgentSetup, "mcp" | "withoutTools"> {
  const enabled = listMcpServers(home, mcpScopes).filter((s) => s.enabled);
  if (enabled.length === 0) return {};
  const excluded: string[] = [];
  let allowedCount = 0;
  for (const server of enabled) {
    const scope = server.scopes;
    const allowed = kind === "main" || kind === "assistant" ? scope.main : kind === "session" ? scope.session : scope.run;
    if (allowed) allowedCount += 1;
    else excluded.push(`${mcpNamespace(server.name)}__*`);
  }
  if (allowedCount === 0) return { mcp: false };
  return excluded.length === 0 ? {} : { withoutTools: excluded };
}
