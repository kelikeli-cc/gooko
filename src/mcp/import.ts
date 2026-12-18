// MCP import: pasted JSON, and discovery of other tools' configs (JSON files and Codex TOML). What it finds is
// previewed without credentials, and saved with each credential sealed in the person's vault (never in `mcp.json`).

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { ClientError, type ClientLanguage, clientError, pick } from "../client-errors.ts";
import type { Project } from "../projects.ts";
import type { DiscoveredMcpServer, McpExposure, McpImportPreview, McpOAuthConfig, McpServerConfig } from "../protocol.ts";
import { SECRET_LIKE } from "../shared/memory-notes.ts";
import type { SecretVault } from "../vault/secrets.ts";
import { endpoint, SENSITIVE_KEY, secretCommand } from "./agent.ts";
import {
  listMcpServers,
  type McpPlace,
  normalizeNameKey,
  type SaveMcpInput,
  sanitizeStringRecord,
  sanitizeToolExposure,
  saveMcpServer,
  VALID_EXPOSURES,
} from "./config.ts";

function slugServerName(raw: string, fallback = "mcp-server"): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 48);
  return cleaned || fallback;
}

/** Parses Codex `[mcp_servers.<name>]` TOML sections (including multiline arrays, inline tables, and dotted keys). */
export function parseCodexTomlMcp(toml: string): SaveMcpInput[] {
  const parsed = parseToml(toml);
  const servers = parsed.mcp_servers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) return [];

  const out: SaveMcpInput[] = [];
  for (const [rawName, rawEntry] of Object.entries(servers)) {
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
    const entry = rawEntry as Record<string, unknown>;
    const name = slugServerName(rawName);
    const enabled = entry.enabled !== false;
    const url = typeof entry.url === "string" ? entry.url.trim() : "";
    const command = typeof entry.command === "string" ? entry.command.trim() : "";
    if (url) {
      const headers = { ...(sanitizeStringRecord(entry.http_headers) ?? {}) };
      if (typeof entry.bearer_token_env_var === "string" && entry.bearer_token_env_var.trim()) {
        headers.Authorization = `Bearer \${${entry.bearer_token_env_var.trim()}}`;
      }
      out.push({
        name,
        transport: "http",
        url,
        ...(Object.keys(headers).length ? { headers } : {}),
        enabled,
        exposure: "codemode",
      });
    } else if (command) {
      const args = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === "string") : [];
      const env = sanitizeStringRecord(entry.env);
      const cwd = typeof entry.cwd === "string" && entry.cwd.trim() ? entry.cwd.trim() : undefined;
      out.push({
        name,
        transport: "stdio",
        command,
        ...(args.length ? { args } : {}),
        ...(env ? { env } : {}),
        ...(cwd ? { cwd } : {}),
        enabled,
        exposure: "codemode",
      });
    }
  }
  return out;
}

