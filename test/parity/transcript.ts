// What a scenario left behind, as plain data two engines can be compared by: the messages as the apps get them, the live
// events and docks a watching app saw, and what each model request carried. Ids become `<id 1>`, `<id 2>`… in the order
// they first appear, and times, paths and counters of this run become placeholders, so that what remains is behaviour.
import { createHash } from "node:crypto";
import { homedir, hostname } from "node:os";
import type { ServerMessage } from "../../src/protocol.ts";
import { firstChange, type WireRequest } from "../fixtures/mock-anthropic.ts";

type Json = Record<string, unknown>;

/** Fields that say when or how long, or that count bytes of this run: left out wherever they are. */
const TIMING = new Set([
  "timestamp",
  "createdAt",
  "updatedAt",
  "startedAt",
  "endedAt",
  "durationMs",
  "thinkingMs",
  "turnMs",
  "at",
  "delayMs",
  "mediaRev",
  "epoch",
  "expiresAt",
  "mtimeMs",
  // Counts entries nobody sees, which an engine keeps for itself.
  "afterSeq",
]);

const ID =
  /(?:q-[0-9a-z]+-[0-9a-f]{8}|job_[0-9a-f]{8}|sec-[0-9a-f]{12}|toolu_mock_\d+|msg_mock_\d+|sig-\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{64}|u-[0-9a-f]{6,}|(?<![0-9a-z])a[0-9a-f]{8}|(?<=[a-z]-)[0-9a-f]{6}(?![0-9a-f])|(?<=[a-z0-9]-)[0-9a-f]{8}(?=\.md)|(?<=run-(?:dream|capture)-)[0-9a-f]{8}|(?<=gooko-(?:asst-)?)[0-9a-f]{12})(?![0-9a-z])/g;

/** Replaces what belongs to one run. One of these per scenario: the same id gets the same placeholder everywhere. */
export class Normalizer {
  readonly #ids = new Map<string, string>();
  readonly #replace: (readonly [string, string])[];

  constructor(paths: Readonly<Record<string, string>>) {
    this.#replace = Object.entries({ ...paths, "<home>": homedir(), "<host>": hostname() })
      .map(([name, value]) => [value, name] as const)
      .filter(([value]) => value.length > 3)
      .sort(([a], [b]) => b.length - a.length);
  }

  /** The placeholder of an id, the same one for the rest of the scenario. */
  id(raw: string): string {
    const known = this.#ids.get(raw);
    if (known) return known;
    const name = `<id ${this.#ids.size + 1}>`;
    this.#ids.set(raw, name);
    return name;
  }

