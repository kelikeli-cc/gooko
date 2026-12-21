// What every Pi child gets on top of its conversation's launch: Pi's search tools and a scratch directory of its own
// as TMPDIR. The directory sits in the conversation's session directory, so the sandbox rules and the image roots
// that cover that directory cover it too.
import { lstatSync, mkdirSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { conversationSessionDir, type GookoHome } from "./home.ts";

/**
 * Pi enables read, bash, edit and write by default; `+name` entries add to that selection instead of replacing it, so
 * Gooko's bash, the MCP tools and `tool_search` stay as they are (Pi docs/cli.md, "Default enabled tools").
 */
export const SEARCH_TOOL_ARGS: readonly string[] = ["--tools", "+grep,+find,+ls"];

/** Where a conversation's throwaway files go. Its path is spelled out: file tools take a path as given, `$TMPDIR` too. */
export const scratchRule = (dir: string): string =>
  `Scratch files: put throwaway scripts, downloads and intermediate outputs in $TMPDIR (this conversation's own scratch directory, ${dir}; give file tools that path, they do not expand $TMPDIR), not in the working directory or a repository.`;

const SCRATCH_DAYS = 7;

export function scratchDir(home: GookoHome, conversationId: string): string {
  return join(home.sessionsDir, conversationId, "tmp");
}

/**
 * Adds the search tools, the conversation's TMPDIR (created here) and the scratch rule to a launch. A launch that
 * takes every tool away (`--no-tools`, the memory capture) gets the TMPDIR only: `--tools +grep` after it would hand
 * the search tools back, and a rule about scratch files is nothing to a model that cannot write one.
 */
export function withScratch<L extends { readonly args: readonly string[]; readonly appendSystemPrompt: string; readonly env?: Record<string, string> }>(
  home: GookoHome,
  conversationId: string,
  launch: L,
): L & { readonly env: Record<string, string> } {
  // A venv, `npm run` or make there would fail: ids have no `:` (src/shared/conversation-ids.ts), nor does the home.
  if (join(home.sessionsDir, conversationId).includes(":")) {
    throw new Error(
      home.root.includes(":") ? `GOOKO_HOME must not contain ":": ${home.root}` : `Conversation id ${JSON.stringify(conversationId)} would put ":" in TMPDIR`,
    );
  }
  const dir = join(conversationSessionDir(home, conversationId), "tmp");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = { ...launch.env, TMPDIR: dir };
  if (launch.args.includes("--no-tools")) return { ...launch, env };
  return {
    ...launch,
    // A launch that names its own tools (the memory tidy-up) keeps exactly those: a later `--tools` would replace them.
    args: launch.args.includes("--tools") ? launch.args : [...launch.args, ...SEARCH_TOOL_ARGS],
    appendSystemPrompt: `${launch.appendSystemPrompt}\n\n${scratchRule(dir)}`,
    env,
  };
}

/** A session was archived or a routine run ended: its scratch files go. */
export function removeScratch(home: GookoHome, conversationId: string): void {
  // Best effort (a read-only folder inside cannot be emptied): what is left goes at the next start, in pruneScratch.
  try {
    rmSync(scratchDir(home, conversationId), { recursive: true, force: true });
  } catch {}
}

/** Removes what was last modified before `cutoff` under `dir` and the folders that empties; `dir` itself stays. */
function pruneOlder(dir: string, cutoff: number): boolean {
  let empty = true;
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    try {
      const stat = lstatSync(file);
      if (stat.isDirectory()) {
        if (pruneOlder(file, cutoff) && stat.mtimeMs < cutoff) rmdirSync(file);
        else empty = false;
      } else if (stat.mtimeMs < cutoff) rmSync(file, { force: true });
      else empty = false;
    } catch {
      empty = false;
    }
  }
  return empty;
}

type Lookup = (conversationId: string) => { readonly kind: string; readonly status: string } | undefined;

/**
 * The scratch directories' housekeeping. The main conversation and the assistants live long: they lose the files not
 * modified for 7 days and keep the directory, which a running child may be using. A conversation that is over
 * (archived, or unknown) loses the directory: a restart can cut a routine run off before it cleans up. Sessions that
 * are still open are left alone.
 */
export function pruneScratch(home: GookoHome, conversation: Lookup, now = Date.now()): void {
  let ids: string[];
  try {
    ids = readdirSync(home.sessionsDir);
  } catch {
    return;
  }
  for (const id of ids) {
    const dir = scratchDir(home, id);
    try {
      // Never through a link: a conversation can replace its scratch directory with one to the owner's files.
      if (!lstatSync(join(home.sessionsDir, id)).isDirectory()) continue;
      const row = conversation(id);
      if (!row || row.status === "archived") rmSync(dir, { recursive: true, force: true });
      else if ((row.kind === "main" || row.kind === "assistant") && lstatSync(dir).isDirectory()) pruneOlder(dir, now - SCRATCH_DAYS * 86_400_000);
    } catch {}
  }
}

/** Prunes now and once a day until `signal` aborts. */
export function keepScratchPruned(home: GookoHome, conversation: Lookup, signal: AbortSignal): void {
  pruneScratch(home, conversation);
  const timer = setInterval(() => pruneScratch(home, conversation), 86_400_000);
  timer.unref();
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
}
