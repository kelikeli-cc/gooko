// Drag-and-drop order math for the queue shelf.

/** Moves `id` so it sits at insertion slot `slot` (0..n, counted in the original list). */
export function moveQueueId(ids: readonly string[], id: string, slot: number): string[] {
  const from = ids.indexOf(id);
  if (from === -1) return [...ids];
  const next = ids.filter((other) => other !== id);
  next.splice(slot > from ? slot - 1 : slot, 0, id);
  return next;
}
