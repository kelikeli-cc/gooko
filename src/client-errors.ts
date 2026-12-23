// Errors a person reads in the app carry English and Simplified Chinese; the server answers in the language the client
// asked for (`language` in hello, commands and requests). The English is the error's message, so the model and the
// logs read English. Anything else thrown (Git, the OS, a provider) passes through as it is.

import { type ClientLanguage, clientLanguage, isLocalText, type LocalText, localizer, pick } from "./local-text.ts";

export { type ClientLanguage, clientLanguage, isLocalText, type LocalText, localizer, pick };

export class ClientError extends Error {
  readonly text: LocalText;
  constructor(en: string, zh: string) {
    super(en);
    this.name = "ClientError";
    this.text = { en, zh };
  }
}

/** An error to show a person: English, then Simplified Chinese. */
export const clientError = (en: string, zh: string): ClientError => new ClientError(en, zh);

const NO_SIGN_IN: LocalText = {
  en: "No account can use this model yet. Connect one on the computer in Settings → Models & providers, or choose another model.",
  zh: "还没有账号能用这个模型。在电脑上打开「设置 → 模型与服务商」连接账号，或换一个模型。",
};

/** The text of an error for a client in `language`. */
export function errorText(error: unknown, language: ClientLanguage | undefined): string {
  if (error instanceof ClientError) return pick(error.text, language);
  // Pi's own answer names its terminal commands and files.
  if (error instanceof Error && /\bNo (API key found for|models? (available|selected))\b/.test(error.message)) return pick(NO_SIGN_IN, language);
  return error instanceof Error ? error.message : String(error);
}
