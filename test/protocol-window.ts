// What an app on a frozen protocol version could not read of what the server sends now (test/protocol-window.test.ts).
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Sample = { name: string; message: Json };

const DISCRIMINATORS = new Set(["t", "kind", "type"]);
const kindOf = (value: Json) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

/** Where a value is, for comparing places across samples: the message's `t`, then keys, `[]` for any array item. */
const placeOf = (path: readonly string[]) => path.map((part) => (/^\d+$/.test(part) ? "[]" : part)).join(".");

/** What `then` lacks of `before`: fields gone or retyped, discriminators changed. */
function lacks(before: Json, then: Json, path: string[], out: string[]) {
  const at = path.join(".");
  if (kindOf(before) !== kindOf(then)) {
    out.push(`${at}: was ${kindOf(before)}, now ${kindOf(then)}`);
    return;
  }
  if (Array.isArray(before) && Array.isArray(then)) {
    for (let i = 0; i < Math.min(before.length, then.length); i += 1) lacks(before[i]!, then[i]!, [...path, String(i)], out);
    if (then.length < before.length) out.push(`${at}: had ${before.length} items, now ${then.length}`);
    return;
  }
  if (before && typeof before === "object" && then && typeof then === "object" && !Array.isArray(then)) {
    const now = then as Record<string, Json>;
    for (const [key, value] of Object.entries(before)) {
      if (!(key in now)) out.push(`${[...path, key].join(".")}: gone`);
      else if (DISCRIMINATORS.has(key) && value !== now[key])
        out.push(`${[...path, key].join(".")}: was ${JSON.stringify(value)}, now ${JSON.stringify(now[key])}`);
      else lacks(value, now[key]!, [...path, key], out);
    }
  }
}

/** Each place a discriminator is read in `samples`, with the values it takes there. */
function discriminatorValues(samples: readonly Sample[]) {
  const places = new Map<string, Set<string>>();
  const walk = (value: Json, path: string[]) => {
    if (Array.isArray(value)) {
      for (const [i, item] of value.entries()) walk(item, [...path, String(i)]);
    } else if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) {
        if (DISCRIMINATORS.has(key) && typeof inner === "string") {
          const place = placeOf([...path, key]);
          places.set(place, (places.get(place) ?? new Set()).add(inner));
        }
        walk(inner, [...path, key]);
      }
    }
  };
  for (const sample of samples) {
    const root = sample.message as Record<string, Json>;
    walk(root, [String(root.t)]);
  }
  return places;
}

/** What an app of the frozen `before` could not read in `now` (none: it reads all of it). */
export function unreadable(before: readonly Sample[], now: readonly Sample[]): string[] {
  const out: string[] = [];
  const byName = new Map(now.map((sample) => [sample.name, sample.message]));
  for (const sample of before) {
    const then = byName.get(sample.name);
    if (then === undefined) out.push(`"${sample.name}": no longer sent (or renamed)`);
    else lacks(sample.message, then, [sample.name], out);
  }
  const known = discriminatorValues(before);
  for (const [place, values] of discriminatorValues(now)) {
    const was = known.get(place);
    if (!was || place.split(".").length === 2) continue; // a place the older app never read, or a message's own `t`
    for (const value of values) if (!was.has(value)) out.push(`${place}: ${JSON.stringify(value)} is new`);
  }
  return out;
}