function entryFromJsonObject(name: string, obj: Record<string, unknown>): SaveMcpInput {
  if (obj.type === "sse") {
    throw clientError(
      `“${name}” uses the legacy SSE transport, which Gooko doesn’t support. Switch it to Streamable HTTP (try changing /sse to /mcp) or a local command.`,
      `「${name}」使用旧版 SSE 传输，Gooko 暂不支持，请改用 Streamable HTTP（可尝试将 /sse 改为 /mcp）或本地命令`,
    );
  }
  const baseExposure = typeof obj.exposure === "string" && VALID_EXPOSURES.has(obj.exposure as McpExposure) ? (obj.exposure as McpExposure) : "codemode";
  const description = typeof obj.description === "string" ? obj.description : "";
  const enabled = obj.enabled !== false;
  // Convert pi-mcp-adapter's includeTools / excludeTools into Pi's exposure + toolExposure.
  const includeTools = Array.isArray(obj.includeTools) ? obj.includeTools.filter((t): t is string => typeof t === "string" && t.trim().length > 0) : [];
  const excludeTools = Array.isArray(obj.excludeTools) ? obj.excludeTools.filter((t): t is string => typeof t === "string" && t.trim().length > 0) : [];
  let exposure: McpExposure = baseExposure;
  let toolExposure: Record<string, McpExposure> | undefined = sanitizeToolExposure(obj.toolExposure);
  if (includeTools.length > 0) {
    exposure = "hidden";
    toolExposure = { ...toolExposure };
    for (const tool of includeTools) toolExposure[tool] = baseExposure === "hidden" ? "codemode" : baseExposure;
  } else if (excludeTools.length > 0) {
    toolExposure = { ...toolExposure };
    for (const tool of excludeTools) toolExposure[tool] = "hidden";
  }
  if (typeof obj.url === "string" && obj.url.trim()) {
    const headers = { ...(sanitizeStringRecord(obj.headers) ?? {}) };
    if (typeof obj.bearerToken === "string" && obj.bearerToken.trim() && !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) {
      const bt = obj.bearerToken.trim();
      headers.Authorization = bt.startsWith("!") ? `!t=$(${bt.slice(1)}) && [ -n "$t" ] && printf 'Bearer %s' "$t"` : `Bearer ${bt}`;
    }
    return {
      name: slugServerName(name),
      transport: "http",
      url: obj.url.trim(),
      ...(Object.keys(headers).length ? { headers } : {}),
      description,
      enabled,
      exposure,
      ...(toolExposure ? { toolExposure } : {}),
      ...(obj.oauth && typeof obj.oauth === "object" ? { oauth: obj.oauth as McpOAuthConfig } : {}),
    };
  }
  // Handle OpenCode array `command` or standard `command` + `args`.
  let command = typeof obj.command === "string" ? obj.command.trim() : "";
  let args = Array.isArray(obj.args) ? obj.args.filter((a): a is string => typeof a === "string") : [];
  if (Array.isArray(obj.command)) {
    const list = obj.command.filter((a): a is string => typeof a === "string");
    command = list[0] ?? "";
    args = list.slice(1);
  }
  if (!command) throw clientError(`“${name}” has no URL or command`, `「${name}」缺少 url 或 command 字段`);
  const env = sanitizeStringRecord(obj.env ?? obj.environment);
  return {
    name: slugServerName(name),
    transport: "stdio",
    command,
    ...(args.length ? { args } : {}),
    ...(env ? { env } : {}),
    ...(typeof obj.cwd === "string" && obj.cwd.trim() ? { cwd: obj.cwd.trim() } : {}),
    description,
    enabled,
    exposure,
    ...(toolExposure ? { toolExposure } : {}),
  };
}

/**
 * Parses pasted MCP configuration: a JSON object with `mcpServers` (Claude Desktop, Claude Code, Cursor) or `servers`
 * (VS Code), the shapes Pi's docs move from another client.
 */
export function parseMcpImport(rawText: string): SaveMcpInput[] {
  const text = rawText.trim();
  if (!text) throw clientError("Paste an MCP configuration in JSON", "请粘贴 JSON 格式的 MCP 配置");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw clientError("Invalid JSON; check the brackets and commas", "JSON 格式无效，请检查括号与逗号");
  }
  const object = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  const isBag = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const bag = isBag(object.mcpServers) ? object.mcpServers : isBag(object.servers) ? object.servers : undefined;
  if (!bag) throw clientError("Unrecognized JSON: it needs an mcpServers or servers object", "未识别的 JSON 结构：需要包含 mcpServers 或 servers 对象");
  const entries = Object.entries(bag);
  if (entries.length === 0) throw clientError("The configuration has no MCP servers", "配置里没有 MCP 服务条目");
  return entries.map(([name, val]) => {
    if (!isBag(val)) throw clientError(`Entry “${name}” is invalid`, `条目「${name}」格式无效`);
    return entryFromJsonObject(name, val);
  });
}

