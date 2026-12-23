// A reply its provider refused because the subscription login behind it is over: only a new sign-in helps. A refresh that
// failed for another reason (offline, the proxy, a provider's outage) is not one.

/** What Pi says when it cannot refresh a login, and the OAuth errors that mean the login itself is gone. */
const REFRESH_FAILED = /OAuth refresh failed for /;
const LOGIN_OVER = /\binvalid_grant\b|\brefresh_token_(?:expired|reused|invalidated)\b/;

export const isExpiredSignIn = (error: string | undefined): boolean => error !== undefined && REFRESH_FAILED.test(error) && LOGIN_OVER.test(error);

/** The provider whose expired login ended this stored reply, and when its request began. */
export function expiredSignIn(entry: unknown): { readonly provider: string; readonly at: number } | undefined {
  const { type, message } = (entry ?? {}) as {
    type?: string;
    message?: { role?: string; stopReason?: string; errorMessage?: string; provider?: string; timestamp?: number };
  };
  if (type !== "message" || message?.role !== "assistant" || message.stopReason !== "error" || !message.provider) return undefined;
  return isExpiredSignIn(message.errorMessage) ? { provider: message.provider, at: message.timestamp ?? Date.now() } : undefined;
}
