// `/compact`, as a person types it in the composer: the conversation is compacted, and the model reads nothing of it.

/** What a `/compact` says to keep in view ("" when nothing); undefined for any other message. */
export function compactCommand(message: string): { readonly instructions: string } | undefined {
  const [found, instructions = ""] = /^\/compact(?:\s+([\s\S]*))?$/.exec(message.trim()) ?? [];
  return found === undefined ? undefined : { instructions: instructions.trim() };
}
