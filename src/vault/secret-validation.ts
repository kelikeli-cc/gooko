// Validation rules for secret names, values, and scopes (shared by SecretVault and its callers).
import { clientError } from "../client-errors.ts";
import type { SecretScope } from "../protocol.ts";

/** POSIX env-var identifier: 2–64 chars, letters/digits/underscores, cannot start with a digit. */
export const VALID_SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{1,63}$/;

const RESERVED_ENV_NAMES = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "TMPDIR",
  "PWD",
  "OLDPWD",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "EDITOR",
  "VISUAL",
  "ZDOTDIR",
  "ENV",
  "BASH_ENV",
]);

const RESERVED_ENV_PREFIXES = ["DYLD_", "LD_", "GOOKO_", "PI_"];
const MAX_SECRET_VALUE_BYTES = 64 * 1024;

export function validateSecretName(raw: string): string {
  const name = raw.trim();
  if (!VALID_SECRET_NAME.test(name)) {
    throw clientError(
      "Secret names are 2–64 letters, digits or underscores and cannot start with a digit (e.g. API_KEY)",
      "密钥名须为 2–64 位字母、数字或下划线，且不能以数字开头（例如 API_KEY）",
    );
  }
  const upper = name.toUpperCase();
  // A key of plain objects (the index, the vault file): never a name.
  if (upper === "__PROTO__") throw clientError(`${name} can’t be used as a secret name`, `${name} 不能用作密钥名`);
  if (RESERVED_ENV_NAMES.has(name) || RESERVED_ENV_NAMES.has(upper) || RESERVED_ENV_PREFIXES.some((p) => upper.startsWith(p))) {
    throw clientError(`${name} is a reserved environment variable. Choose another name.`, `密钥名 ${name} 属于系统保留环境变量，请换一个名称`);
  }
  return name;
}

export function validateSecretValue(raw: string): string {
  // Preserve intentional interior spaces/newlines (e.g. PEM keys) while rejecting empty/oversized inputs.
  const trimmedEnds = raw.replace(/^\r?\n+|\r?\n+$/g, "");
  if (!trimmedEnds.trim()) {
    throw clientError("The secret cannot be empty", "密钥内容不能为空");
  }
  if (trimmedEnds.includes("\0")) {
    throw clientError("A secret can’t contain null characters", "密钥内容不能包含空字符（NUL）");
  }
  if (Buffer.byteLength(trimmedEnds, "utf8") > MAX_SECRET_VALUE_BYTES) {
    throw clientError("The secret is too large (64 KB at most)", "密钥内容过大（上限 64 KB）");
  }
  return trimmedEnds;
}

export function normalizeSecretScope(raw: unknown, fallback: SecretScope = "session"): SecretScope {
  return raw === "session" || raw === "hour" || raw === "permanent" ? raw : fallback;
}
