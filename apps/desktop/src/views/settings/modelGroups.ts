// Settings → Models & providers → Available models: one group per provider. Its models that are on come first, the
// others behind "show more"; all groups start folded, and a search opens every group it finds something in.

/** Whether a provider's group of model switches is open. */
export const providerOpen = (open: ReadonlySet<string>, provider: string, query: string): boolean => Boolean(query.trim()) || open.has(provider);

/** The open set after the person clicks a provider's heading. */
export function toggledProvider(open: ReadonlySet<string>, provider: string): ReadonlySet<string> {
  const next = new Set(open);
  if (next.has(provider)) next.delete(provider);
  else next.add(provider);
  return next;
}

/** The owner's list with the defaults, which are offered whether on it or not. */
export interface ModelList {
  readonly models: readonly string[];
  readonly model: string;
  readonly assistantModel?: string;
}

/** The models that are on, of those there are (`all`): a list may still name models of a provider signed out of. */
export function modelsOn(list: ModelList, all: readonly string[]): ReadonlySet<string> {
  if (list.models.length === 0) return new Set(all);
  const wanted = new Set([...list.models, list.model, list.assistantModel]);
  return new Set(all.filter((ref) => wanted.has(ref)));
}

/** The list to save once `ref` is switched; empty when every model is on, which offers later ones too. */
export function switchedModels(list: ModelList, all: readonly string[], ref: string): string[] {
  const kept = list.models.length === 0 ? all : [...list.models, list.model, ...(list.assistantModel ? [list.assistantModel] : [])];
  const next = new Set(kept);
  if (!next.delete(ref)) next.add(ref);
  return all.every((other) => next.has(other)) ? [] : [...next];
}

/**
 * The models a group shows, and how many are behind "show more". One switched here stays where it was (`before`: how it
 * stood), so a slip can be taken back. A group with none on shows them all: there is nothing else to see in it.
 */
export function shownModels<M>(
  models: readonly M[],
  { refOf, on, before, unfolded }: { refOf: (model: M) => string; on: ReadonlySet<string>; before: ReadonlyMap<string, boolean>; unfolded: boolean },
): { shown: readonly M[]; more: number } {
  if (unfolded) return { shown: models, more: 0 };
  if (!models.some((model) => before.get(refOf(model)) ?? on.has(refOf(model)))) return { shown: models, more: 0 };
  const shown = models.filter((model) => on.has(refOf(model)) || before.has(refOf(model)));
  return { shown, more: models.length - shown.length };
}
