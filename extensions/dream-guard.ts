// A memory tidy-up run (src/memory/dream.ts) works in a copy of memory/ and the server applies what it changed only
// after checking it. Conversations run without a sandbox, so its file tools are held to that copy here: a path
// outside it (absolute, `..`, `~`) is refused before the tool runs.
import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TOOLS = new Set(["read", "edit", "write", "ls"]);

/** Whether a tool's `path` (as the model wrote it; none: the working directory) stays inside `cwd`. */
export function insideCwd(cwd: string, path: unknown): boolean {
  const written = typeof path === "string" ? path.trim().replace(/^@/, "") : ".";
  if (written.startsWith("~")) return false;
  const roots = [resolve(cwd)];
  try {
    roots.push(realpathSync(cwd));
  } catch {}
  return roots.some((root) => {
    const target = resolve(root, written);
    return target === root || target.startsWith(root + sep);
  });
}

export function confineToCwd(pi: ExtensionAPI): void {
  pi.on("tool_call", (event, ctx) => {
    if (TOOLS.has(event.toolName) && insideCwd(ctx.cwd, (event.input as { path?: unknown }).path)) return undefined;
    return { block: true, reason: `Only the files under ${ctx.cwd} can be used in this run.` };
  });
}
