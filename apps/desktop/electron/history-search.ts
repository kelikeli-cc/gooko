// Pure helpers for local SQLite history cache search-text extraction and seq-range merging.

import type { ProjectedEntry } from "../../../src/protocol.ts";
import { triggerSearchText } from "../../../src/shared/system-trigger.ts";

type TriggerEntry = Extract<ProjectedEntry, { readonly kind: "trigger" }>;

/** A value read without trusting its shape: a cached payload, or whatever a caller handed in. */
type Loose = Readonly<Record<string, unknown>>;
const loose = (value: unknown): Loose | undefined => (value !== null && typeof value === "object" ? (value as Loose) : undefined);

export function safeSlice(str: string, start: number, end: number = str.length): string {
  let s = Math.max(0, Math.min(str.length, start));
  let e = Math.max(s, Math.min(str.length, end));
  if (s > 0 && s < str.length) {
    const c = str.charCodeAt(s);
    if (c >= 0xdc00 && c <= 0xdfff) s += 1;
  }
  if (e > s && e < str.length) {
    const p = str.charCodeAt(e - 1);
    if (p >= 0xd800 && p <= 0xdbff) e -= 1;
  }
  return str.slice(s, e);
}

export function stripMarkdown(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)/g, "$1")
    .replace(/\[([^[\]\n]*)\]\(((?:[^()\s\n]|\([^()\s\n]*\))*)\)/g, (_: string, label: string, url: string) => (label.trim() ? label : url))
    .replace(/(?:^|\n)[ \t]*(?:`{3,}|~{3,})[^\n]*(?=\n|$)/g, "\n")
    .replace(/(?:^|\n)[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*(?=\n|$)/g, "\n")
    .replace(/(?:^|\n)[ \t]*(?:>[ \t]*)*(?:#{1,6}[ \t]+|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|>[ \t]*)/g, "\n")
    .replace(/(\*\*|~~|__)([^\n]*?)\1/g, "$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function collectFileNames(files: unknown): string[] {
  if (!files) return [];
  const items: unknown[] = Array.isArray(files) ? files : typeof files === "object" ? Object.values(files) : [];
  const names: string[] = [];
  for (const item of items) {
    const raw = loose(item)?.name;
    const name = typeof raw === "string" ? raw.trim() : "";
    if (name) names.push(name);
  }
  return names;
}

export interface SearchIndexFields {
  readonly searchRole: string;
  readonly searchText: string;
  readonly searchTs: number;
  readonly entryId: string;
}

/** Extracts pre-flattened searchable metadata once at write time from protocol v12 `ProjectedEntry` items. */
export function extractSearchIndexFields(entry: unknown, fallbackSeq: number): SearchIndexFields {
  const projected = loose(entry);
  let role = "";
  let rawText = "";
  switch (projected?.kind) {
    case "user": {
      role = "user";
      const parts: string[] = [];
      if (typeof projected.text === "string" && projected.text) parts.push(projected.text);
      const fileNames = collectFileNames(projected.files);
      if (fileNames.length > 0) parts.push(fileNames.join(" "));
      rawText = parts.join("\n");
      break;
    }
    case "assistant": {
      role = "assistant";
      const parts: string[] = [];
      for (const part of Array.isArray(projected.parts) ? projected.parts : []) {
        const p = loose(part);
        if (p && p.type === "text" && typeof p.text === "string") parts.push(p.text);
      }
      const fileNames = collectFileNames(projected.files);
      if (fileNames.length > 0) parts.push(fileNames.join(" "));
      rawText = parts.join("\n");
      break;
    }
    case "notice": {
      role = "notice";
      const n = loose(projected.notice);
      if (n?.kind === "notes") {
        const parts: string[] = [];
        if (n.body) parts.push(String(n.body));
        if (Array.isArray(n.cards)) {
          for (const item of n.cards) {
            const card = loose(item);
            if (typeof card?.title === "string" && card.title) parts.push(card.title);
            if (typeof card?.reply === "string" && card.reply) parts.push(card.reply);
            const cardFiles = collectFileNames(card?.files);
            if (cardFiles.length > 0) parts.push(cardFiles.join(" "));
          }
        }
        const restBody = loose(n.rest)?.body;
        if (restBody) parts.push(String(restBody));
        rawText = parts.join("\n");
      } else if (typeof n?.body === "string") {
        rawText = n.body;
      }
      break;
    }
    case "trigger": {
      role = "notice";
      if (loose(projected.line)) rawText = triggerSearchText(entry as TriggerEntry);
      break;
    }
    default:
      break;
  }
  const searchText = role && rawText ? stripMarkdown(rawText) : "";
  const timestamp = projected?.timestamp;
  const searchTs = typeof timestamp === "number" && Number.isFinite(timestamp) ? timestamp : 0;
  return {
    searchRole: searchText ? role : "",
    searchText,
    searchTs,
    entryId: String(projected?.id ?? fallbackSeq),
  };
}

export interface SeqRun {
  readonly minSeq: number;
  readonly maxSeq: number;
}

/** Splits sorted sequence numbers into contiguous [minSeq, maxSeq] runs. */
export function contiguousRuns(sortedSeqs: readonly number[]): SeqRun[] {
  const [first, ...rest] = sortedSeqs;
  if (first === undefined) return [];
  const runs: SeqRun[] = [];
  let start = first;
  let end = first;
  for (const seq of rest) {
    if (seq === end || seq === end + 1) {
      end = seq;
    } else {
      runs.push({ minSeq: start, maxSeq: end });
      start = seq;
      end = seq;
    }
  }
  runs.push({ minSeq: start, maxSeq: end });
  return runs;
}
