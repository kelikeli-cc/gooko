// Controlled single-command child-process execution with scoped secret env injection
// and best-effort stdout/stderr redaction.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { userEnv } from "../home.ts";

const MAX_OUTPUT_BYTES = 48 * 1024;
const REDACT_OVERFLOW_BYTES = 2048;
const DEFAULT_TIMEOUT_SEC = 60;
const MAX_TIMEOUT_SEC = 300;
export const MIN_REDACT_LEN = 8;
const MIN_MULTILINE_LINE_LEN = 16;
const PEM_MARKER_RE = /^-{3,}.*-{3,}$/;

interface RedactResult {
  readonly text: string;
  readonly redactedCount: number;
  readonly redactedNames: readonly string[];
}

export interface RunWithSecretsResult {
  readonly ok: boolean;
  readonly exitCode?: number;
  readonly timedOut?: boolean;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly truncated?: boolean;
  readonly secretsUsed?: readonly string[];
  readonly redacted?: boolean;
  readonly code?: "SECRET_NOT_AUTHORIZED" | "INVALID_ARGS";
  readonly missing?: readonly string[];
  readonly error?: string;
}

/**
 * Best-effort redaction for command stdout/stderr against the exact secrets injected into that command.
 * Follows GitHub Actions / 1Password `op run` hardening:
 * - Skips global substring replacement for very short secrets (< 8 chars) to avoid corrupting normal logs/JSON.
 * - Matches raw value plus URL-encoded, Base64 (padded + unpadded), and JSON-escaped derivatives.
 * - Handles multiline secrets (e.g. PEM keys) by redacting the full block plus high-entropy lines (>= 16 chars),
 *   skipping generic `-----BEGIN ...-----` markers.
 * - Replaces longest needles first so shorter fragments never split a longer match.
 */
export function redactSecrets(input: string, secrets: readonly { readonly name: string; readonly value: string }[]): RedactResult {
  if (!input || secrets.length === 0) {
    return { text: input, redactedCount: 0, redactedNames: [] };
  }
  const needles: { needle: string; name: string }[] = [];
  const seenNeedle = new Set<string>();

  const addNeedle = (needle: string, name: string, minLen = MIN_REDACT_LEN) => {
    if (needle.length < minLen || seenNeedle.has(needle)) return;
    seenNeedle.add(needle);
    needles.push({ needle, name });
  };

  for (const secret of secrets) {
    const raw = secret.value.trim();
    if (raw.length < MIN_REDACT_LEN) continue;

    const candidates: string[] = [raw];
    if (raw.includes("\n")) {
      for (const line of raw.split(/\r?\n/)) {
        const trimmedLine = line.trim();
        if (trimmedLine.length >= MIN_MULTILINE_LINE_LEN && !PEM_MARKER_RE.test(trimmedLine)) {
          candidates.push(trimmedLine);
        }
      }
    }

    for (const candidate of candidates) {
      addNeedle(candidate, secret.name);
      try {
        const urlEncoded = encodeURIComponent(candidate);
        if (urlEncoded !== candidate) addNeedle(urlEncoded, secret.name);
      } catch {}
      const b64 = Buffer.from(candidate, "utf8").toString("base64");
      addNeedle(b64, secret.name);
      const b64NoPad = b64.replace(/=+$/, "");
      if (b64NoPad !== b64) addNeedle(b64NoPad, secret.name);
      const jsonEscaped = JSON.stringify(candidate).slice(1, -1);
      if (jsonEscaped !== candidate) addNeedle(jsonEscaped, secret.name);
    }
  }

  if (needles.length === 0) {
    return { text: input, redactedCount: 0, redactedNames: [] };
  }

  // Longest needles first so partial variants never preempt the full secret.
  needles.sort((a, b) => b.needle.length - a.needle.length);

  let text = input;
  let redactedCount = 0;
  const hitNames = new Set<string>();

  for (const { needle, name } of needles) {
    if (!text.includes(needle)) continue;
    const parts = text.split(needle);
    redactedCount += parts.length - 1;
    hitNames.add(name);
    text = parts.join(`[REDACTED:${name}]`);
  }

  return {
    text,
    redactedCount,
    redactedNames: [...hitNames],
  };
}

/** Shells that read a command the way an agent writes one (POSIX syntax); a login shell outside these is skipped. */
const POSIX_SHELLS = new Set(["zsh", "bash", "ksh", "sh", "dash"]);
/** These take `-l` (read the login profile, where PATH is set) together with `-c`. */
const LOGIN_FLAG_SHELLS = new Set(["zsh", "bash", "ksh"]);

/**
 * The shell a secret-scoped command runs in and its arguments: the account's login shell (`SHELL`, as src/home.ts
 * gives it), then zsh, bash and sh, the first that exists. `-lc` where the shell takes it, else `-c`.
 */
