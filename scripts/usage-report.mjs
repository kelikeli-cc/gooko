#!/usr/bin/env node
// Where a Gooko's tokens go, read from its own database (app.sqlite): requests and tokens per kind of conversation,
// how large the context is when a request is sent, the requests that wrote a large context to the prompt cache again
// and why, compactions and the size of their summaries, tool calls, side-channel usage (cache warming, compaction,
// custom usage entries), an estimate of what fills the context, and what became of the suggestions hung out for the
// person (how many they took, and whether the suggestion area earns its place), which tools fail and how often, and
// how each model's replies ended (a normal stop, tool use, the output limit, an error, stopped).
// Read-only: it opens the database read-only and takes counts and sizes, never the text of a message or a summary.
//
// Usage:
//   node scripts/usage-report.mjs --home ~/.gooko
//   node scripts/usage-report.mjs --home ~/.gooko --user <userId> --days 14
//   node scripts/usage-report.mjs --home ~/.gooko --json

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

/** A request that wrote at least this many tokens to the cache started cold: the whole context, not a turn's worth. */
const COLD_WRITE = 100_000;
const BUCKETS = [
  ["< 200K", 200_000],
  ["200-400K", 400_000],
  ["400-600K", 600_000],
  [">= 600K", Number.POSITIVE_INFINITY],
];
const KINDS = ["main", "assistant", "session", "run"];

const { values: args } = parseArgs({
  options: {
    home: { type: "string" },
    user: { type: "string" },
    days: { type: "string" },
    json: { type: "boolean", default: false },
  },
});
const home = (args.home ?? "~/.gooko").replace(/^~(?=\/|$)/, homedir());
const dbPath = join(home, "server", "app.sqlite");
if (!existsSync(dbPath)) {
  console.error(`No database at ${dbPath} (pass --home)`);
  process.exit(1);
}
const days = args.days ? Number(args.days) : undefined;
if (days !== undefined && !(days > 0)) {
  console.error("--days takes a positive number");
  process.exit(1);
}
const since = days ? Date.now() - days * 86_400_000 : undefined;
const user = args.user ?? null;

