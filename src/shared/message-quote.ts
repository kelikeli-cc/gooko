// What a message replies to: a passage of the conversation the person quoted. This is the one place that says what a
// quote may hold and how the model reads it; the apps send what was selected and draw what comes back.
import type { MessageQuote } from "../protocol.ts";
import { safeSlice } from "./message-format.ts";

/** The model has the whole message already: a quote only has to say which part is meant. */
const QUOTE_CHARS = 4000;

/** A quote as an app sent it or a row holds it, cleaned and cut; undefined when it is not one. */
export function parseQuote(raw: unknown): MessageQuote | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const { text: said, seq } = raw as { text?: unknown; seq?: unknown };
  if (typeof said !== "string") return undefined;
  const text = said
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return undefined;
  return {
    text: text.length > QUOTE_CHARS ? `${safeSlice(text, 0, QUOTE_CHARS - 1).trimEnd()}…` : text,
    ...(typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0 ? { seq } : {}),
  };
}

/** The message as the model gets it: the quoted passage first, then what the person wrote about it. */
export function quoteForModel(quote: MessageQuote | undefined, body: string): string {
  if (!quote) return body;
  const passage = quote.text
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
  return `Replying to this part of the conversation:\n${passage}\n\n${body}`;
}
