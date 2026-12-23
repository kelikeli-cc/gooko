// Gooko's own links in Markdown: `gooko://files/<id>` (a kept file), `gooko://fs?kind=...&path=...` (a live file or
// folder on the host) and `gooko://pending?...` (the desktop's, for a target still being written). Read here for the
// server and the desktop app; iOS reads them the same way (`GookoURI` in apps/ios/Gooko/Network/FileObject.swift), held
// to it by test/fixtures/gooko-uris.json, the cases both run. Written by src/files/markdown-rewrite.ts.
import type { FileObject } from "../protocol.ts";
import { fenceReader } from "./markdown-fences.ts";

/** A kept file's id: the SHA-256 of its bytes. */
export const FILE_ID_RE = /^[0-9a-f]{64}$/;
const LINE_FRAGMENT_RE = /^#L?(\d+)(?:-L?(\d+))?$/i;
const FILE_URI_GLOBAL_RE = /gooko:\/\/files\/([0-9a-f]{64})(#L?\d+(?:-L?\d+)?)?/gi;
const FS_URI_GLOBAL_RE = /gooko:\/\/fs\/?\?([^\s)>\]"']+)/gi;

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
  | { readonly kind: "unknown"; readonly raw: string };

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
  const unknown = { kind: "unknown", raw: trimmed } as const;
  const url = URL.parse(trimmed);
  switch (url?.hostname.toLowerCase()) {
    case "files": {
      const id = url!.pathname.replace(/^\/+/, "").toLowerCase();
      return FILE_ID_RE.test(id) ? { kind: "file", id, ...parseLineFragment(url!.hash) } : unknown;
    }
    case "fs": {
      const path = url!.searchParams.get("path");
      const kind = url!.searchParams.get("kind");
      if (!path) return unknown;
      return { kind: "fs", path, ...(kind === "dir" || kind === "file" ? { fsKind: kind } : {}), ...parseLineFragment(url!.hash) };
    }
    case "pending":
      return {
        kind: "pending",
        targetKind: url!.searchParams.get("kind") === "img" ? "img" : "link",
        name: url!.searchParams.get("name") ?? "",
      };
    default:
      return unknown;
  }
}

/** Inside a Markdown `](...)` destination, a path with spaces or parentheses goes in `<...>` so the link stays one. */
function asTarget(target: string, source: string, offset: number): string {
  return source.slice(0, offset).endsWith("](") && /[\s()]/.test(target) ? `<${target}>` : target;
}

type FileNames = Readonly<Record<string, FileObject>>;

function humanizeSegment(segment: string, files: FileNames | undefined): string {
  return segment
    .replace(FILE_URI_GLOBAL_RE, (full, id: string, fragment: string | undefined, offset: number, source: string) => {
      const file = files?.[id.toLowerCase()];
      return file ? asTarget(`${file.sourcePath || file.name}${fragment ?? ""}`, source, offset) : full;
    })
    .replace(FS_URI_GLOBAL_RE, (full, queryAndHash: string, offset: number, source: string) => {
      const [query = "", ...hash] = queryAndHash.split("#");
      const path = new URLSearchParams(query).get("path");
      return path ? asTarget([path, ...hash].join("#"), source, offset) : full;
    });
}

function humanizeOutsideCodeSpans(line: string, files: FileNames | undefined): string {
  if (!/gooko:\/\//i.test(line)) return line;
  let out = "";
  let i = 0;
  let plainStart = 0;
  while (i < line.length) {
    if (line[i] !== "`") {
      i += 1;
      continue;
    }
    let ticks = 1;
    while (line[i + ticks] === "`") ticks += 1;
    const close = line.indexOf("`".repeat(ticks), i + ticks);
    if (close < 0) {
      i += ticks;
      continue;
    }
    out += humanizeSegment(line.slice(plainStart, i), files) + line.slice(i, close + ticks);
    i = close + ticks;
    plainStart = i;
  }
  return out + humanizeSegment(line.slice(plainStart), files);
}

/** Markdown with its `gooko://` links as readable paths and names, for the clipboard. Code stays as written. */
export function humanizeGookoUris(markdown: string, files?: FileNames): string {
  if (!/gooko:\/\//i.test(markdown)) return markdown;
  const inFence = fenceReader();
  return markdown
    .split("\n")
    .map((line) => (inFence(line) ? line : humanizeOutsideCodeSpans(line, files)))
    .join("\n");
}
