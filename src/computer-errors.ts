// What a cua-driver failure means for the agent: a code, a reason and the next step, from the driver's message.

export interface ClassifiedDriverError {
  readonly code: "CUA_UNAVAILABLE" | "REFUSED" | "DRIVER_ERROR";
  readonly reason?: "app_control_not_allowed" | "screen_locked" | "display_asleep" | "window_gone" | "security_prompt" | "policy" | "driver_error";
  readonly nextStep?: "check_permissions" | "unlock_screen" | "retry" | "rediscover_windows" | "ask_person";
  readonly message: string;
}

/**
 * Recognizes macOS TCC per-app denials (-25211), the lock screen, a sleeping display, closed windows, input that would
 * answer a macOS security prompt, and calls the driver's policy refuses (src/cua-daemon.ts).
 */
export function classifyDriverError(message: string): ClassifiedDriverError {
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
  if (lower.includes("window not found") || lower.includes("window_gone") || lower.includes("no such window")) {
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
