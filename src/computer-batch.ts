// Helpers for cua-driver batch execution (`run_steps`, `run_script`), `health_report`, and `check_for_update` parsing.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findBlockedChord, isBlockedHotkey } from "./computer-hotkeys.ts";
import { SECURE_HINT } from "./computer-snapshots.ts";
import type { McpCallResponse } from "./mcp-stdio.ts";

export interface NormalizedStep {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

const KNOWN_SHORTHAND_STEP_KEYS = new Set([
  "click",
  "double_click",
  "right_click",
  "set_value",
  "type_text",
  "press_key",
  "hotkey",
  "scroll",
  "drag",
  "move_cursor",
  "get_window_state",
  "zoom",
]);

const NON_STEP_META_KEYS = new Set(["delay_ms", "timeout_ms", "continue_on_error", "on_error", "label", "comment"]);

const stripLeadingV = (value: string) => value.trim().replace(/^v(?=\d)/i, "");

/**
 * Extracts normalized `{ tool, args }` steps from a `run_steps` call, supporting both `{ tool, args }` and
 * shorthand `{ click: { ... }, delay_ms?: ... }` entries while inheriting top-level defaults.
 */
export function extractRunSteps(rawArgs: Readonly<Record<string, unknown>>): NormalizedStep[] {
  if (!Array.isArray(rawArgs.steps)) return [];
  const defaults: Record<string, unknown> = {};
  for (const key of ["pid", "window_id", "delivery_mode", "delivery", "background"] as const) {
    if (rawArgs[key] !== undefined) defaults[key] = rawArgs[key];
  }

  const out: NormalizedStep[] = [];
  for (const raw of rawArgs.steps) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.tool === "string" && obj.tool) {
      const stepArgs = obj.args && typeof obj.args === "object" && !Array.isArray(obj.args) ? (obj.args as Record<string, unknown>) : {};
      out.push({ tool: obj.tool, args: { ...defaults, ...stepArgs } });
      continue;
    }
    // Shorthand steps may carry sibling metadata keys such as `delay_ms` or `timeout_ms`.
    const candidateKeys = Object.keys(obj).filter((k) => !NON_STEP_META_KEYS.has(k));
    const tool =
      candidateKeys.find((k) => KNOWN_SHORTHAND_STEP_KEYS.has(k)) ??
      candidateKeys.find((k) => {
        const v = obj[k];
        return Boolean(v && typeof v === "object" && !Array.isArray(v));
      });
    if (tool) {
      const val = obj[tool];
      const stepArgs = val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : {};
      out.push({ tool, args: { ...defaults, ...stepArgs } });
    }
  }
  return out;
}

/** Collects chord keys from `keys`, `key`, and `modifiers` so both `hotkey` and `press_key` chords are checked. */
export function extractHotkeyKeys(args: Readonly<Record<string, unknown>>): string[] {
  const out: string[] = [];
  const push = (val: unknown) => {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" && item.trim()) out.push(item);
      }
    } else if (typeof val === "string" && val.trim()) {
      out.push(val);
    }
  };
  push(args.modifiers);
  push(args.keys);
  push(args.key);
  return out;
}

export type BatchGuardResult =
  | { readonly ok: true; readonly steps: readonly NormalizedStep[]; readonly hasMutating: boolean; readonly needsForegroundWait: boolean }
  | { readonly ok: false; readonly code: string; readonly error: string };

/**
 * Validates every substep in `run_steps` against Gooko's session/browser boundaries, hotkey blacklist,
 * foreign-window isolation, SnapshotTracker (stale tokens & password fields), and human-yield classification.
 */
