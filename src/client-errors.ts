// Errors a person reads in the app carry English and Simplified Chinese; the server answers in the language the client
// asked for (`language` in hello, commands and requests). The English is the error's message, so the model and the
// logs read English. Anything else thrown (Git, the OS, a provider) passes through as it is.

import { type ClientLanguage, clientLanguage, isLocalText, type LocalText, localizer, pick } from "./local-text.ts";
import type { ErrorCode, WireError } from "./shared/error-codes.ts";

export { type ClientLanguage, clientLanguage, isLocalText, type LocalText, localizer, pick };

export class ClientError extends Error {
  readonly text: LocalText;
  readonly code: ErrorCode;
  constructor(en: string, zh: string, code: ErrorCode = "failed") {
    super(en);
    this.name = "ClientError";
    this.text = { en, zh };
    this.code = code;
  }
}

/** An error to show a person: English, then Simplified Chinese; the code where an app or a person acts on it. */
export const clientError = (en: string, zh: string, code?: ErrorCode): ClientError => new ClientError(en, zh, code);

/** A request that is wrong in itself: a mistake in an app, not something a person did, so English does for both. */
export const invalidParams = (message: string): ClientError => new ClientError(message, message, "invalid_params");

const NO_SIGN_IN: LocalText = {
  en: "No account is connected for this model. Connect one on the computer in Settings → Models & providers, or switch models.",
  zh: "当前模型还没连接账号。在电脑的「设置 → 模型与服务商」里连接，或换个模型",
};

/** Accounts are the owner's to connect. */
const NO_SIGN_IN_MEMBER: LocalText = {
  en: "No account is connected for this model. Ask your admin to connect one, or switch models.",
  zh: "当前模型还没连接账号。请管理员连接，或换个模型",
};

/** Pi has no account to answer with. */
const lacksSignIn = (error: unknown): boolean =>
  error instanceof Error && /^([a-z_]+: )?No (API key found for|models? (available|selected)\b)/.test(error.message);

export function errorCode(error: unknown): ErrorCode {
  if (error instanceof ClientError) return error.code;
  return lacksSignIn(error) ? "not_configured" : "failed";
}

/** The text of an error for a client in `language`. */
export function errorText(error: unknown, language: ClientLanguage | undefined, owner = true): string {
  if (error instanceof ClientError) return pick(error.text, language);
  // Pi's own answer names its terminal commands and files.
  if (lacksSignIn(error)) return pick(owner ? NO_SIGN_IN : NO_SIGN_IN_MEMBER, language);
  return error instanceof Error ? error.message : String(error);
}

/** An error for an app: its kind, and its text in `language`. */
export const wireError = (error: unknown, language: ClientLanguage | undefined, owner = true): WireError => ({
  code: errorCode(error),
  message: errorText(error, language, owner),
});
