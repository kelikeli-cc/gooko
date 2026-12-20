// Settings → Models & providers → Models shown in pickers: which provider groups stand open. All start folded; a search opens
// every group it finds something in.

/** Whether a provider's group of model switches is open. */
export const providerOpen = (open: ReadonlySet<string>, provider: string, query: string): boolean => Boolean(query.trim()) || open.has(provider);

/** The open set after the person clicks a provider's heading. */
export function toggledProvider(open: ReadonlySet<string>, provider: string): ReadonlySet<string> {
  const next = new Set(open);
  if (next.has(provider)) next.delete(provider);
  else next.add(provider);
  return next;
}