export function inspectRunSteps(
  rawArgs: Readonly<Record<string, unknown>>,
  deps: {
    readonly foreignPids: ReadonlySet<number>;
    readonly sessionTools: ReadonlySet<string>;
    readonly isBrowserOnly: (tool: string) => boolean;
    readonly mutatingTools: ReadonlySet<string>;
    readonly foregroundTools: ReadonlySet<string>;
    readonly validateMutation: (args: Readonly<Record<string, unknown>>) => { ok: true } | { ok: false; code: string; error: string };
  },
): BatchGuardResult {
  const steps = extractRunSteps(rawArgs);
  const topPid = typeof rawArgs.pid === "number" ? rawArgs.pid : undefined;
  if (topPid !== undefined && deps.foreignPids.has(topPid)) {
    return { ok: false, code: "FOREIGN_WINDOW", error: "That window belongs to someone else using this computer. Leave it alone." };
  }

  let hasMutating = false;
  let needsForegroundWait = false;
  const foregroundFallback = rawArgs.foreground_fallback === true;

  for (const step of steps) {
    if (deps.sessionTools.has(step.tool)) {
      return { ok: false, code: "NOT_AVAILABLE", error: "Gooko runs this conversation's session itself." };
    }
    if (deps.isBrowserOnly(step.tool)) {
      return { ok: false, code: "USE_BROWSER_TOOL", error: "Web pages go through the browser tool (browser_call), on your person's own browser." };
    }
    if (step.tool === "hotkey" || step.tool === "press_key") {
      const keys = extractHotkeyKeys(step.args);
      if (isBlockedHotkey(keys)) {
        return {
          ok: false,
          code: "HOTKEY_BLOCKED",
          error: `Blocked session-level hotkey (${keys.join("+")}). Lock-screen, logout, sleep, and shutdown chords are never dispatched.`,
        };
      }
    }
    if (typeof step.args.pid === "number" && deps.foreignPids.has(step.args.pid)) {
      return { ok: false, code: "FOREIGN_WINDOW", error: "That window belongs to someone else using this computer. Leave it alone." };
    }
    if (deps.mutatingTools.has(step.tool)) {
      hasMutating = true;
      const check = deps.validateMutation(step.args);
      if (!check.ok) return check;
    }
    const isBackground = step.args.background === true || step.args.delivery === "background" || step.args.delivery_mode === "background";
    if (deps.foregroundTools.has(step.tool) && (!isBackground || foregroundFallback)) {
      needsForegroundWait = true;
    }
  }
  return { ok: true, steps, hasMutating, needsForegroundWait };
}

/** A script's string literals (a template's text without its `${}` parts) and its code without comments or strings. */
export function scanScript(script: string): { readonly strings: string[]; readonly code: string } {
  const strings: string[] = [];
  let code = "";
  let i = 0;
  while (i < script.length) {
    const ch = script[i]!;
    if (ch === "/" && script[i + 1] === "/") {
      const end = script.indexOf("\n", i);
      i = end < 0 ? script.length : end;
      continue;
    }
    if (ch === "/" && script[i + 1] === "*") {
      const end = script.indexOf("*/", i + 2);
      i = end < 0 ? script.length : end + 2;
      continue;
    }
    if (ch !== "'" && ch !== '"' && ch !== "`") {
      code += ch;
      i += 1;
      continue;
    }
    let text = "";
    let j = i + 1;
    while (j < script.length && script[j] !== ch) {
      if (script[j] === "\\") {
        text += script[j + 1] ?? "";
        j += 2;
      } else if (ch === "`" && script[j] === "$" && script[j + 1] === "{") {
        let depth = 1;
        j += 2;
        while (j < script.length && depth > 0) {
          if (script[j] === "{") depth += 1;
          else if (script[j] === "}") depth -= 1;
          j += 1;
        }
        text += " ";
      } else {
        text += script[j];
        j += 1;
      }
    }
    strings.push(text);
    code += " ";
    i = j + 1;
  }
  return { strings, code };
}

/**
 * Checks a `run_script` body before it goes to the driver, which runs it on its own: Gooko never sees the calls inside.
 * So this reads the script text for what a direct call would be refused: blocked chords (keys may be spread over
 * several literals), other people's browser windows (their pids, or Chrome, Edge and Brave by name while theirs runs) and secure
 * fields (a token seen as one, or typing next to a password-like target). It catches mistakes, not a script built to
 * hide its target (a pid from `listWindows`, a row number): like the shell, that is not what these guards are for
 * (docs/multi-user.md §0.1).
 */
