// What a tool says its result looks like. A script reads it as the type of what a call resolves to, and Durable refuses a
// result that does not match it: too strict for what MCP servers really send.
const known = new WeakMap<object, unknown>();

function loosen(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (!known.has(value)) known.set(value, Array.isArray(value) ? value.map(loosen) : looseObject(value as Readonly<Record<string, unknown>>));
  return known.get(value);
}

function looseObject(schema: Readonly<Record<string, unknown>>): object {
  const { $ref, format } = schema;
  if (typeof $ref === "string" && !$ref.startsWith("#")) return {};
  // A property may be called `format`: its value is a schema then, not a name.
  const kept = Object.entries(schema).filter(([key]) => key !== "format" || typeof format !== "string");
  return Object.fromEntries(kept.map(([key, part]) => [key, loosen(part)]));
}

/**
 * `schema` without formats (many a server sends times without a zone as `date-time`) and references to other documents.
 * The same part gives the same object: Durable tells types that tools share by it, and keeps what it made of a schema.
 */
export const looseSchema = (schema: object): object => loosen(schema) as object;

const STRUCTURED = "#/properties/structuredContent";
const mcp = new WeakMap<object, object>();

/** `value`, whose references into the structured content point to its first alternative. */
function moved(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(moved);
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) =>
      key === "$ref" && typeof part === "string" && part.startsWith(STRUCTURED)
        ? [key, `${STRUCTURED}/anyOf/0${part.slice(STRUCTURED.length)}`]
        : [key, moved(part)],
    ),
  );
}

/**
 * The same for what an MCP tool gives back. Its server says what the structured content looks like, and some send
 * something else: the call has done its work by then, so a script gets that as it is, not an error it would try again on.
 */
export function mcpSchema(schema: object): object {
  const loose = looseSchema(schema) as { readonly properties?: Readonly<Record<string, unknown>> };
  const { structuredContent } = loose.properties ?? {};
  if (typeof structuredContent !== "object" || structuredContent === null) return loose;
  if (!mcp.has(loose))
    mcp.set(loose, { ...loose, properties: { ...loose.properties, structuredContent: { anyOf: [moved(structuredContent), { type: "object" }] } } });
  return mcp.get(loose)!;
}
