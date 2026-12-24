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

export const refOf = (model: { readonly provider: string; readonly id: string }): string => `${model.provider}/${model.id}`;

/** The owner's list with the defaults, which are offered whether on it or not. */
export interface ModelList {
  readonly models: readonly string[];
  readonly model: string;
  readonly assistantModel?: string;
}

const listed = ({ models, model, assistantModel }: ModelList): string[] => [...models, model, ...(assistantModel ? [assistantModel] : [])];

/** The models that are on, of those there are (`all`): a list may still name models of a provider signed out of. */
export function modelsOn(list: ModelList, all: readonly string[]): ReadonlySet<string> {
  if (list.models.length === 0) return new Set(all);
  const wanted = new Set(listed(list));
  return new Set(all.filter((ref) => wanted.has(ref)));
}

/** The list to save once `ref` is switched; empty when every model is on, which offers later ones too. */
export function switchedModels(list: ModelList, all: readonly string[], ref: string): string[] {
  const next = new Set(list.models.length === 0 ? all : listed(list));
  if (!next.delete(ref)) next.add(ref);
  return all.every((other) => next.has(other)) ? [] : [...next];
}

/** Which models are on, and how each one switched on this visit stood before: it keeps its place, so a slip can be taken back. */
export interface ModelSwitches {
  readonly on: ReadonlySet<string>;
  readonly before: ReadonlyMap<string, boolean>;
}

export const stoodOn = ({ on, before }: ModelSwitches, ref: string): boolean => before.get(ref) ?? on.has(ref);

/** The models a folded group shows, the others being behind "show more". One with none on shows them all: there is nothing else in it. */
export function shownModels<M extends { readonly provider: string; readonly id: string }>(models: readonly M[], switches: ModelSwitches): readonly M[] {
  if (!models.some((model) => stoodOn(switches, refOf(model)))) return models;
  return models.filter((model) => switches.on.has(refOf(model)) || switches.before.has(refOf(model)));
}
