/** The saved secret a `secret-get` command reads (`secretCommand` in src/mcp/agent.ts writes it), and whose it is. */
export function secretReference(text: string): { readonly userId: string; readonly name: string } | undefined {
  const found = /\/secret-get" --user ([A-Za-z0-9_-]+) --name ([A-Za-z0-9_]+)/.exec(text);
  return found ? { userId: found[1]!, name: found[2]! } : undefined;
}
