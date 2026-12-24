// Gooko's own links in Markdown: `gooko://files/<id>` (a kept file), `gooko://fs?kind=...&path=...` (a live file or
// folder on the host) and `gooko://pending?...` (the desktop's, for a target still being written). Read here for the
// server and the desktop app; iOS reads them the same way (`GookoURI` in apps/ios/Gooko/Network/FileObject.swift), held
// to it by test/fixtures/gooko-uris.json, the cases both run. Written by src/files/markdown-rewrite.ts.
import type { FileObject } from "../protocol.ts";
import { fenceReader } from "./markdown-fences.ts";

/** A kept file's id: the SHA-256 of its bytes. */
export const FILE_ID_RE = /^[0-9a-f]{64}$/;
const LINE_FRAGMENT_RE = /^#L?(\d+)(?:-L?(\d+))?$/i;
/** A `gooko://files` or `gooko://fs` link inside a text, as a pattern to build on (case-insensitive). */
export const GOOKO_URI_PATTERN = String.raw`gooko://(?:files/[0-9a-f]{64}(?:#L?\d+(?:-L?\d+)?)?|fs/?\?[^\s)>\]"']+)`;
// A code span (group 1: its backticks) or a link. The span comes first, so a link inside one is not read as a link.
const CODE_SPAN_OR_URI_RE = new RegExp(`(?<!\`)(\`+)(?!\`).*?(?<!\`)\\1(?!\`)|${GOOKO_URI_PATTERN}`, "gi");

interface LineFragment {
  /** The fragment as written, `#` included. */
  readonly fragment?: string;
  readonly line?: number;
  readonly lineEnd?: number;
}

export type ParsedGookoUri =
  | ({ readonly kind: "file"; readonly id: string } & LineFragment)
  | ({ readonly kind: "fs"; readonly path: string; readonly fsKind?: "file" | "dir" } & LineFragment)
  | { readonly kind: "pending"; readonly targetKind: "img" | "link"; readonly name: string }
  | { readonly kind: "unknown" };

function parseLineFragment(hash: string): LineFragment {
  const match = LINE_FRAGMENT_RE.exec(hash);
  if (!match) return {};
  const line = Number(match[1]);
  const lineEnd = match[2] ? Number(match[2]) : undefined;
  return {
    fragment: hash,
    ...(line > 0 ? { line } : {}),
    ...(lineEnd !== undefined && line > 0 && lineEnd >= line ? { lineEnd } : {}),
  };
}

/**
 * Any `gooko:` URI (case-insensitive) as what it names; undefined for any other link. One it cannot read is `unknown`,
 * so it is never opened. Says nothing about access: a URI the model wrote still goes through the owner checks.
 */
export function parseGookoUri(raw: string): ParsedGookoUri | undefined {
  const trimmed = raw.trim();
  if (!/^gooko:/i.test(trimmed)) return undefined;
  const unknown = { kind: "unknown" } as const;
  const url = URL.parse(trimmed);
  if (!url) return unknown;
  switch (url.hostname.toLowerCase()) {
    case "files": {
      const id = url.pathname.replace(/^\/+/, "").toLowerCase();
      return FILE_ID_RE.test(id) ? { kind: "file", id, ...parseLineFragment(url.hash) } : unknown;
    }
    case "fs": {
      const path = url.searchParams.get("path");
      const kind = url.searchParams.get("kind");
      if (!path) return unknown;
      return { kind: "fs", path, ...(kind === "dir" || kind === "file" ? { fsKind: kind } : {}), ...parseLineFragment(url.hash) };
    }
    case "pending":
      return {
        kind: "pending",
        targetKind: url.searchParams.get("kind") === "img" ? "img" : "link",
        name: url.searchParams.get("name") ?? "",
      };
    default:
      return unknown;
  }
}

function humanizeLine(line: string, files: Readonly<Record<string, FileObject>> | undefined): string {
  return line.replace(CODE_SPAN_OR_URI_RE, (whole, ticks: string | undefined, offset: number) => {
    if (ticks) return whole;
    const uri = parseGookoUri(whole);
    const file = uri?.kind === "file" ? files?.[uri.id] : undefined;
    const named = uri?.kind === "fs" ? uri.path : file?.sourcePath || file?.name;
    if (!named) return whole;
    const target = `${named}${/#.*/.exec(whole)?.[0] ?? ""}`;
    // In a Markdown `](...)` destination, a path with spaces or parentheses goes in `<...>` so the link stays one.
    return line.startsWith("](", offset - 2) && /[\s()]/.test(target) ? `<${target}>` : target;
  });
}

/** Markdown with its `gooko://` links as readable paths and names, for the clipboard. Code stays as written. */
export function humanizeGookoUris(markdown: string, files?: Readonly<Record<string, FileObject>>): string {
  if (!/gooko:\/\//i.test(markdown)) return markdown;
  const inFence = fenceReader();
  return markdown
    .split("\n")
    .map((line) => (inFence(line) ? line : humanizeLine(line, files)))
    .join("\n");
}
