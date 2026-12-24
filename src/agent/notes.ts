// Notes from extensions: messages the model reads and the person does not write.
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { InputEntry } from "@earendil-works/pi-durable";
import type { CustomMessage } from "./core.ts";
import { entryDraft, type NewEntry } from "./transcript.ts";

/** What starts or joins a run. */
export type Input = { readonly content: string | (TextContent | ImageContent)[]; readonly entry?: InputEntry };

export const customEntry = ({ customType, content, display, details }: CustomMessage): NewEntry => ({
  type: "custom_message",
  customType,
  content,
  display,
  ...(details === undefined ? {} : { details }),
});

/** A note as something to answer. */
export function customInput(message: CustomMessage): Input {
  const { kind, data, model } = entryDraft(customEntry(message), { number: () => undefined, getEntry: () => undefined });
  return { content: (model![0] as { content: Input["content"] }).content, entry: { kind, ...(data === undefined ? {} : { data }) } };
}
