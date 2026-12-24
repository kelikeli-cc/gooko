// The values of an integration's headers and environment variables, as its form holds them.
import { MCP_VALUE_KEPT } from "../../../../../src/protocol.ts";
import { secretReference } from "../../../../../src/shared/secret-reference.ts";
import type { McpFix } from "./presets.ts";

export interface KvRow {
  readonly id: number;
  readonly key: string;
  readonly value: string;
  /** What is stored now, when it is not a value to show: a saved secret, a command's output, or one the server keeps to itself. */
  readonly saved?: string;
  /** The person is giving a new value in place of `saved`; left empty, the saved one stays. */
  readonly replacing?: boolean;
  /** An ordinary value that came in as text (the server hides the ones that hold a credential). */
  readonly plain?: boolean;
}

let nextId = 1;
export const newKvRow = (): KvRow => ({ id: nextId++, key: "", value: "" });

export const kvRowsOf = (record: Readonly<Record<string, string>> | undefined): KvRow[] =>
  Object.entries(record ?? {}).map(([key, value]) =>
    savedValue(value) ? { id: nextId++, key, value: "", saved: value } : { id: nextId++, key, value, plain: true },
  );

/** The row a problem is about, opened for its new value: the one with the key that was refused, or that reads the secret `name`. */
export function openForFix(rows: readonly KvRow[], fix: McpFix | undefined): { readonly rows: readonly KvRow[]; readonly focus?: number } {
  const saved = (row: KvRow) => (row.saved === undefined ? undefined : savedValue(row.saved));
  const target = rows.find((row) => {
    if (fix?.field === "key") return row.key.toLowerCase() === "authorization";
    const value = fix?.field === "secret" ? saved(row) : undefined;
    return value?.kind === "secret" && fix?.field === "secret" && value.name === fix.name;
  });
  if (!target) return { rows };
  // A command is the person's own, to edit and not to retype (McpValueRows.tsx).
  const opened: KvRow =
    target.saved === undefined ? target : { ...target, replacing: true, ...(saved(target)?.kind === "command" ? { value: target.saved, plain: true } : {}) };
  return { rows: rows.map((row) => (row === target ? opened : row)), focus: target.id };
}

/** The rows as they are saved, or undefined when one has a value and no name. */
export function kvRecordOf(rows: readonly KvRow[]): Record<string, string> | undefined {
  const record: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    const value = row.value.trim() ? row.value : (row.saved ?? row.value);
    if (!key && !value.trim()) continue;
    if (!key) return undefined;
    record[key] = value;
  }
  return record;
}

export type SavedValue = { readonly kind: "secret"; readonly name: string } | { readonly kind: "kept" | "gh" | "command" };

/** What a value that is not shown is: kept by the server, a saved secret, the GitHub CLI's login, or a command's output. */
export function savedValue(value: string): SavedValue | undefined {
  if (value === MCP_VALUE_KEPT) return { kind: "kept" };
  if (!value.trimStart().startsWith("!")) return undefined;
  const secret = secretReference(value);
  if (secret) return { kind: "secret", name: secret.name };
  return { kind: /\bgh auth token\b/.test(value) ? "gh" : "command" };
}
