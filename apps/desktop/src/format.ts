// Shared presentation helpers for paths and connection status.

import { stripGookoComments } from "../../../src/shared/gooko-comments.ts";
import type { ConnectionStatus } from "./client.ts";
import type { PlainMessageKey } from "./i18n.ts";

/** Shortens /Users/<name>/... to ~/... for compact display. */
export const shortHome = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");

/**
 * Formats a byte count into a compact human-readable label (B / KB / MB / GB), without a `.0`. `up` rounds up, for a size
 * shown because it is over a limit: "500.1 MB", not "500 MB, over the 500 MB limit".
 */
export function formatBytes(bytes: number, rounding: "nearest" | "up" = "nearest"): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const short = (value: number) => String(rounding === "up" ? Math.ceil(value * 10) / 10 : Number(value.toFixed(1)));
  if (bytes < 1024 ** 2) return `${short(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${short(bytes / 1024 ** 2)} MB`;
  return `${short(bytes / 1024 ** 3)} GB`;
}

/** A video's length as a player shows it: `0:46`, `12:05`, `1:02:03`. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** Strips Gooko metadata comments and inline markdown syntax (links, images, `**`, `` ` ``, `#`) for clean single-line previews. */
export const plainPreview = (text: string) =>
  stripGookoComments(text.slice(0, 4096), { unclosed: true })
    .replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)/g, "$1")
    .replace(/\[([^[\]\n]*)\]\((?:[^()\s\n]|\([^()\s\n]*\))*\)/g, "$1")
    .replace(/!\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$/g, "$1")
    .replace(/\[([^[\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\([^()\n]*)?$/g, "$1")
    .replace(/(?:^|\n)[ \t]*(?:#{1,6}\s+|>\s*|[-*+]\s+)/g, " ")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/(\*\*|~~)([^\n]*?)\1/g, "$2")
    .replace(/(^|[^\w`])__([^\n`]+?)__(?=[^\w`]|$)/g, "$1$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const CONNECTION_STATUS_KEY: Partial<Record<ConnectionStatus, PlainMessageKey>> = {
  connected: "status.connected",
  connecting: "status.connecting",
  offline: "status.offline",
  revoked: "status.revoked",
  unauthorized: "status.unauthorized",
  fingerprint: "status.fingerprint",
  "no-bridge": "status.noBridge",
};

export const connectionStatusKey = (status: ConnectionStatus): PlainMessageKey => CONNECTION_STATUS_KEY[status] ?? "status.connecting";

export type PrTone = "open" | "draft" | "closed" | "merged" | "failed" | "pending";

/** One color rule for a PR wherever it shows (sidebar, header, iOS mirrors it in PrTone.swift). */
export function prTone(pr: { state: string; draft: boolean; checks?: "pass" | "fail" | "pending" }): PrTone {
  const state = pr.state.toUpperCase();
  if (state === "MERGED") return "merged";
  if (state === "CLOSED") return "closed";
  if (pr.checks === "fail") return "failed";
  if (pr.checks === "pending") return "pending";
  return pr.draft ? "draft" : "open";
}

const PR_STATE_KEY: Record<PrTone, PlainMessageKey> = {
  open: "session.prOpen",
  draft: "session.prDraft",
  closed: "session.prClosed",
  merged: "session.prMerged",
  failed: "session.prChecksFailedState",
  pending: "session.prChecksPendingState",
};

/** The status a PR's color stands for, in words (for screen readers and hover titles). */
export const prStateKey = (tone: PrTone): PlainMessageKey => PR_STATE_KEY[tone];

/**
 * A bare GitHub PR link in a message (its text is the URL itself): shown as `repo#12` with the PR mark instead of the
 * long URL. Undefined for other links and for links with words of their own.
 */
export function bareGithubPr(href: string | undefined, text: string): { readonly url: string; readonly number: number; readonly label: string } | undefined {
  const match = href ? /^https:\/\/github\.com\/[^/\s]+\/([^/\s]+)\/pull\/(\d+)(?:[/?#][^\s]*)?$/.exec(href) : null;
  if (!match || !href) return undefined;
  const plain = text.trim().replace(/^<|>$/g, "");
  if (plain !== href && plain !== href.replace(/^https:\/\//, "")) return undefined;
  return { url: href, number: Number(match[2]), label: `${match[1]}#${match[2]}` };
}

/**
 * A Markdown link or image target as written: the renderer percent-encodes it (`迁移.pdf` → `%E8%BF%81%E7%A7%BB.pdf`),
 * while host paths and the host's kept media are keyed by the raw spelling.
 */
export function decodeMarkdownUrl(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

/** `repo#12` from a GitHub PR URL; just `#12` when the URL has no repository in it. */
export function prRepoLabel(pr: { url: string; number: number }): string {
  const repo = /^https?:\/\/[^/]+\/[^/]+\/([^/]+)\/pull\//.exec(pr.url)?.[1];
  return `${repo ?? ""}#${pr.number}`;
}
