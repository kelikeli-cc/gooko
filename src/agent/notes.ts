// Notes from extensions: messages the model reads and the person does not write.
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { type EntryDraft, type InputEntry, UserEntry } from "@earendil-works/pi-durable";
import type { CustomMessage } from "./core.ts";
import { entryDraft, messageDraft, type NewEntry } from "./transcript.ts";

/** What starts or joins a run. */
export type Input = { readonly content: string | (TextContent | ImageContent)[]; readonly entry?: InputEntry };

/** What an extension gives to say before a turn. */
export const noteOf = (message: Omit<CustomMessage, "role" | "content" | "timestamp"> & { readonly content?: CustomMessage["content"] }): CustomMessage => ({
  ...message,
  role: "custom",
  content: message.content ?? [],
  timestamp: Date.now(),
});

export const customEntry = ({ customType, content, display, details }: CustomMessage): NewEntry => ({
  type: "custom_message",
  customType,
  content,
  display,
  ...(details === undefined ? {} : { details }),
});

/** It as the entry it becomes, for one that starts nothing any more. */
export const inputDraft = ({ content, entry }: Input): EntryDraft => ({ ...messageDraft({ role: "user", content, timestamp: Date.now() }), ...entry });

/** A message the server handed over: its entry keeps the id it had there. */
export const saidInput = (content: Input["content"], id: string | undefined): Input => ({
  content,
  ...(id === undefined ? {} : { entry: { kind: UserEntry.kind, data: { sentAs: id } } }),
});

/** A note as something to answer. */
export function customInput(message: CustomMessage): Input {
  const { kind, data, model } = entryDraft(customEntry(message), { number: () => undefined, getEntry: () => undefined });
  return { content: (model![0] as { content: Input["content"] }).content, entry: { kind, ...(data === undefined ? {} : { data }) } };
}
