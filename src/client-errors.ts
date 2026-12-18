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

/** The text of an error for a client in `language`. */
export function errorText(error: unknown, language: ClientLanguage | undefined): string {
  if (error instanceof ClientError) return pick(error.text, language);
  return error instanceof Error ? error.message : String(error);
}