const db = new DatabaseSync(dbPath, { readOnly: true });
const rows = db
  .prepare(
    // The entry's own fields, not the columns the server keeps beside it: a database from before those reads the same.
    `WITH rows AS (
       SELECT e.conversation_id AS cid, c.kind AS kind, e.seq AS seq, e.entry AS entry,
         json_extract(e.entry, '$.type') AS type, json_extract(e.entry, '$.message.role') AS role
       FROM entries e JOIN conversations c ON c.id = e.conversation_id
       WHERE (? IS NULL OR c.user_id = ?)
     )
     SELECT cid, kind, type, role,
       COALESCE(json_extract(entry, '$.message.timestamp'), unixepoch(json_extract(entry, '$.timestamp')) * 1000) AS ts,
       CASE WHEN role = 'assistant' THEN json_extract(entry, '$.message.model') END AS model,
       CASE WHEN role = 'assistant' THEN json_extract(entry, '$.message.usage.input') END AS input,
       CASE WHEN role = 'assistant' THEN json_extract(entry, '$.message.usage.output') END AS output,
       CASE WHEN role = 'assistant' THEN json_extract(entry, '$.message.usage.cacheRead') END AS cacheRead,
       CASE WHEN role = 'assistant' THEN json_extract(entry, '$.message.usage.cacheWrite') END AS cacheWrite,
       CASE WHEN role = 'toolResult' THEN json_extract(entry, '$.message.toolName') END AS tool,
       CASE WHEN role = 'toolResult' THEN entry LIKE '%"type":"image"%' END AS image,
       -- Failed as the conversation shows it (isFailedToolResultEntry): flagged by Pi, or a Gooko tool's {"ok": false}.
       -- Only the yes or no leaves the query, never the text.
       CASE WHEN role = 'toolResult' THEN json_extract(entry, '$.message.isError') = 1 OR EXISTS (
         SELECT 1 FROM json_each(entry, '$.message.content') p WHERE json_extract(p.value, '$.type') = 'text'
           AND CASE WHEN json_valid(json_extract(p.value, '$.text')) THEN json_type(json_extract(p.value, '$.text'), '$.ok') END = 'false'
       ) END AS failed,
       CASE WHEN role = 'assistant' THEN json_extract(entry, '$.message.stopReason') END AS stopReason,
       CASE WHEN role = 'toolResult' AND json_extract(entry, '$.message.toolName') = 'subagent' THEN json_extract(entry, '$.message.details.model') END AS subModel,
       CASE WHEN role = 'toolResult' AND json_extract(entry, '$.message.toolName') = 'subagent' THEN json_extract(entry, '$.message.details.turns') END AS subTurns,
       CASE WHEN role = 'toolResult' AND json_extract(entry, '$.message.toolName') = 'subagent' THEN json_extract(entry, '$.message.usage.input') END AS subInput,
       CASE WHEN role = 'toolResult' AND json_extract(entry, '$.message.toolName') = 'subagent' THEN json_extract(entry, '$.message.usage.output') END AS subOutput,
       CASE WHEN role = 'toolResult' AND json_extract(entry, '$.message.toolName') = 'subagent' THEN json_extract(entry, '$.message.usage.cacheRead') END AS subCacheRead,
       CASE WHEN role = 'toolResult' AND json_extract(entry, '$.message.toolName') = 'subagent' THEN json_extract(entry, '$.message.usage.cacheWrite') END AS subCacheWrite,
       CASE WHEN role = 'toolResult' AND json_extract(entry, '$.message.toolName') = 'subagent' THEN json_extract(entry, '$.message.usage.cost.total') END AS subCost,
       CASE WHEN type = 'compaction' THEN length(json_extract(entry, '$.summary')) END AS summaryChars,
       CASE WHEN type = 'compaction' THEN json_extract(entry, '$.fromHook') END AS fromHook,
       CASE WHEN type = 'usage' THEN COALESCE(NULLIF(json_extract(entry, '$.kind'), ''), 'usage')
            WHEN type IN ('compaction', 'branch_summary') THEN type END AS extraSource,
       CASE WHEN type IN ('usage', 'compaction', 'branch_summary') THEN json_extract(entry, '$.usage.input') END AS extraInput,
       CASE WHEN type IN ('usage', 'compaction', 'branch_summary') THEN json_extract(entry, '$.usage.output') END AS extraOutput,
       CASE WHEN type IN ('usage', 'compaction', 'branch_summary') THEN json_extract(entry, '$.usage.cacheRead') END AS extraCacheRead,
       CASE WHEN type IN ('usage', 'compaction', 'branch_summary') THEN json_extract(entry, '$.usage.cacheWrite') END AS extraCacheWrite,
       CASE WHEN type IN ('usage', 'compaction', 'branch_summary') THEN json_extract(entry, '$.usage.totalTokens') END AS extraTotalTokens,
       CASE WHEN type IN ('usage', 'compaction', 'branch_summary') THEN json_extract(entry, '$.usage.cost.total') END AS extraCost,
       CASE WHEN role = 'assistant' THEN (
         SELECT json_group_array(json_extract(p.value, '$.name')) FROM json_each(entry, '$.message.content') p
         WHERE json_extract(p.value, '$.type') = 'toolCall'
       ) END AS calls
     FROM rows ORDER BY cid, seq`,
  )
  .iterate(user, user);

/**
 * What became of the suggestions: counts only. Taken = added or started; the rate leaves out the ones taken back by
 * whoever suggested them and the repeats the server refused, which the person never saw.
 */