export function secretShell(command: string, login = userEnv().SHELL, exists: (path: string) => boolean = existsSync): { shell: string; args: string[] } {
  if (process.platform === "win32") return { shell: "cmd.exe", args: ["/c", command] };
  const own = login && POSIX_SHELLS.has(basename(login)) ? [login] : [];
  const shell = [...own, "/bin/zsh", "/bin/bash"].find((path) => exists(path)) ?? "/bin/sh";
  return { shell, args: [LOGIN_FLAG_SHELLS.has(basename(shell)) ? "-lc" : "-c", command] };
}

/** Spawns a single shell command with scoped secret env vars and redacts stdout/stderr before returning. */
export async function executeCommandWithSecrets(input: {
  readonly command: string;
  readonly cwd: string;
  readonly baseEnv: NodeJS.ProcessEnv;
  readonly resolved: readonly { readonly name: string; readonly value: string }[];
  readonly timeoutSec?: number;
}): Promise<RunWithSecretsResult> {
  const childEnv: NodeJS.ProcessEnv = { ...input.baseEnv };
  for (const item of input.resolved) {
    if (item.value.includes("\0")) {
      return { ok: false, code: "INVALID_ARGS", error: `Secret ${item.name} contains invalid null byte` };
    }
    childEnv[item.name] = item.value;
  }

  const timeoutMs = Math.max(1, Math.min(MAX_TIMEOUT_SEC, Math.round(input.timeoutSec ?? DEFAULT_TIMEOUT_SEC))) * 1000;
  const { shell, args } = secretShell(input.command);
  // Collect slightly past MAX_OUTPUT_BYTES so a secret straddling the cap boundary is redacted before clipping.
  const collectCap = MAX_OUTPUT_BYTES + REDACT_OVERFLOW_BYTES;

  const execResult = await new Promise<{ exitCode: number; timedOut: boolean; stdout: string; stderr: string; truncated: boolean }>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(shell, args, {
        cwd: input.cwd,
        env: childEnv,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      resolve({ exitCode: 1, timedOut: false, stdout: "", stderr: msg, truncated: false });
      return;
    }

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const collect = (target: Buffer[], chunk: Buffer) => {
      if (totalBytes + chunk.length > MAX_OUTPUT_BYTES) {
        truncated = true;
      }
      if (totalBytes >= collectCap) {
        return;
      }
      const remaining = collectCap - totalBytes;
      if (chunk.length > remaining) {
        target.push(chunk.subarray(0, remaining));
        totalBytes += remaining;
      } else {
        target.push(chunk);
        totalBytes += chunk.length;
      }
    };

    child.stdout?.on("data", (chunk: Buffer) => collect(outChunks, chunk));
    child.stderr?.on("data", (chunk: Buffer) => collect(errChunks, chunk));

    const killGroup = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        if (process.platform !== "win32") process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {}
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), 2_000).unref();
    }, timeoutMs);
    timer.unref();

    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code,
        timedOut,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        truncated,
      });
    };

    child.on("error", (err) => {
      errChunks.push(Buffer.from(err.message, "utf8"));
      finish(1);
    });
    child.on("close", (code) => finish(typeof code === "number" ? code : 1));
  });

  const outRedacted = redactSecrets(execResult.stdout, input.resolved);
  const errRedacted = redactSecrets(execResult.stderr, input.resolved);
  const anyRedacted = outRedacted.redactedCount + errRedacted.redactedCount > 0;
  const clipUtf8 = (text: string, maxBytes: number): string => {
    const buf = Buffer.from(text, "utf8");
    return buf.length <= maxBytes ? text : buf.subarray(0, maxBytes).toString("utf8");
  };
  let stdout = outRedacted.text;
  let stderr = errRedacted.text;
  if (execResult.truncated || Buffer.byteLength(stdout, "utf8") + Buffer.byteLength(stderr, "utf8") > MAX_OUTPUT_BYTES) {
    stdout = clipUtf8(stdout, MAX_OUTPUT_BYTES);
    const remainingForErr = Math.max(0, MAX_OUTPUT_BYTES - Buffer.byteLength(stdout, "utf8"));
    stderr = clipUtf8(stderr, remainingForErr);
  }

  return {
    ok: execResult.exitCode === 0 && !execResult.timedOut,
    exitCode: execResult.exitCode,
    ...(execResult.timedOut ? { timedOut: true } : {}),
    stdout,
    stderr,
    ...(execResult.truncated ? { truncated: true } : {}),
    secretsUsed: input.resolved.map((s) => s.name),
    ...(anyRedacted ? { redacted: true } : {}),
  };
}
