// What an app on a frozen protocol version could not read of what the server sends now (test/protocol-window.test.ts).
// Two checks, each against what that version had when it shipped:
//
// - Shapes, from its samples (test/fixtures/protocol-samples-p<N>.json). At each place (the message's `t`, the path to
//   it with `[]` for an array's items, and an object's `kind` or `type`), a field the version's samples always had
//   is still there, and a field keeps its JSON type (an integer is not a number with a fraction, a string not null).
//   Every item of every sample is held to it, new samples too. Free-form JSON (`args`, `result`) is not.
// - Values, from its closed sets (test/fixtures/protocol-values-p<N>.json, CLOSED_VALUES then): a value the apps switch
//   on or decode strictly is one the version knew. The compiler keeps each list whole, so a value no sample shows is
//   still counted.
import type {
  AssistantPart,
  AttentionKind,
  AvatarShape,
  AvatarSpec,
  ConversationInfo,
  DevicePlatform,
  DockNotice,
  EntryStop,
  InputDetails,
  ModelErrorKind,
  PendingDecisionQuestion,
  ProjectedEntry,
  ProjectedNotice,
  SecretScope,
} from "../src/protocol.ts";
import type { DraftPart } from "../src/shared/draft-parts.ts";
import type { ReceiptKind } from "../src/shared/receipts.ts";
import type { TriggerLine } from "../src/shared/system-trigger.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Sample = { name: string; message: Json };

/** Every member of a union of strings, once: a missing or extra one does not compile. */
const every = <T extends string>(members: Record<T, true>): string[] => Object.keys(members).sort();

/**
 * The closed sets of values on the wire that an app switches on, or that iOS decodes into an enum without a fallback
 * (a value it does not know drops the whole frame). A new message (`t`) or live event (`type`) is not here: both apps
 * skip one they do not know.
 */
export const CLOSED_VALUES: Record<string, string[]> = {
  "ProjectedEntry.kind": every<ProjectedEntry["kind"]>({
    hidden: true,
    user: true,
    assistant: true,
    tool_result: true,
    trigger: true,
    notice: true,
    compaction: true,
  }),
  "AssistantPart.type": every<AssistantPart["type"]>({ thinking: true, text: true, tool_call: true }),
  "DraftPart.type": every<DraftPart["type"]>({ thinking: true, text: true, tool_call: true }),
  "EntryStop.kind": every<EntryStop["kind"]>({ aborted: true, length: true, error: true }),
  ModelErrorKind: every<ModelErrorKind>({
    quota: true,
    context_length: true,
    rate_limit: true,
    overloaded: true,
    auth: true,
    timeout: true,
    network: true,
    server: true,
    rejected: true,
  }),
  "InputDetails.kind": every<InputDetails["kind"]>({ answer: true, handover: true, job: true, peer: true, pr_follow: true, secret_resume: true }),
  "ProjectedNotice.kind": every<ProjectedNotice["kind"]>({ routine_result: true, extension_error: true, dream: true, notes: true }),
  AttentionKind: every<AttentionKind>({ question: true, update: true, secret: true }),
  "DockNotice.kind": every<DockNotice["kind"]>({ routine_secret: true, mcp_signin: true }),
  "PendingDecisionQuestion.kind": every<PendingDecisionQuestion["kind"]>({ decision: true, approval: true }),
  SecretScope: every<SecretScope>({ session: true, hour: true, permanent: true }),
  DevicePlatform: every<DevicePlatform>({ macos: true, ios: true, android: true, windows: true, linux: true, web: true, unknown: true }),
  "ConversationInfo.kind": every<ConversationInfo["kind"]>({ main: true, assistant: true, session: true, run: true }),
  "AvatarShape.kind": every<AvatarShape["kind"]>({ circle: true, ellipse: true, path: true }),
  "AvatarSpec.kind": every<AvatarSpec["kind"]>({ art: true, image: true, monogram: true, preset: true }),
  "TriggerLine.label": every<TriggerLine["label"]>({
    job: true,
    jobs: true,
    pr: true,
    prs: true,
    handover: true,
    secret: true,
    secret_cancelled: true,
    secrets: true,
    named: true,
  }),
  ReceiptKind: every<ReceiptKind>({
    profile: true,
    memory: true,
    project: true,
    action: true,
    "action-delete": true,
    skill: true,
    "skill-delete": true,
    schedule: true,
    "schedule-delete": true,
  }),
};

