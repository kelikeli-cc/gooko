// What a cua-driver failure means for the agent: a code, a reason and the next step, from the driver's answer.

export interface ClassifiedDriverError {
  readonly code: "CUA_UNAVAILABLE" | "REFUSED" | "DRIVER_ERROR";
  readonly reason?: "app_control_not_allowed" | "screen_locked" | "display_asleep" | "window_gone" | "security_prompt" | "policy" | "driver_error";
  readonly nextStep?: "check_permissions" | "unlock_screen" | "retry" | "rediscover_windows" | "ask_person";
  readonly message: string;
}

/** What a driver call's answer says about failure, read the same way for the browser and the computer. */
export interface DriverOutcome {
  readonly failed: boolean;
  /** The driver said no before it did anything (a refusal): the call can be made again without doing it twice. */
  readonly refused: boolean;
  /** The driver's own code (`browser_binding_stale`, `stale_element_token`, `tool_invocation_failed`, …). */
  readonly code?: string;
  /** Its `Next:` hint: what to do about it. */
  readonly hint?: string;
  readonly nextCall?: unknown;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/**
 * Reads a driver answer: its structured content first (`refusal.code`, `error.code`, a top-level `code`,
 * `status: "refused"`, `effect: "refused"`), then a `refused (<code>): …` text. A browser refusal comes without
 * `isError`; a computer tool's comes with it, its code in `refusal.code` or `code`, and no `refused (` prefix.
 */
export function readDriverOutcome(resp: { readonly isError?: boolean; readonly structuredContent?: unknown }, message: string): DriverOutcome {
  const sc = record(resp.structuredContent);
  const refusal = record(sc?.refusal);
  const error = record(sc?.error);
  const prefixed = /^refused \(([A-Za-z0-9_.-]+)\)/.exec(message);
  const refused = sc?.status === "refused" || sc?.effect === "refused" || prefixed !== null;
  const failed = resp.isError === true || refused;
  if (!failed) return { failed: false, refused: false };
  const code = text(refusal?.code) ?? text(error?.code) ?? text(sc?.code) ?? prefixed?.[1];
  const hint = text(sc?.hint) ?? text(error?.hint) ?? /(?:^|\n)Next: ([^\n]+)/.exec(message)?.[1];
  const nextCall = sc?.next_call ?? record(refusal?.detail)?.next_call;
  return { failed, refused, ...(code ? { code } : {}), ...(hint ? { hint } : {}), ...(nextCall ? { nextCall } : {}) };
}

/** Driver codes that say what happened, ahead of what its message reads like. */
const BY_CODE: Readonly<Record<string, Omit<ClassifiedDriverError, "message">>> = {
  permission_required: { code: "CUA_UNAVAILABLE", reason: "app_control_not_allowed", nextStep: "check_permissions" },
  os_permission_prompt_requires_trusted_host: { code: "CUA_UNAVAILABLE", reason: "app_control_not_allowed", nextStep: "check_permissions" },
  screen_locked: { code: "CUA_UNAVAILABLE", reason: "screen_locked", nextStep: "unlock_screen" },
  display_asleep: { code: "CUA_UNAVAILABLE", reason: "display_asleep", nextStep: "retry" },
  stale_target: { code: "CUA_UNAVAILABLE", reason: "window_gone", nextStep: "rediscover_windows" },
  target_changed: { code: "CUA_UNAVAILABLE", reason: "window_gone", nextStep: "rediscover_windows" },
  security_prompt_protected: { code: "REFUSED", reason: "security_prompt", nextStep: "ask_person" },
};

/**
 * Recognizes macOS TCC per-app denials (-25211), the lock screen, a sleeping display, closed windows, input that would
 * answer a macOS security prompt, and calls the driver's policy refuses (src/cua-daemon.ts): by the driver's code
 * where it gives one, else by its message.
 */
export function classifyDriverError(message: string, driverCode?: string): ClassifiedDriverError {
  const known = driverCode ? BY_CODE[driverCode] : undefined;
  if (known) return { ...known, message };
  const lower = message.toLowerCase();
  if (lower.includes("-25211") || lower.includes("kaxerrorapidisabled") || lower.includes("accessibility permission") || lower.includes("not trusted")) {
    return { code: "CUA_UNAVAILABLE", reason: "app_control_not_allowed", nextStep: "check_permissions", message };
  }
  if (lower.includes("screen_locked") || lower.includes("screen is locked") || lower.includes("session locked")) {
    return { code: "CUA_UNAVAILABLE", reason: "screen_locked", nextStep: "unlock_screen", message };
  }
  if (lower.includes("display_asleep")) {
    return { code: "CUA_UNAVAILABLE", reason: "display_asleep", nextStep: "retry", message };
  }
  // "Window target pid …, window_id … is stale or no longer running; refresh list_windows." (code tool_invocation_failed)
  if (
    lower.includes("window not found") ||
    lower.includes("window_gone") ||
    lower.includes("no such window") ||
    (lower.includes("window") && lower.includes("no longer running"))
  ) {
    return { code: "CUA_UNAVAILABLE", reason: "window_gone", nextStep: "rediscover_windows", message };
  }
  if (lower.includes("security_prompt_protected")) {
    return { code: "REFUSED", reason: "security_prompt", nextStep: "ask_person", message };
  }
  if (/\b(user|managed) policy\b|bounded_resource_outside_manifest/.test(lower)) {
    return { code: "REFUSED", reason: "policy", message };
  }
  return { code: "DRIVER_ERROR", reason: "driver_error", message };
}