/** Where an import saves the credentials it finds: the importing person's vault. */
export type ImportVault = Pick<SecretVault, "hasPermanent" | "savePermanent">;

/** A value Pi reads itself when it connects (`!command`, or `${VAR}` behind at most an auth scheme): kept as it is. */
const REFERENCE = /^(?:(?:Bearer|Basic|Token)\s+)?(?:\$\{[A-Za-z_][A-Za-z0-9_]*\})+$/i;
const AUTH_SCHEME = /^(Bearer|Basic|Token)\s+(\S.*)$/i;
const MASK = "…";

/**
 * Whether an imported value is a credential, sealed in the person's vault and never written to `mcp.json`: every
 * header value and an OAuth client secret, and an env value whose name says it holds one (the rule an assistant's
 * save refuses plain text by, src/mcp/agent.ts) or that looks like a key (`SECRET_LIKE`). Empty values and references
 * Pi resolves itself are not.
 */
function isCredential(field: "headers" | "env" | "oauth", key: string, value: string): boolean {
  const text = value.trim();
  if (!text || text.startsWith("!") || REFERENCE.test(text)) return false;
  return field !== "env" || SENSITIVE_KEY.test(key) || SECRET_LIKE.some((pattern) => pattern.test(text));
}

const credentialKeys = (field: "headers" | "env", record: Readonly<Record<string, string>> | undefined) =>
  Object.entries(record ?? {})
    .filter(([key, value]) => isCredential(field, key, value))
    .map(([key]) => key);

/** Arguments as they may be shown: a value after a credential-named flag, or one that looks like a key, masked. */
function maskedArgs(args: readonly string[]): string[] {
  return args.map((arg, i) => {
    const assigned = /^(-{0,2}[A-Za-z0-9_-]+)=(.+)$/.exec(arg);
    if (assigned && SENSITIVE_KEY.test(assigned[1]!)) return `${assigned[1]}=${MASK}`;
    const previous = args[i - 1];
    if (previous?.startsWith("-") && !previous.includes("=") && !arg.startsWith("-") && SENSITIVE_KEY.test(previous)) return MASK;
    return SECRET_LIKE.some((pattern) => pattern.test(arg)) ? MASK : arg;
  });
}

/** What the app is shown of a server an import would add (src/protocol.ts McpImportPreview). */
function previewOf(entry: SaveMcpInput): McpImportPreview {
  return {
    name: entry.name,
    transport: entry.transport,
    summary: entry.transport === "http" ? (endpoint(entry.url) ?? "") : [entry.command ?? "", ...maskedArgs(entry.args ?? [])].join(" "),
    envKeys: Object.keys(entry.env ?? {}),
    headerKeys: Object.keys(entry.headers ?? {}),
    secretKeys: [
      ...credentialKeys("headers", entry.headers),
      ...credentialKeys("env", entry.env),
      ...(entry.oauth?.clientSecret && isCredential("oauth", "clientSecret", entry.oauth.clientSecret) ? ["clientSecret"] : []),
    ],
  };
}

/** Pasted JSON as the app previews it before the import. */
export function previewMcpImport(text: string): McpImportPreview[] {
  return parseMcpImport(text).map(previewOf);
}

/**
 * The entry with each credential sealed in the person's vault under a name of its own (`MCP_<SERVER>_<KEY>`, a
 * number added when the name is taken: a saved secret is never overwritten) and replaced by the `secret-get`
 * reference the assistant's save writes too. An auth scheme stays out of the secret, as its prefix. Throws, having
 * written nothing to `mcp.json`, when the vault cannot take them.
 */