/** Fields whose value is free-form JSON (a tool's arguments, a request's answer): nothing to hold them to. */
const OPEN = new Set(["args", "result", "partialResult"]);
/** Objects keyed by an id (a file's, a conversation's): their values are one place. */
const MAPS = new Set(["files", "drafts"]);

const kindOf = (value: Json) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "number" ? (Number.isInteger(value) ? "integer" : "number") : typeof value;

type Shape = { count: number; keys: Map<string, { count: number; kinds: Set<string> }> };

type Places = { objects: Map<string, Record<string, Json>[]>; items: Map<string, Set<string>> };

/** Each object of `samples` by its place, and the kinds of the items of each list and map (`[]`, `{}`). */
function objectsByPlace(samples: readonly Sample[]): Places {
  const places = new Map<string, Record<string, Json>[]>();
  const items = new Map<string, Set<string>>();
  const item = (value: Json, place: string) => {
    items.set(place, (items.get(place) ?? new Set()).add(kindOf(value)));
    walk(value, place);
  };
  const walk = (value: Json, place: string) => {
    if (Array.isArray(value)) {
      for (const inner of value) item(inner, `${place}[]`);
      return;
    }
    if (!value || typeof value !== "object") return;
    const variant = typeof value.kind === "string" ? value.kind : typeof value.type === "string" ? value.type : undefined;
    const at = variant === undefined ? place : `${place}#${variant}`;
    places.set(at, [...(places.get(at) ?? []), value]);
    for (const [key, inner] of Object.entries(value)) {
      if (OPEN.has(key)) continue;
      if (MAPS.has(key) && inner && typeof inner === "object" && !Array.isArray(inner)) {
        for (const value of Object.values(inner)) item(value, `${at}.${key}{}`);
      } else walk(inner, `${at}.${key}`);
    }
  };
  for (const sample of samples) {
    const root = sample.message as Record<string, Json>;
    walk(root, String(root.t));
  }
  return { objects: places, items };
}

function shapesOf(samples: readonly Sample[]): Map<string, Shape> {
  const shapes = new Map<string, Shape>();
  for (const [place, objects] of objectsByPlace(samples).objects) {
    const keys = new Map<string, { count: number; kinds: Set<string> }>();
    for (const object of objects) {
      for (const [key, value] of Object.entries(object)) {
        const seen = keys.get(key) ?? { count: 0, kinds: new Set<string>() };
        seen.count += 1;
        seen.kinds.add(kindOf(value));
        keys.set(key, seen);
      }
    }
    shapes.set(place, { count: objects.length, keys });
  }
  return shapes;
}

/** An integer where the version had numbers with a fraction is still a number to it; the other way is not. */
const fits = (kind: string, kinds: Set<string>) => kinds.has(kind) || (kind === "integer" && kinds.has("number"));

/** What an app of the frozen `before` (its samples, and its closed values) could not read in `now` (none: all of it). */
export function unreadable(
  before: { readonly samples: readonly Sample[]; readonly values: Record<string, readonly string[]> },
  now: { readonly samples: readonly Sample[]; readonly values: Record<string, readonly string[]> },
): string[] {
  const out = new Set<string>();
  const names = new Set(now.samples.map((sample) => sample.name));
  for (const sample of before.samples) if (!names.has(sample.name)) out.add(`"${sample.name}": no longer sent (or renamed)`);
  const shapes = shapesOf(before.samples);
  const current = objectsByPlace(now.samples);
  const itemsBefore = objectsByPlace(before.samples).items;
  for (const [place, kinds] of current.items) {
    const known = itemsBefore.get(place);
    if (known) for (const kind of kinds) if (!fits(kind, known)) out.add(`${place}: items were ${[...known].join(" or ")}, now ${kind}`);
  }
  for (const [place, objects] of current.objects) {
    const shape = shapes.get(place);
    if (!shape) continue; // a place the older app never read
    for (const object of objects) {
      for (const [key, seen] of shape.keys) {
        if (!(key in object)) {
          if (seen.count === shape.count) out.add(`${place}.${key}: gone`);
        } else if (!fits(kindOf(object[key]!), seen.kinds)) {
          out.add(`${place}.${key}: was ${[...seen.kinds].join(" or ")}, now ${kindOf(object[key]!)}`);
        }
      }
    }
  }
  for (const [name, known] of Object.entries(before.values)) {
    // A set renamed or dropped from CLOSED_VALUES would go unchecked.
    if (!(name in now.values)) out.add(`${name}: no longer checked`);
    for (const value of now.values[name] ?? []) if (!known.includes(value)) out.add(`${name}: "${value}" is new`);
  }
  return [...out];
}