  text(raw: string): string {
    let out = raw;
    for (const [value, name] of this.#replace) out = out.replaceAll(value, name);
    return (
      out
        .replace(ID, (id) => this.id(id))
        .replace(/\b1[789]\d{11}\b/g, "<ms>")
        .replace(/\b(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b/g, "<weekday>")
        // A time in a file's name (a session file).
        .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z/g, "<time>")
        .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, "<time>")
        .replace(/\b\d{1,2}:\d{2}(?::\d{2})?(?: ?[AP]M)?\b/g, "<clock>")
        .replace(/\b\d{1,2}\/\d{1,2} (?=<clock>)/g, "<day> ")
        .replace(/\b(\d+(?:\.\d+)?) ?(?:ms|seconds?|minutes?|s)\b(?! after)/g, "<duration>")
        // Where a message is stored (recall_history, the notes' source marks): an engine stores more or less beside them.
        .replace(/("seq\\*": ?)\d+/g, "$1<n>")
        // The commit a folder is at (get_session_digest): it hashes the time it was made.
        .replace(/("head\\*": ?\\*")[0-9a-f]{7,40}/g, "$1<commit>")
        .replace(/(?<=<time> )#\d+(?=\])|#\d+(?= <time> )/g, "#<n>")
        .replace(/(127\.0\.0\.1|\.lab\.example\.com):\d+/g, "$1:<port>")
        .replace(/\bPorts \d+-\d+/g, "Ports <port>-<port>")
        .replace(/LAN: [\d., ]+/g, "LAN: <address>")
        // The machine the recording was made on.
        .replace(/Execution host: \S+ \(\w+/g, "Execution host: <host> (<os>")
        .replace(/http:\/\/[\d.]+:PORT/g, "http://<address>:PORT")
        .replace(/directly at \S+?;/g, "directly at <host>;")
        // What a summary leaves out of a long result, whose last line has the path of the file with all of it.
        .replace(/\b\d+(?= more characters truncated)/g, "<n>")
        .replace(/\bpi-bash-[0-9a-f]+/g, "pi-bash-<id>")
        .replace(/pi-output-[0-9a-zA-Z-]+/g, "pi-bash-<id>")
    );
  }

  value(raw: unknown): unknown {
    if (typeof raw === "string") return this.text(raw);
    if (Array.isArray(raw)) return raw.map((item) => this.value(item));
    if (!raw || typeof raw !== "object") return raw;
    const out: Json = {};
    for (const [key, value] of Object.entries(raw)) {
      if (TIMING.has(key) || value === undefined) continue;
      // A message's position, as read_history takes it (a quote's is what the app sent, and stays).
      if (key === "seq" && typeof value === "number" && !("text" in raw)) {
        out[key] = "<n>";
        continue;
      }
      out[this.text(key)] = key === "id" || key === "entryId" ? (typeof value === "string" ? this.id(value) : value) : this.value(value);
    }
    return out;
  }
}

/** Long text as its start and a hash: enough to see what it is, and to see that it changed. */
export function brief(text: string, max = 1200): string {
  return text.length <= max ? text : `${text.slice(0, max)}… [${text.length} characters, ${createHash("sha256").update(text).digest("hex").slice(0, 12)}]`;
}

const briefAll = (value: unknown): unknown =>
  typeof value === "string"
    ? brief(value)
    : Array.isArray(value)
      ? value.map(briefAll)
      : value && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, briefAll(item)]))
        : value;

/** What one conversation's watcher saw: each of the three in its own order, since they reach it over separate paths. */
export interface Watched {
  /** The turn as it runs: live events and the state, deltas folded into their text. */
  readonly events: string[];
  /** The dock above the composer, each time it changed. */
  readonly docks: string[];
  /** Whether each turn's messages were all stored before the app was told it is over (no answer that blinks away). */
  readonly storedFirst: boolean;
}

/** Commands that ran side by side end in the order the machine happened to finish them: those ends are put in one order. */
function calmEnds(events: readonly string[]): string[] {
  const isEnd = (line: string) => line.startsWith('live {"type":"tool_execution_end"');
  const out: string[] = [];
  let ends: string[] = [];
  for (const line of [...events, ""]) {
    if (isEnd(line)) ends.push(line);
    else {
      out.push(...ends.sort(), line);
      ends = [];
    }
  }
  return out.slice(0, -1);
}

export function watchedOf(frames: readonly ServerMessage[], normal: Normalizer): Watched {
  const events: string[] = [];
  const docks: string[] = [];
  let storedFirst = true;
  let answering = false;
  let streamed: { kind: string; text: string } | undefined;
  const flush = () => {
    if (streamed) events.push(`${streamed.kind}: ${brief(normal.text(streamed.text), 300)}`);
    streamed = undefined;
  };
  const push = (line: string) => {
    flush();
    if (events.at(-1) !== line) events.push(line);
  };
  let state = "";
  for (const frame of frames) {
    if (frame.t === "entry") {
      if (frame.entry.kind === "assistant") answering = false;
    } else if (frame.t === "state") {
      // When the turn began (`turnStartedAt`) is said since after the recordings: test/live-turn-start.test.ts has it.
      const { model: _model, thinkingLevel: _level, turnStartedAt: _since, retry, ...rest } = frame.state;
      const line = JSON.stringify({ ...rest, ...(retry ? { retry: { attempt: retry.attempt, maxAttempts: retry.maxAttempts } } : {}) });
      if (line !== state) push(`state ${line}`);
      state = line;
      if (!rest.streaming && answering) storedFirst = false;
    } else if (frame.t === "live") {
      const event = frame.event as { type: string; dock?: unknown } & Json;
      if (event.type === "gooko_dock") {
        const line = JSON.stringify(normal.value(event.dock));
        if (line !== docks.at(-1)) docks.push(line);
      } else if (event.type === "message_update") {
        answering = true;
        const update = event.assistantMessageEvent as { type: string; delta?: string };
        const kind = update.type.startsWith("thinking") ? "thinking" : "text";
        if (streamed?.kind !== kind) flush();
        streamed ??= { kind, text: "" };
        streamed.text += update.type.endsWith("_delta") ? (update.delta ?? "") : "";
        if (update.type.endsWith("_end")) flush();
      } else if (event.type !== "tool_execution_update") {
        // Which line of output a throttled update shows depends on the machine: that there is one is held by a scenario.
        push(`live ${JSON.stringify(normal.value(event))}`);
      }
    }
  }
  flush();
  return { events: calmEnds(events), docks, storedFirst };
}

type Block = Json & { type?: string; text?: string; cache_control?: unknown };

/** One request as the model gets it: which tools, which system prompt, and the messages that are new since the last one. */
function requestOf(request: WireRequest, previous: WireRequest | undefined, normal: Normalizer): Json {
  const body = request.body as { tools?: { name: string }[]; system?: Block[] | string; messages?: { role: string; content: string | Block[] }[] } & Json;
  const system = typeof body.system === "string" ? body.system : (body.system ?? []).map((block) => block.text ?? "").join("\n");
  const { tools: _tools, system: _system, messages: _messages, stream: _stream, ...params } = body;
  const shown = (message: { role: string; content: string | Block[] } & Json) => {
    const { role, content, ...rest } = message;
    const blocks = typeof content === "string" ? [{ type: "text", text: content } as Block] : content;
    return {
      role,
      ...rest,
      content: blocks.map(({ cache_control: _marker, ...block }) =>
        block.type === "text" ? normal.text(block.text ?? "") : block.type === "image" ? { type: "image" } : normal.value(withoutPixels(block)),
      ),
    };
  };
  const messages = body.messages ?? [];
  const continues = previous !== undefined && firstChange(previous, request) === undefined;
  const from = continues ? ((previous.body.messages as unknown[] | undefined)?.length ?? 0) : 0;
  return {
    params: normal.value(params),
    // Whole text once in the prompt scenarios; here what tells whether it changed.
    system: createHash("sha256")
      .update(normal.text(system).replace(/<id \d+>/g, "<id>"))
      .digest("hex")
      .slice(0, 12),
    tools: (body.tools ?? []).map((tool) => tool.name),
    cache: [...new Set(request.blocks.flatMap((block) => (block.ttl ? [block.ttl] : [])))],
    ...(previous ? { continues } : {}),
    messages: messages.slice(from).map((message) => briefAll(shown(message as never))),
  };
}

/** A tool result without the bytes of its larger pictures, which are the image encoder's business. */
function withoutPixels(block: Json): Json {
  if (!Array.isArray(block.content)) return block;
  const big = (part: Json) => part.type === "image" && String((part.source as Json | undefined)?.data ?? "").length > 1000;
  return { ...block, content: (block.content as Json[]).map((part) => (big(part) ? { type: "image" } : part)) };
}

/** The whole system prompt, for the scenario that is about it. */
export function systemOf(request: WireRequest, normal: Normalizer): string[] {
  const system = request.body.system as Block[] | string | undefined;
  return normal.text(typeof system === "string" ? system : (system ?? []).map((block) => block.text ?? "").join("\n")).split("\n");
}

export function requestsOf(requests: readonly WireRequest[], normal: Normalizer): Json[] {
  return requests.map((request, i) => {
    const out = requestOf(request, requests[i - 1], normal);
    // The same tools or prompt as the request before is said in a word, so that a change stands out.
    if (i > 0) {
      const before = requestOf(requests[i - 1]!, undefined, normal);
      if (JSON.stringify(before.tools) === JSON.stringify(out.tools)) out.tools = "same";
      if (before.system === out.system) out.system = "same";
      if (JSON.stringify(before.params) === JSON.stringify(out.params)) out.params = "same";
    }
    return out;
  });
}

/** Where two recordings differ, as `path: expected → actual`; long lists of lines are compared as lines. */
export function differences(expected: unknown, actual: unknown, path = ""): string[] {
  if (Object.is(expected, actual)) return [];
  if (Array.isArray(expected) && Array.isArray(actual)) return listDifferences(expected, actual, path);
  if (expected && actual && typeof expected === "object" && typeof actual === "object" && !Array.isArray(expected) && !Array.isArray(actual)) {
    const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])];
    return keys.flatMap((key) => differences((expected as Json)[key], (actual as Json)[key], path ? `${path}.${key}` : key));
  }
  const show = (value: unknown) => (value === undefined ? "(nothing)" : brief(JSON.stringify(value), 400));
  return [`${path}: ${show(expected)} → ${show(actual)}`];
}

/** An added or missing item says so instead of shifting everything after it: a longest common subsequence of the items. */
function listDifferences(expected: readonly unknown[], actual: readonly unknown[], path: string): string[] {
  const a = expected.map((item) => JSON.stringify(item));
  const b = actual.map((item) => JSON.stringify(item));
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      lengths[i]![j] = a[i] === b[j] ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    // A run of items gone and come: pairs of them are compared in depth, the rest are named whole.
    const gone: number[] = [];
    const come: number[] = [];
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) break;
      if (j >= b.length || (i < a.length && lengths[i + 1]![j]! >= lengths[i]![j + 1]!)) gone.push(i++);
      else come.push(j++);
    }
    const pairs = Math.min(gone.length, come.length);
    for (let k = 0; k < pairs; k += 1) out.push(...differences(expected[gone[k]!], actual[come[k]!], `${path}[${gone[k]}]`));
    for (const at of gone.slice(pairs)) out.push(`${path}[${at}]: ${brief(a[at]!, 400)} → (nothing)`);
    for (const at of come.slice(pairs)) out.push(`${path}[+${at}]: (nothing) → ${brief(b[at]!, 400)}`);
  }
  return out;
}