function sealCredentials(entry: SaveMcpInput, userId: string, vault: ImportVault): SaveMcpInput {
  const used = new Set<string>();
  const seal = (key: string, value: string): string => {
    const base = `MCP_${entry.name}_${key}`
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/_+$/, "")
      .slice(0, 60);
    let name = base;
    for (let n = 2; used.has(name) || vault.hasPermanent(name); n += 1) name = `${base}_${n}`;
    used.add(name);
    const scheme = AUTH_SCHEME.exec(value.trim());
    vault.savePermanent({ name, value: scheme ? scheme[2]! : value, label: `MCP ${entry.name}: ${key}`.slice(0, 80) });
    return secretCommand(userId, { secret: name, ...(scheme ? { prefix: `${scheme[1]} ` } : {}) });
  };
  const sealed = (field: "headers" | "env", record: Readonly<Record<string, string>> | undefined) =>
    record && Object.fromEntries(Object.entries(record).map(([key, value]) => [key, isCredential(field, key, value) ? seal(key, value) : value]));
  try {
    const clientSecret = entry.oauth?.clientSecret;
    return {
      ...entry,
      ...(entry.headers ? { headers: sealed("headers", entry.headers) } : {}),
      ...(entry.env ? { env: sealed("env", entry.env) } : {}),
      ...(entry.oauth && clientSecret && isCredential("oauth", "clientSecret", clientSecret)
        ? { oauth: { ...entry.oauth, clientSecret: seal("clientSecret", clientSecret) } }
        : {}),
    };
  } catch (error) {
    const why = error instanceof ClientError ? error.text : { en: error instanceof Error ? error.message : String(error), zh: "" };
    throw clientError(
      `“${entry.name}” was not imported: its credentials could not be saved as secrets (${why.en})`,
      `「${entry.name}」没有导入：它的凭据无法存为密钥（${why.zh || why.en}）`,
    );
  }
}

/** Saves imported servers into `place`, each credential sealed in `vault` first (exposure as given, else "codemode"). */
function saveImported(place: McpPlace, entries: readonly SaveMcpInput[], userId: string, vault: ImportVault): McpServerConfig[] {
  return entries.map((entry) => saveMcpServer(place, { ...sealCredentials(entry, userId, vault), exposure: entry.exposure ?? "codemode" }));
}

/** Imports pasted JSON (`parseMcpImport`) into `place`; credentials go to the person's vault. */
export function importPastedMcpServers(place: McpPlace, text: string, userId: string, vault: ImportVault): McpServerConfig[] {
  return saveImported(place, parseMcpImport(text), userId, vault);
}

interface InternalCandidate {
  readonly meta: DiscoveredMcpServer;
  readonly entry?: SaveMcpInput;
}

/**
 * `hostConfigs`: also the files of the host's own account (Claude Code, Claude Desktop, Cursor, Codex), which hold its
 * owner's tokens: only for the owner, since every person's Gooko runs under that account (docs/multi-user.md).
 */
