/** A list with the rows that changed in it, each in the place it had (`conversations_changed`). */
export function withChanged<T extends { readonly id: string }>(rows: readonly T[], changed: readonly T[]): T[] {
  const news = new Map(changed.map((row) => [row.id, row]));
  return rows.map((row) => news.get(row.id) ?? row);
}