export function inspectRunScript(
  rawArgs: Readonly<Record<string, unknown>>,
  deps: { readonly foreignPids: ReadonlySet<number>; readonly secureTokens: ReadonlySet<string> },
): { readonly ok: true } | { readonly ok: false; readonly code: string; readonly error: string } {
  const { strings, code } = scanScript(typeof rawArgs.script === "string" ? rawArgs.script : "");
  const names = `${code} ${strings.join(" ")}`;
  if (/\b(hotkey|pressKey|press_key)\b/.test(names)) {
    const chord = findBlockedChord(strings);
    if (chord) {
      return {
        ok: false,
        code: "HOTKEY_BLOCKED",
        error: `Blocked session-level hotkey (${chord}) in the script. Lock-screen, logout, sleep, and shutdown chords are never dispatched.`,
      };
    }
  }
  if (deps.foreignPids.size > 0) {
    const numbers = [...code.matchAll(/\b\d+\b/g)].map((m) => m[0]).concat(strings.filter((s) => /^\d+$/.test(s.trim())));
    const foreignPid = numbers.some((n) => deps.foreignPids.has(Number(n)));
    if (foreignPid || strings.some((s) => /chrom(e|ium)|microsoft edge|msedge|edgemac|brave/i.test(s))) {
      return {
        ok: false,
        code: "FOREIGN_WINDOW",
        error: foreignPid
          ? "That window belongs to someone else using this computer. Leave it alone."
          : "Someone else's browser is running on this computer and a script cannot tell theirs from yours: leave Chrome, Edge and Brave out of scripts. Web pages go through the browser tool (browser_call).",
      };
    }
  }
  const typesText = /\b(typeText|type_text|setValue|set_value)\b/.test(names);
  if (strings.some((s) => deps.secureTokens.has(s)) || (typesText && strings.some((s) => SECURE_HINT.test(s)))) {
    return {
      ok: false,
      code: "SECURE_FIELD_BLOCKED",
      error: "Refused: the script targets a secure/password field. Ask your person to enter credentials directly.",
    };
  }
  return { ok: true };
}

/** How long to wait for a `run_script`: its own wall-time limit (the driver's default 30 s, at most 120 s) and a margin. */
export function scriptWaitMs(args: Readonly<Record<string, unknown>>): number {
  const limit = typeof args.timeout_ms === "number" && args.timeout_ms > 0 ? Math.min(args.timeout_ms, 120_000) : 30_000;
  return limit + 15_000;
}

/** Keeps a `run_script` (the script, its limits and the driver's whole answer) in the evidence folder; its path. */
export function keepScriptLog(evidenceDir: string, args: Readonly<Record<string, unknown>>, resp: McpCallResponse): string | undefined {
  try {
    const dir = join(evidenceDir, "scripts");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `run-script-${Date.now()}-${randomBytes(3).toString("hex")}.json`);
    const { session: _session, ...kept } = args;
    const content = (resp.content ?? []).map((b) => (b.type === "text" ? b.text : `[${b.type}]`));
    writeFileSync(path, `${JSON.stringify({ args: kept, isError: resp.isError === true, content, structuredContent: resp.structuredContent }, null, 2)}\n`);
    return path;
  } catch {
    return undefined;
  }
}

/**
 * Extracts an actual window-observation payload from a `run_steps` response so we never feed `steps[]` echoes or
 * failed/empty observe payloads into `SnapshotTracker.recordObservation` (which would wipe existing `secureFrames`).
 */
export function extractBatchObservation(
  parsed: unknown,
  forwardArgs: Readonly<Record<string, unknown>>,
  steps: readonly NormalizedStep[],
): { readonly payload: unknown; readonly pid?: unknown; readonly windowId?: unknown } | undefined {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const obj = parsed as Record<string, unknown>;
  const obsRaw =
    obj.observe && typeof obj.observe === "object" && !Array.isArray(obj.observe)
      ? (obj.observe as Record<string, unknown>)
      : obj.observation && typeof obj.observation === "object" && !Array.isArray(obj.observation)
        ? (obj.observation as Record<string, unknown>)
        : undefined;
  if (!obsRaw || obsRaw.ok === false || typeof obsRaw.error === "string") return undefined;
  // cua-driver puts the read itself under `state` (`observation: { ok, state: { snapshot_id, pid, window_id, … } }`).
  const state = obsRaw.state && typeof obsRaw.state === "object" && !Array.isArray(obsRaw.state) ? (obsRaw.state as Record<string, unknown>) : undefined;
  return state ? windowObservation(state, forwardArgs, steps) : windowObservation(obsRaw, forwardArgs, steps);
}