function suggestionsReport() {
  const has = (table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  if (!has("task_suggestions")) return undefined;
  const states = db
    .prepare(
      `SELECT state, COALESCE(dismiss_reason, '') AS reason, started, COUNT(*) AS n FROM task_suggestions
       WHERE (? IS NULL OR user_id = ?) AND (? IS NULL OR created_at >= ?) GROUP BY state, reason, started`,
    )
    .all(user, user, since ?? null, since ?? null);
  const count = (keep) => states.filter(keep).reduce((sum, row) => sum + Number(row.n), 0);
  const refused = has("task_suggestion_refusals")
    ? Object.fromEntries(
        db
          .prepare("SELECT reason, COUNT(*) AS n FROM task_suggestion_refusals WHERE (? IS NULL OR user_id = ?) AND (? IS NULL OR at >= ?) GROUP BY reason")
          .all(user, user, since ?? null, since ?? null)
          .map((row) => [row.reason, Number(row.n)]),
      )
    : {};
  // Since the first one ever, whatever window the report was asked for: the exit rule counts from there.
  const first = db.prepare("SELECT MIN(created_at) AS at FROM task_suggestions WHERE (? IS NULL OR user_id = ?)").get(user, user)?.at;
  const added = count((row) => row.state === "added" && !row.started);
  const started = count((row) => row.state === "added" && row.started);
  const dismissed = Object.fromEntries(
    ["irrelevant", "handled", "later"].map((reason) => [reason, count((row) => row.state === "dismissed" && row.reason === reason)]),
  );
  // Pushed out by a full list is not left unanswered: the person may never have had the time to look.
  const pushedOut = count((row) => row.state === "expired" && row.reason === "pushed_out");
  const expired = count((row) => row.state === "expired") - pushedOut;
  const answered = added + started + dismissed.irrelevant + dismissed.handled + dismissed.later + expired;
  return {
    produced: count(() => true),
    waiting: count((row) => row.state === "waiting"),
    added,
    started,
    dismissed,
    expired,
    pushedOut,
    withdrawn: count((row) => row.state === "withdrawn"),
    refusedRepeats: refused,
    answered,
    takenRate: answered ? (added + started) / answered : null,
    firstAt: first ?? null,
    daysSinceFirst: first ? Math.floor((Date.now() - first) / 86_400_000) : null,
  };
}

const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const toolLabel = (name) => (typeof name === "string" && name.startsWith("mcp__") ? "mcp__*" : String(name ?? "?"));

/** Per kind of conversation. */
const stats = new Map();
const statsOf = (kind) => {
  if (!stats.has(kind)) {
    stats.set(kind, {
      requests: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      contexts: [],
      models: new Map(),
      buckets: BUCKETS.map(() => ({ requests: 0, tokens: 0 })),
      cold: new Map(),
      compactions: 0,
      summaries: [], // [when, characters]
      piSummaries: 0,
      toolCalls: new Map(),
      toolResults: new Map(), // tool -> { calls, failed }
      imageResults: 0,
      imageReadTokens: [],
      added: new Map(),
      carried: new Map(),
    });
  }
  return stats.get(kind);
};

/** Subagent runs tracked separately by details.model so their small contexts do not skew parent context buckets. */
const subagents = new Map();
const subagentOf = (model) => {
  const key = model || "?";
  if (!subagents.has(key)) subagents.set(key, { runs: 0, turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
  return subagents.get(key);
};

/** How the assistant messages of each model ended (Pi's stopReason), whatever the kind of conversation. */
const endings = new Map();
const recordEnding = (row) => {
  const model = row.model ?? "?";
  if (!endings.has(model)) endings.set(model, new Map());
  bump(endings.get(model), typeof row.stopReason === "string" && row.stopReason ? row.stopReason : "(none)");
};

/** Non-message usage (cache warming, compaction, branch summaries, custom appendUsage) tracked by conversation kind + source. */
const otherUsage = new Map();
const otherUsageOf = (kind, source) => {
  const key = `${kind}\0${source}`;
  if (!otherUsage.has(key)) {
    otherUsage.set(key, { kind, source, count: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tokens: 0, cost: 0 });
  }
  return otherUsage.get(key);
};
const recordOtherUsage = (row) => {
  if (!row.extraSource) return;
  const hasUsage =
    row.extraTotalTokens != null ||
    row.extraInput != null ||
    row.extraOutput != null ||
    row.extraCacheRead != null ||
    row.extraCacheWrite != null ||
    row.extraCost != null;
  if (!hasUsage) return;
  const entry = otherUsageOf(row.kind, String(row.extraSource));
  const input = Number(row.extraInput) || 0;
  const output = Number(row.extraOutput) || 0;
  const cacheRead = Number(row.extraCacheRead) || 0;
  const cacheWrite = Number(row.extraCacheWrite) || 0;
  entry.count += 1;
  entry.input += input;
  entry.output += output;
  entry.cacheRead += cacheRead;
  entry.cacheWrite += cacheWrite;
  entry.tokens += Number(row.extraTotalTokens) || input + output + cacheRead + cacheWrite;
  entry.cost += Number(row.extraCost) || 0;
};

// One conversation at a time, in the order its entries were written. What a request's context holds beyond the one
// before it is the reply before it and whatever came in between; each piece is then carried by every later request
// until the next compaction, which is what it costs.
let cid;
let last; // the request before: { context, output, ts, model }
let gap; // what came in since: tool names, an image, a message
let compacted = false;
let segment = new Map(); // tokens in the context now, by where they came from
const newGap = () => ({ tools: new Set(), image: false, message: false });

for (const row of rows) {
  if (row.cid !== cid) {
    cid = row.cid;
    last = undefined;
    gap = newGap();
    compacted = false;
    segment = new Map();
  }
  if (since !== undefined && !(typeof row.ts === "number" && row.ts >= since)) continue;
  const s = statsOf(row.kind);
  if (row.type === "compaction") {
    recordOtherUsage(row);
    s.compactions += 1;
    // Carried by every request until the next one: a summary that grows from one compaction to the next costs each time.
    if (typeof row.summaryChars === "number") s.summaries.push([row.ts ?? 0, row.summaryChars]);
    // A long-term conversation writes its own (extensions/long-term-summary.ts): one of Pi's there is a summary that failed.
    if (!row.fromHook) s.piSummaries += 1;
    compacted = true;
    continue;
  }
  if (row.type === "usage" || row.type === "branch_summary") {
    recordOtherUsage(row);
    continue;
  }
  if (row.role === "toolResult") {
    gap.tools.add(toolLabel(row.tool));
    const result = s.toolResults.get(toolLabel(row.tool)) ?? { calls: 0, failed: 0 };
    result.calls += 1;
    if (row.failed) result.failed += 1;
    s.toolResults.set(toolLabel(row.tool), result);
    if (row.image) {
      gap.image = true;
      s.imageResults += 1;
    }
    if (row.tool === "subagent") {
      const sub = subagentOf(row.subModel);
      sub.runs += 1;
      sub.turns += Number(row.subTurns) || 0;
      sub.input += Number(row.subInput) || 0;
      sub.output += Number(row.subOutput) || 0;
      sub.cacheRead += Number(row.subCacheRead) || 0;
      sub.cacheWrite += Number(row.subCacheWrite) || 0;
      sub.cost += Number(row.subCost) || 0;
    }
    continue;
  }
  if (row.role !== "assistant") {
    if (row.type === "message" || row.type === "custom_message") gap.message = true;
    continue;
  }
  for (const name of JSON.parse(row.calls ?? "[]")) bump(s.toolCalls, toolLabel(name));
  // Before the check below: a request that failed or was stopped often has no usage counted.
  recordEnding(row);
  const input = row.input ?? 0;
  const output = row.output ?? 0;
  const cacheRead = row.cacheRead ?? 0;
  const cacheWrite = row.cacheWrite ?? 0;
  const context = input + cacheRead + cacheWrite;
  // A reply stopped before the provider counted it.
  if (context === 0) continue;
  s.requests += 1;
  s.input += input;
  s.output += output;
  s.cacheRead += cacheRead;
  s.cacheWrite += cacheWrite;
  s.contexts.push(context);
  bump(s.models, row.model ?? "?");
  const bucket = s.buckets[BUCKETS.findIndex(([, below]) => context < below)];
  bucket.requests += 1;
  bucket.tokens += context;

  if (cacheWrite >= COLD_WRITE) {
    const idle = last && typeof row.ts === "number" && typeof last.ts === "number" ? row.ts - last.ts : undefined;
    const cause =
      last && last.model !== row.model
        ? "another model than the request before"
        : compacted
          ? "first request after a compaction"
          : !last
            ? "first request"
            : idle === undefined
              ? "no time recorded"
              : idle >= 3_600_000
                ? "idle 60 min or more"
                : idle >= 300_000
                  ? "idle 5-60 min"
                  : "idle under 5 min";
    const cold = s.cold.get(cause) ?? { requests: 0, tokens: 0 };
    cold.requests += 1;
    cold.tokens += cacheWrite;
    s.cold.set(cause, cold);
  }

  const add = (source, tokens) => {
    if (tokens <= 0) return;
    bump(segment, source, tokens);
    bump(s.added, source, tokens);
  };
  if (!last || compacted) {
    segment = new Map();
    add(compacted ? "summary and prefix after a compaction" : "prefix and earlier context at the first request", context);
  } else {
    const grown = context - last.context;
    if (grown < 0) {
      // The context shrank without a compaction (tools dropped, a branch): keep the shares, at the new size.
      for (const [source, tokens] of segment) segment.set(source, (tokens * context) / last.context);
    } else {
      const reply = Math.min(last.output, grown);
      add("replies (with thinking)", reply);
      const rest = grown - reply;
      const tools = [...gap.tools];
      const source =
        tools.length === 0
          ? gap.message
            ? "messages and notes"
            : "other"
          : gap.message
            ? "tool results with a message"
            : `tool results: ${tools.length === 1 ? tools[0] : "several tools"}${gap.image ? " (with an image)" : ""}`;
      add(source, rest);
      if (tools.length === 1 && tools[0] === "read" && gap.image && !gap.message) s.imageReadTokens.push(rest);
    }
  }
  for (const [source, tokens] of segment) bump(s.carried, source, tokens);
  last = { context, output, ts: row.ts, model: row.model };
  gap = newGap();
  compacted = false;
}

const thinking = db
  .prepare(
    `SELECT kind, COALESCE(thinking, '(default)') AS level, COUNT(*) AS n FROM conversations
     WHERE status <> 'archived' AND (? IS NULL OR user_id = ?) GROUP BY 1, 2 ORDER BY 1, 3 DESC`,
  )
  .all(user, user);
// Client requests and bridge calls by name (src/method-use.ts): what is used, and which client requests never are.
const methodUse = { rpc: [], tool: [], rpcNeverUsed: [] };
if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'method_use'").get()) {
  const sinceDay = since ? new Date(since).toLocaleDateString("en-CA") : "0000-00-00";
  const totals = db.prepare(
    `SELECT name, SUM(count) AS count, MAX(day) AS lastDay FROM method_use
     WHERE kind = ? AND day >= ? AND (? IS NULL OR user_id = ?) GROUP BY name ORDER BY count DESC, name`,
  );
  for (const kind of ["rpc", "tool"]) methodUse[kind] = totals.all(kind, sinceDay, user, user).map((row) => ({ ...row, count: Number(row.count) }));
  const methodsSource = readFileSync(new URL("../src/shared/methods.ts", import.meta.url), "utf8");
  const declared = [...(methodsSource.match(/export const METHODS = \{([\s\S]*?)\n\} as const/)?.[1] ?? "").matchAll(/^\s+([a-z0-9_]+): \{/gm)].map(
    (m) => m[1],
  );
  const used = new Set(methodUse.rpc.map((row) => row.name));
  methodUse.rpcNeverUsed = declared.filter((name) => !used.has(name));
}
const suggestions = suggestionsReport();
db.close();

/** How long the compaction summaries are; the latest is the newest of the kind, whichever conversation it is in. */
const summarySizes = (summaries) => {
  const chars = summaries.map(([, n]) => n);
  const newest = summaries.reduce((a, b) => (b[0] >= a[0] ? b : a), [0, 0]);
  return { median: median(chars), max: Math.max(0, ...chars), latest: newest[1] };
};
const median = (numbers) => {
  if (numbers.length === 0) return 0;
  const sorted = [...numbers].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const sortedEntries = (map, by = (value) => value) => [...map.entries()].sort((a, b) => by(b[1]) - by(a[1]));
/**
 * The tools that fail most first: by the number of failures, then the rate. A tool called once that failed once comes
 * after one that failed forty times in a thousand calls, with its count beside its rate.
 */
const failingTools = (results) =>
  [...results.entries()]
    .map(([tool, { calls, failed }]) => ({ tool, calls, failed, failedRate: calls ? failed / calls : 0 }))
    .sort((a, b) => b.failed - a.failed || b.failedRate - a.failedRate || b.calls - a.calls || a.tool.localeCompare(b.tool));
const ENDINGS = ["stop", "toolUse", "length", "error", "aborted"];
const endingsReport = () =>
  Object.fromEntries(
    [...endings.entries()]
      .map(([model, counts]) => {
        const messages = [...counts.values()].reduce((sum, n) => sum + n, 0);
        const ended = Object.fromEntries([
          ...ENDINGS.map((reason) => [reason, counts.get(reason) ?? 0]),
          ...[...counts.entries()].filter(([reason]) => !ENDINGS.includes(reason)).sort((a, b) => b[1] - a[1]),
        ]);
        return [model, { messages, ended, errorRate: messages ? ended.error / messages : 0, abortedRate: messages ? ended.aborted / messages : 0 }];
      })
      .sort((a, b) => b[1].messages - a[1].messages || a[0].localeCompare(b[0])),
  );

const report = {
  database: dbPath,
  user: user ?? "(everyone)",
  days: days ?? "(all)",
  kinds: Object.fromEntries(
    [...stats.entries()]
      .sort((a, b) => KINDS.indexOf(a[0]) - KINDS.indexOf(b[0]))
      .map(([kind, s]) => {
        const contextTokens = s.contexts.reduce((sum, n) => sum + n, 0);
        return [
          kind,
          {
            requests: s.requests,
            input: s.input,
            output: s.output,
            cacheRead: s.cacheRead,
            cacheWrite: s.cacheWrite,
            contextTokens,
            averageContext: s.requests ? Math.round(contextTokens / s.requests) : 0,
            medianContext: median(s.contexts),
            models: Object.fromEntries(sortedEntries(s.models)),
            contextSizes: Object.fromEntries(BUCKETS.map(([label], i) => [label, s.buckets[i]])),
            coldWrites: Object.fromEntries(sortedEntries(s.cold, (cold) => cold.tokens)),
            compactions: s.compactions,
            summaryChars: summarySizes(s.summaries),
            summariesOfPi: s.piSummaries,
            toolCalls: Object.fromEntries(sortedEntries(s.toolCalls)),
            toolResults: failingTools(s.toolResults),
            toolResultsWithImage: s.imageResults,
            imageRead: { samples: s.imageReadTokens.length, medianTokens: median(s.imageReadTokens) },
            context: sortedEntries(s.carried).map(([source, carried]) => ({
              source,
              added: Math.round(s.added.get(source) ?? 0),
              carried: Math.round(carried),
              share: contextTokens ? carried / contextTokens : 0,
            })),
          },
        ];
      }),
  ),
  thinking,
  replyEndings: endingsReport(),
  subagents: Object.fromEntries(sortedEntries(subagents, (entry) => entry.runs)),
  otherUsage: [...otherUsage.values()].sort(
    (a, b) => b.cost - a.cost || b.tokens - a.tokens || a.kind.localeCompare(b.kind) || a.source.localeCompare(b.source),
  ),
  methodUse,
  suggestions,
};

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(0);
}

const millions = (tokens) => `${(tokens / 1e6).toFixed(tokens >= 1e8 ? 0 : tokens >= 1e7 ? 1 : 2)}M`;
const thousands = (tokens) => `${Math.round(tokens / 1e3)}K`;
const percent = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(part / whole < 0.1 ? 1 : 0)}%` : "-");
function table(head, lines) {
  const all = [head, ...lines].map((line) => line.map(String));
  const widths = head.map((_, i) => Math.max(...all.map((line) => line[i].length)));
  for (const line of all) console.log(`  ${line.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join("  ")}`);
}

const kinds = Object.entries(report.kinds);
const allContext = kinds.reduce((sum, [, k]) => sum + k.contextTokens, 0);
console.log(`Usage of ${dbPath} — user: ${report.user}, days: ${report.days}`);
console.log("\n== Requests and tokens ==");
table(
  ["kind", "requests", "input", "output", "cache read", "cache write", "avg context", "median", "share of context"],
  kinds.map(([kind, k]) => [
    kind,
    k.requests,
    millions(k.input),
    millions(k.output),
    millions(k.cacheRead),
    millions(k.cacheWrite),
    thousands(k.averageContext),
    thousands(k.medianContext),
    percent(k.contextTokens, allContext),
  ]),
);
console.log("\n== Models (requests) ==");
for (const [kind, k] of kinds)
  console.log(
    `  ${kind}: ${Object.entries(k.models)
      .map(([model, n]) => `${model} ${n}`)
      .join(", ")}`,
  );
console.log("\n== Context size when a request is sent (requests / share of the kind's context tokens) ==");
table(
  ["kind", ...BUCKETS.map(([label]) => label)],
  kinds.map(([kind, k]) => [
    kind,
    ...BUCKETS.map(([label]) => `${k.contextSizes[label].requests} / ${percent(k.contextSizes[label].tokens, k.contextTokens)}`),
  ]),
);
console.log(`\n== Requests that wrote ${thousands(COLD_WRITE)}+ tokens to the cache again ==`);
table(
  ["kind", "why", "requests", "tokens", "average", "share of cache writes"],
  kinds.flatMap(([kind, k]) =>
    Object.entries(k.coldWrites).map(([cause, cold]) => [
      kind,
      cause,
      cold.requests,
      millions(cold.tokens),
      thousands(cold.tokens / cold.requests),
      percent(cold.tokens, k.cacheWrite),
    ]),
  ),
);
console.log("\n== Compactions, images ==");
table(
  [
    "kind",
    "compactions",
    "summaries of Pi's own",
    "summary characters (median / largest / latest)",
    "tool results with an image",
    "tokens per image read (median, estimate)",
  ],
  kinds.map(([kind, k]) => [
    kind,
    k.compactions,
    k.summariesOfPi,
    k.compactions ? `${thousands(k.summaryChars.median)} / ${thousands(k.summaryChars.max)} / ${thousands(k.summaryChars.latest)}` : "-",
    k.toolResultsWithImage,
    k.imageRead.samples ? `${thousands(k.imageRead.medianTokens)} (${k.imageRead.samples} samples)` : "-",
  ]),
);
console.log("\n== Thinking level of open conversations ==");
table(
  ["kind", "level", "conversations"],
  thinking.map((row) => [row.kind, row.level, row.n]),
);
console.log("\n== What fills the context (estimate: tokens added once, and carried by every later request until a compaction) ==");
for (const [kind, k] of kinds) {
  console.log(`  ${kind}`);
  table(
    ["  source", "added", "carried", "share"],
    k.context.slice(0, 12).map((line) => [`  ${line.source}`, millions(line.added), millions(line.carried), percent(line.carried, k.contextTokens)]),
  );
}
console.log("\n== Tool calls ==");
for (const [kind, k] of kinds) {
  const calls = Object.entries(k.toolCalls);
  console.log(`  ${kind}: ${calls.length ? calls.map(([name, n]) => `${name} ${n}`).join(", ") : "(none)"}`);
}
console.log("\n== Tool results that failed (flagged as an error, or a Gooko tool's ok: false; most failures first) ==");
const failing = kinds.flatMap(([kind, k]) => k.toolResults.filter((line) => line.failed > 0).map((line) => ({ kind, ...line })));
if (failing.length === 0) console.log("  (none)");
else
  table(
    ["kind", "tool", "results", "failed", "rate"],
    failing.map((line) => [line.kind, line.tool, line.calls, line.failed, percent(line.failed, line.calls)]),
  );
for (const [kind, k] of kinds) {
  const clean = k.toolResults.filter((line) => line.failed === 0);
  if (clean.length) console.log(`  ${kind}, never failed: ${clean.map((line) => `${line.tool} ${line.calls}`).join(", ")}`);
}
console.log("\n== How replies ended, by model (assistant messages) ==");
const endingRows = Object.entries(report.replyEndings);
if (endingRows.length === 0) console.log("  (none)");
else
  table(
    ["model", "messages", "stop", "tool use", "length limit", "error", "aborted", "other", "error rate", "aborted rate"],
    endingRows.map(([model, e]) => [
      model,
      e.messages,
      ...ENDINGS.map((reason) => e.ended[reason]),
      Object.entries(e.ended)
        .filter(([reason]) => !ENDINGS.includes(reason))
        .map(([reason, n]) => `${reason} ${n}`)
        .join(", ") || "-",
      percent(e.ended.error, e.messages),
      percent(e.ended.aborted, e.messages),
    ]),
  );
const subRows = Object.entries(report.subagents);
if (subRows.length > 0) {
  console.log("\n== Subagents (by model) ==");
  table(
    ["model", "runs", "turns", "input", "output", "cache read", "cache write", "cost"],
    subRows.map(([model, s]) => [
      model,
      s.runs,
      s.turns,
      millions(s.input),
      millions(s.output),
      millions(s.cacheRead),
      millions(s.cacheWrite),
      `$${s.cost.toFixed(4)}`,
    ]),
  );
}
if (report.otherUsage.length > 0) {
  console.log("\n== Other usage (cache warming, compaction, custom) ==");
  table(
    ["kind", "source", "count", "input", "output", "cache read", "cache write", "tokens", "cost"],
    report.otherUsage.map((entry) => [
      entry.kind,
      entry.source,
      entry.count,
      millions(entry.input),
      millions(entry.output),
      millions(entry.cacheRead),
      millions(entry.cacheWrite),
      millions(entry.tokens),
      `$${entry.cost.toFixed(4)}`,
    ]),
  );
}
if (report.methodUse.rpc.length > 0 || report.methodUse.tool.length > 0) {
  console.log("\n== Client requests and bridge calls (count, last day) ==");
  for (const kind of ["rpc", "tool"]) {
    const used = report.methodUse[kind];
    console.log(`  ${kind}: ${used.length ? used.map((row) => `${row.name} ${row.count} (${row.lastDay.slice(5)})`).join(", ") : "(none)"}`);
  }
  if (report.methodUse.rpcNeverUsed.length > 0) console.log(`  client requests never made: ${report.methodUse.rpcNeverUsed.join(", ")}`);
}
if (report.suggestions) {
  const sg = report.suggestions;
  console.log("\n== Suggestions ==");
  if (sg.produced === 0 && sg.firstAt === null) console.log("  none hung out yet (30 days with none: no routine is suggesting, take the suggestion area out)");
  else {
    const no = sg.dismissed;
    console.log(
      `  hung out ${sg.produced}: waiting ${sg.waiting}, added ${sg.added}, started ${sg.started}, expired ${sg.expired}, pushed out by a full list ${sg.pushedOut}, taken back ${sg.withdrawn}`,
    );
    console.log(`  the person's no ${no.irrelevant + no.handled + no.later}: not relevant ${no.irrelevant}, already handled ${no.handled}, later ${no.later}`);
    const repeats = Object.entries(sg.refusedRepeats);
    console.log(`  repeats refused: ${repeats.length ? repeats.map(([reason, n]) => `${reason} ${n}`).join(", ") : "none"}`);
    console.log(
      `  taken: ${sg.takenRate === null ? "-" : percent(sg.added + sg.started, sg.answered)} of ${sg.answered} answered (added + started, over those plus the no's and the expired)`,
    );
    // The rule the plan set: judged once there are 14 days and 20 answered suggestions to judge by.
    const ripe = (sg.daysSinceFirst ?? 0) >= 14 && sg.answered >= 20;
    console.log(
      `  first one ${sg.daysSinceFirst} day(s) ago: ${ripe ? (sg.takenRate < 0.2 ? "under 20% taken, take the suggestion area out" : "at or over 20% taken, it stays") : "too early to judge (needs 14 days and 20 answered)"}`,
    );
  }
}
