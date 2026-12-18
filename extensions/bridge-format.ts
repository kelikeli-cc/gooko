// Serialization, size guarding, and error-status tracking for Gooko bridge tool results.

export const MAX_BRIDGE_JSON_CHARS = 32_000;

const failedBridgeDetails = new WeakSet<object>();

/** True when a Gooko bridge tool payload represents a tool failure rather than a normal result. */
export function isBridgeErrorValue(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as { ok?: unknown; error?: unknown };
  if (obj.ok === false) return true;
  return obj.ok !== true && typeof obj.error === "string" && obj.error.trim().length > 0;
}

/** True when `details` came from a failed Gooko bridge tool result in this process. */
export function isFailedBridgeDetails(details: unknown): boolean {
  return Boolean(details && typeof details === "object" && failedBridgeDetails.has(details));
}

/** Compact JSON serialization with a hard character cap so oversized tool payloads cannot flood context. */
export function serializeBridgeJson(value: unknown, maxChars = MAX_BRIDGE_JSON_CHARS): string {
  const normalized = value ?? { error: "no Gooko host" };
  let text: string;
  try {
    text = JSON.stringify(normalized);
  } catch {
    text = String(normalized);
  }
  if (text.length <= maxChars) return text;
  const omitted = text.length - maxChars;
  return `${text.slice(0, maxChars)}\n… (truncated ${omitted} chars; narrow your query or pass specific tool names/filters)`;
}

/** Builds a standard text tool result and marks failed bridge payloads so `tool_result` sets `isError: true`. */
export function formatBridgeJson(value: unknown, maxChars = MAX_BRIDGE_JSON_CHARS): { content: { type: "text"; text: string }[]; details: unknown } {
  const details = value ?? { error: "no Gooko host" };
  if (isBridgeErrorValue(details) && typeof details === "object" && details !== null) {
    failedBridgeDetails.add(details);
  }
  return { content: [{ type: "text", text: serializeBridgeJson(details, maxChars) }], details };
}

/** Marks a media tool result's details object if it represents a bridge error. */
export function markBridgeDetails(value: unknown): unknown {
  const details = value ?? { error: "no Gooko host" };
  if (isBridgeErrorValue(details) && typeof details === "object" && details !== null) {
    failedBridgeDetails.add(details);
  }
  return details;
}
