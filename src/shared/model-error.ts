// Classifies raw provider error strings (e.g. `429 {"type":"error",...}`) into a language-neutral `ModelErrorKind`
// plus extracted provider message and bounded raw details, shared by server projection and tests.

import type { ModelErrorKind } from "../protocol.ts";
import { safeSlice } from "./message-format.ts";

export interface ClassifiedModelError {
  readonly kind?: ModelErrorKind;
  /** The provider's own message, extracted out of its JSON payload when present. */
  readonly message: string;
  /** Bounded raw string as reported by the provider, for expandable details. */
  readonly raw: string;
}

interface ErrorBody {
  readonly type?: unknown;
  readonly code?: unknown;
  readonly message?: unknown;
  readonly error?: unknown;
}

const MAX_ERROR_MESSAGE_CHARS = 1024;
const MAX_ERROR_RAW_CHARS = 4096;

function bodyOf(text: string): { type?: string; message?: string } {
  const start = text.indexOf("{");
  if (start < 0) return {};
  try {
    const parsed = JSON.parse(text.slice(start)) as ErrorBody;
    const inner = (parsed.error && typeof parsed.error === "object" ? parsed.error : parsed) as ErrorBody;
    const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
    return {
      type: str(inner.type) ?? str(inner.code) ?? str(parsed.type),
      message: str(inner.message) ?? str(parsed.message) ?? str(parsed.error),
    };
  } catch {
    return {};
  }
}

const RULES: readonly [ModelErrorKind, (status: number | undefined, text: string) => boolean][] = [
  // A quota per minute is a rate limit; one that ran out is the account's.
  ["quota", (_, text) => /insufficient_quota|credit balance|billing|exceeded your current quota/i.test(text) && !/per.?minute|per.?day/i.test(text)],
  ["context_length", (_, text) => /context_length_exceeded|prompt is too long|maximum context|context window|too many tokens|exceeds the context/i.test(text)],
  ["rate_limit", (status, text) => status === 429 || /rate_limit|rate limit|too many requests/i.test(text)],
  ["overloaded", (status, text) => status === 529 || status === 503 || /overloaded/i.test(text)],
  [
    "auth",
    (status, text) =>
      status === 401 ||
      status === 403 ||
      // A subscription sign-in whose token can no longer be refreshed says so in Pi's own words.
      /authentication_error|permission_error|invalid.{0,12}api.?key|unauthorized|no api key|token.{0,20}expired|token refresh (failed|unauthorized|error)/i.test(
        text,
      ),
  ],
  ["timeout", (status, text) => status === 408 || status === 504 || /timed? ?out|timeout|ETIMEDOUT/i.test(text)],
  ["network", (_, text) => /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|network error|connection error|^terminated$/i.test(text)],
  ["server", (status, text) => (status !== undefined && status >= 500) || /api_error|internal server error/i.test(text)],
  ["rejected", (status, text) => status === 400 || status === 404 || status === 422 || /invalid_request_error/i.test(text)],
];

function capText(text: string, max: number): string {
  return text.length > max ? `${safeSlice(text, 0, max - 1)}…` : text;
}

export function readModelError(raw: string): ClassifiedModelError {
  const text = raw.trim();
  const statusMatch = /^(\d{3})\b/.exec(text);
  const status = statusMatch ? Number(statusMatch[1]) : undefined;
  const body = bodyOf(text);
  const rawMessage = body.message ?? (statusMatch ? text.slice(statusMatch[0].length).trim() || text : text);
  const haystack = [body.type, body.message, text].filter(Boolean).join(" ");
  const kind = RULES.find(([, matches]) => matches(status, haystack))?.[0];
  return {
    ...(kind ? { kind } : {}),
    message: capText(rawMessage, MAX_ERROR_MESSAGE_CHARS),
    raw: capText(text, MAX_ERROR_RAW_CHARS),
  };
}