function windowObservation(
  obsRaw: Record<string, unknown>,
  forwardArgs: Readonly<Record<string, unknown>>,
  steps: readonly NormalizedStep[],
): { readonly payload: unknown; readonly pid?: unknown; readonly windowId?: unknown } | undefined {
  const hasWindowData =
    Array.isArray(obsRaw.elements) ||
    Array.isArray(obsRaw.rows) ||
    typeof obsRaw.snapshot_id === "string" ||
    typeof obsRaw.tree_markdown === "string" ||
    typeof obsRaw.tree_diff === "string";
  if (!hasWindowData) return undefined;

  const reqObs =
    forwardArgs.observe && typeof forwardArgs.observe === "object" && !Array.isArray(forwardArgs.observe)
      ? (forwardArgs.observe as Record<string, unknown>)
      : undefined;
  let pid: unknown = obsRaw.pid ?? reqObs?.pid ?? forwardArgs.pid;
  let windowId: unknown = obsRaw.window_id ?? reqObs?.window_id ?? forwardArgs.window_id;
  if (pid === undefined && windowId === undefined) {
    const targets = new Map<string, { pid: unknown; windowId: unknown }>();
    for (const s of steps) {
      if (s.args.pid !== undefined || s.args.window_id !== undefined) {
        targets.set(`${String(s.args.pid ?? "_")}:${String(s.args.window_id ?? "_")}`, { pid: s.args.pid, windowId: s.args.window_id });
      }
    }
    if (targets.size === 1) {
      const only = [...targets.values()][0]!;
      pid = only.pid;
      windowId = only.windowId;
    }
  }
  return { payload: obsRaw, pid, windowId };
}

export interface ParsedHealthReport {
  readonly version?: string;
  readonly overall?: "ok" | "degraded" | "failed";
  readonly accessibility?: boolean;
  readonly screenRecording?: boolean;
  readonly hints: readonly string[];
}

const TCC_PERM_CHECKS = new Set(["tcc_accessibility", "tcc_screen_recording"]);

/** Parses `cua-driver`'s `health_report` (`schema_version: "1"`) JSON response. */
export function parseHealthReport(text: string): ParsedHealthReport | undefined {
  try {
    const raw = JSON.parse(text) as {
      driver_version?: unknown;
      overall?: unknown;
      checks?: Array<{ name?: unknown; status?: unknown; message?: unknown; hint?: unknown }>;
    };
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(raw.checks)) return undefined;
    const version = typeof raw.driver_version === "string" && raw.driver_version.trim() ? stripLeadingV(raw.driver_version) : undefined;
    const overall = raw.overall === "ok" || raw.overall === "degraded" || raw.overall === "failed" ? raw.overall : undefined;
    let accessibility: boolean | undefined;
    let screenRecording: boolean | undefined;
    const hints: string[] = [];
    for (const check of raw.checks) {
      if (!check || typeof check !== "object") continue;
      const name = typeof check.name === "string" ? check.name : "";
      const status = typeof check.status === "string" ? check.status : "";
      if (name === "tcc_accessibility") {
        if (status === "pass") accessibility = true;
        else if (status === "fail") accessibility = false;
      } else if (name === "tcc_screen_recording") {
        if (status === "pass") screenRecording = true;
        else if (status === "fail") screenRecording = false;
      }
      // Skip TCC permission checks from raw English hints because Settings renders dedicated localized rows for them.
      if ((status === "fail" || status === "warn") && !TCC_PERM_CHECKS.has(name)) {
        const hint = typeof check.hint === "string" && check.hint.trim() ? check.hint.trim() : typeof check.message === "string" ? check.message.trim() : "";
        if (hint && !hints.includes(hint)) hints.push(hint);
      }
    }
    return { version, overall, accessibility, screenRecording, hints };
  } catch {
    return undefined;
  }
}

export interface ParsedUpdateCheck {
  readonly currentVersion?: string;
  readonly latestVersion?: string;
  readonly updateAvailable: boolean;
}

/** Parses `cua-driver`'s `check_for_update` JSON response. */
export function parseUpdateCheck(text: string): ParsedUpdateCheck | undefined {
  try {
    const raw = JSON.parse(text) as { current_version?: unknown; latest_version?: unknown; update_available?: unknown; error?: unknown };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
    if (raw.error != null || typeof raw.update_available !== "boolean") return undefined;
    const currentVersion = typeof raw.current_version === "string" && raw.current_version.trim() ? stripLeadingV(raw.current_version) : undefined;
    const latestVersion = typeof raw.latest_version === "string" && raw.latest_version.trim() ? stripLeadingV(raw.latest_version) : undefined;
    if (!currentVersion && !latestVersion) return undefined;
    const updateAvailable = raw.update_available === true && Boolean(latestVersion) && latestVersion !== currentVersion;
    return { currentVersion, latestVersion, updateAvailable };
  } catch {
    return undefined;
  }
}
