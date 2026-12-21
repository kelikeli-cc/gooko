// An arm: one variant of the session under test, as a JSON file (evals/arms/). Two result files made with two arms
// should differ by one thing; docs/testing.md, "Behaviour benchmark".
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ARMS_DIR = fileURLToPath(new URL("./arms", import.meta.url));

export interface Rewrite {
  /** Exact text of Gooko's appended system prompt. A `find` that matches nothing fails the run: a silent no-op arm is worse than none. */
  readonly find: string;
  /** Replaces every occurrence. */
  readonly replace: string;
}

export interface Arm {
  readonly name: string;
  readonly description?: string;
  /** `provider/model`; default `$GOOKO_P0_MODEL`, the variable the spikes read, then the spikes' default. */
  readonly model?: string;
  /** Pi's `--thinking` level; default none (Pi's own). */
  readonly thinking?: string;
  /** Extra environment for the Pi child, over what the server gives it. */
  readonly env?: Readonly<Record<string, string>>;
  /** Applied in order to Gooko's appended system prompt, before `appendSystemPrompt`. */
  readonly rewrite?: readonly Rewrite[];
  /** Text added after Gooko's appended system prompt. */
  readonly appendSystemPrompt?: string;
  /**
   * Canned answers to the bridge's requests to the server (`gooko:<method>` dialogs), by method. A method not named
   * here is cancelled, as the spikes do: the bridge then goes on as if the server had not answered.
   */
  readonly host?: Readonly<Record<string, unknown>>;
}

/** An arm that cannot be applied as written: it stops the whole invocation, never just one run. */
export class ArmError extends Error {}

export const DEFAULT_MODEL = "anthropic/claude-sonnet-5-5";

export function armModel(arm: Arm, env: NodeJS.ProcessEnv = process.env): string {
  return arm.model ?? env.GOOKO_P0_MODEL ?? DEFAULT_MODEL;
}

/** An arm by name (`evals/arms/<name>.json`) or by path. */
export function loadArm(nameOrPath: string): Arm {
  const path = existsSync(nameOrPath) ? nameOrPath : join(ARMS_DIR, `${nameOrPath}.json`);
  if (!existsSync(path)) throw new Error(`no such arm: ${nameOrPath}`);
  const arm = JSON.parse(readFileSync(path, "utf8")) as Arm;
  if (typeof arm.name !== "string" || !arm.name) throw new Error(`${path}: an arm needs a "name"`);
  for (const rewrite of arm.rewrite ?? []) {
    if (typeof rewrite.find !== "string" || !rewrite.find || typeof rewrite.replace !== "string") {
      throw new Error(`${path}: each rewrite needs a non-empty "find" and a "replace"`);
    }
  }
  if (arm.model !== undefined && !/^[^/\s]+\/\S+$/.test(arm.model)) throw new Error(`${path}: model must be provider/id`);
  return arm;
}

/** Gooko's appended system prompt as the arm changes it. Throws when a `find` is not in the prompt. */
export function armPrompt(arm: Arm, prompt: string): string {
  let text = prompt;
  for (const { find, replace } of arm.rewrite ?? []) {
    if (!text.includes(find)) throw new ArmError(`arm ${arm.name}: rewrite finds nothing for ${JSON.stringify(find.slice(0, 80))}`);
    text = text.split(find).join(replace);
  }
  return arm.appendSystemPrompt ? `${text}\n\n${arm.appendSystemPrompt}` : text;
}