function collectExternalCandidates(home: McpPlace, projects: readonly Project[], hostConfigs: boolean, language?: ClientLanguage): InternalCandidate[] {
  const existingNames = new Set(listMcpServers(home, {}).map((s) => normalizeNameKey(s.name)));
  const h = homedir();
  const out: InternalCandidate[] = [];
  const candidate = (id: string, source: string, sourcePath: string, entry: SaveMcpInput): InternalCandidate => ({
    meta: { id, source, sourcePath, ...previewOf(entry), alreadyConfigured: existingNames.has(normalizeNameKey(entry.name)) },
    entry,
  });

  const addJsonSource = (source: string, path: string) => {
    if (!existsSync(path)) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    } catch {
      return;
    }
    const bags: { label: string; map: Record<string, unknown> }[] = [];
    if (parsed.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers)) {
      bags.push({ label: source, map: parsed.mcpServers as Record<string, unknown> });
    }
    if (parsed.projects && typeof parsed.projects === "object" && !Array.isArray(parsed.projects)) {
      for (const [projPath, projVal] of Object.entries(parsed.projects as Record<string, unknown>)) {
        const sub = (projVal as { mcpServers?: unknown } | undefined)?.mcpServers;
        if (sub && typeof sub === "object" && !Array.isArray(sub)) {
          bags.push({ label: `${source} (${projPath.split("/").pop() ?? projPath})`, map: sub as Record<string, unknown> });
        }
      }
    }
    for (const bag of bags) {
      for (const [rawName, val] of Object.entries(bag.map)) {
        if (!val || typeof val !== "object" || Array.isArray(val)) continue;
        const obj = val as Record<string, unknown>;
        const name = slugServerName(rawName);
        const id = `${bag.label}:${path}:${rawName}`;
        if (obj.type === "sse") {
          out.push({
            meta: {
              id,
              source: bag.label,
              sourcePath: path,
              name,
              transport: "sse",
              summary: typeof obj.url === "string" ? (endpoint(obj.url) ?? "") : "SSE",
              envKeys: Object.keys(sanitizeStringRecord(obj.env ?? obj.environment) ?? {}),
              headerKeys: Object.keys(sanitizeStringRecord(obj.headers) ?? {}),
              secretKeys: [],
              unsupported: pick(
                {
                  en: "Gooko doesn’t support the legacy SSE transport. Change it to Streamable HTTP (/mcp) manually.",
                  zh: "Gooko 不支持旧版 SSE 传输，请手动改为 Streamable HTTP（/mcp）",
                },
                language,
              ),
              alreadyConfigured: existingNames.has(normalizeNameKey(name)),
            },
          });
          continue;
        }
        try {
          out.push(candidate(id, bag.label, path, entryFromJsonObject(rawName, obj)));
        } catch {
          // Skip malformed entries silently during discovery.
        }
      }
    }
  };

  // Never ~/.pi/agent: that is the owner's own Pi (scripts/guard.mjs).
  if (hostConfigs) {
    addJsonSource("Claude Code", join(h, ".claude.json"));
    addJsonSource("Claude Desktop", join(h, "Library", "Application Support", "Claude", "claude_desktop_config.json"));
    addJsonSource("Cursor", join(h, ".cursor", "mcp.json"));
  }
  for (const project of projects) {
    for (const folder of project.folders) {
      addJsonSource(project.folders.length > 1 ? `${project.title} (${folder.name})` : project.title, join(folder.path, ".mcp.json"));
    }
  }

  const codexToml = join(h, ".codex", "config.toml");
  if (hostConfigs && existsSync(codexToml)) {
    try {
      for (const entry of parseCodexTomlMcp(readFileSync(codexToml, "utf8"))) {
        out.push(candidate(`Codex:${codexToml}:${entry.name}`, "Codex", codexToml, entry));
      }
    } catch {}
  }

  return out;
}

/**
 * Discovers MCP configs (never their secret values) in `projects` (the caller's own) and, with `hostConfigs`, in
 * Claude Code, Claude Desktop, Cursor and Codex on this Mac.
 */
export function discoverExternalMcpServers(
  home: McpPlace,
  projects: readonly Project[],
  hostConfigs: boolean,
  language?: ClientLanguage,
): DiscoveredMcpServer[] {
  return collectExternalCandidates(home, projects, hostConfigs, language).map((c) => c.meta);
}

/** Imports selected discovered candidates into `home` (exposure: "codemode"); credentials go to the person's vault. */
export function importDiscoveredMcpServers(
  home: McpPlace,
  projects: readonly Project[],
  hostConfigs: boolean,
  ids: readonly string[],
  userId: string,
  vault: ImportVault,
): McpServerConfig[] {
  const candidates = new Map(collectExternalCandidates(home, projects, hostConfigs).map((c) => [c.meta.id, c]));
  const entries = ids.flatMap((id) => {
    const entry = candidates.get(id)?.entry;
    return entry ? [{ ...entry, exposure: "codemode" as const }] : [];
  });
  return saveImported(home, entries, userId, vault);
}
