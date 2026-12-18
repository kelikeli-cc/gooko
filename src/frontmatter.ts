// Shared Markdown YAML frontmatter parser for project actions and Agent Skills.
import { parse as parseYaml } from "yaml";

export interface ParsedFrontmatter {
  readonly data: Readonly<Record<string, unknown>>;
  readonly body: string;
}

const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/;

/** Splits optional YAML frontmatter (`--- ... ---`) from a Markdown body. Malformed YAML falls back to empty metadata. */
export function parseFrontmatter(raw: string): ParsedFrontmatter {
  const normalized = raw.replace(/\r\n/g, "\n");
  const match = FRONTMATTER_RE.exec(normalized);
  if (!match) {
    return { data: {}, body: normalized.replace(/^\n+/, "").replace(/\n+$/, "") };
  }
  const front = match[1]!;
  const body = (match[2] ?? "").replace(/^\n+/, "").replace(/\n+$/, "");
  try {
    const parsed: unknown = parseYaml(front);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const normalizedKeys: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsed)) {
        normalizedKeys[key.toLowerCase()] = value;
      }
      return { data: normalizedKeys, body };
    }
  } catch {
    // Malformed frontmatter falls back to empty metadata while preserving the body.
  }
  return { data: {}, body };
}

export function frontmatterString(data: Readonly<Record<string, unknown>>, key: string): string {
  const value = data[key.toLowerCase()];
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}
