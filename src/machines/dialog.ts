// What the `machine_…` tools (extensions/machine-tools.ts) ask the server for: a command, a file, a copy, on one of the
// person's machines. A failure of the work itself is an answer (`error`, with Node's code when it has one); a machine
// that cannot be used throws.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, posix, resolve } from "node:path";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { FileError, Result } from "@earendil-works/pi-durable/env";
import type { RemoteExecutionEnv } from "@earendil-works/pi-env";
import { makeParamHelpers } from "../gooko/helpers.ts";
import { expandPath } from "../settings.ts";
import type { ConversationRow } from "../store.ts";
import type { Machines } from "./machines.ts";

/** What a command answers: the end of what it printed (more than a tool result shows, when there is more), and where all of it is. */
export interface MachineCommandResult {
  readonly output: string;
  /** The file on that machine with everything it printed. */
  readonly file?: string;
  /** `exit` with its code, or why it has none. */
  readonly end: number | "timeout" | "unknown";
  /** What is known of an `unknown` end (not `error`: the call was answered). */
  readonly why?: string;
}

/** More than a tool result shows (Pi cuts at 2,000 lines or 50 KB), so that the cut is made in one place. */
const TAIL = { maxBytes: 100 * 1024, maxLines: 3_000 };
const SPILL = { afterBytes: 50 * 1024, afterLines: 2_000 };
const MAX_FILE_BYTES = 10 * 2 ** 20;
const COPY_PIECE = 4 * 2 ** 20;
/** A machine that went away is not waited for to take a part of a copy back. */
const CLEAN_UP_MS = 5_000;
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 3_600;

export async function handleMachineDialog(
  ctx: { readonly machines: Machines },
  row: ConversationRow,
  method: string,
  input: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<unknown> {
  const { need, str } = makeParamHelpers(input);
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  return await ctx.machines.use(row.userId, { id: need("machineId"), name: need("machine") }, async (env) => {
    /** As that machine means it: `~` and relative ones start at the home of its account. */
    const path = async (key: string) => must(await env.absolutePath(need(key), context));
    switch (method) {
      case "machine_path":
        return { path: await path("path") };
      case "machine_bash":
        return await run(env, need("command"), { cwd: str("cwd"), timeout: Number(input.timeout) }, context);
      case "machine_read":
        return await read(env, await path("path"), context);
      case "machine_write":
      case "machine_edit": {
        const content = str("content");
        if (content === undefined) throw new Error("content is required");
        const file = await path("path");
        const made = method === "machine_write" ? await env.createDir(posix.dirname(file), { recursive: true }, context) : undefined;
        if (made && !made.ok) return failed(made.error);
        const written = await env.writeFile(file, content, context);
        return written.ok ? { ok: true } : failed(written.error);
      }
      case "machine_copy":
        return input.direction === "from_machine"
          ? await copyFrom(env, await path("source"), here(row, need("destination")), context)
          : await copyTo(env, here(row, need("source")), await path("destination"), context);
      default:
        throw new Error(`unknown method ${method}`);
    }
  });
}

const here = (row: ConversationRow, path: string) => resolve(row.cwd, expandPath(path));

const failed = (error: FileError) => ({ error: error.message, code: error.code === "not_found" ? "ENOENT" : error.code });

function must<T>(result: Result<T, Error>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

async function run(
  env: RemoteExecutionEnv,
  command: string,
  asked: { readonly cwd: string | undefined; readonly timeout: number },
  context: Context,
): Promise<MachineCommandResult> {
  let output = "";
  const result = await env.exec(
    command,
    {
      ...(asked.cwd ? { cwd: asked.cwd } : {}),
      timeout: asked.timeout > 0 ? Math.min(asked.timeout, MAX_TIMEOUT_S) : DEFAULT_TIMEOUT_S,
      spill: SPILL,
      // Nobody watches it run: it is sent once, at the end.
      window: { ...TAIL, minIntervalMs: MAX_TIMEOUT_S * 1_000, bytesPerSecond: 2 ** 20 },
      onOutput: (text, _context, { skipped }) => {
        output = skipped ? text : output + text;
        if (output.length > TAIL.maxBytes * 2) output = output.slice(-TAIL.maxBytes);
      },
    },
    context,
  );
  if (result.ok) return { output, end: result.value.exitCode, ...(result.value.spillPath ? { file: result.value.spillPath } : {}) };
  const { code, message, spillPath } = result.error;
  return { output, ...(spillPath ? { file: spillPath } : {}), ...(code === "timeout" ? { end: "timeout" } : { end: "unknown", why: message }) };
}

async function read(env: RemoteExecutionEnv, path: string, context: Context) {
  // Asked of the opened file: `fileInfo` of a link is the link's own.
  const opened = await env.openBinaryReader(path, undefined, context);
  if (!opened.ok) return failed(opened.error);
  const reader = opened.value;
  try {
    const info = await reader.info(context);
    if (!info.ok) return failed(info.error);
    if (info.value.size > MAX_FILE_BYTES)
      return {
        error: `${path} is ${Math.round(info.value.size / 2 ** 20)} MB, too large to read whole: take the part you need with machine_bash.`,
        code: "EFBIG",
      };
    const bytes = await reader.read(0, MAX_FILE_BYTES, context);
    return bytes.ok ? { data: Buffer.from(bytes.value).toString("base64") } : failed(bytes.error);
  } finally {
    await reader.close(BACKGROUND_CONTEXT);
  }
}

/** A copy is made beside its place and moved there once whole: one cut off leaves what was there before. */
const partOf = (path: string) => `${path}.${randomUUID().slice(0, 8)}.part`;

async function copyTo(env: RemoteExecutionEnv, from: string, to: string, context: Context) {
  // Not to wait for the writer of a named pipe.
  const file = await open(from, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error(`${from} is not a file: pack a folder first (tar)`);
    // Where a link leads: moved onto the link itself, the copy would take its place.
    const real = await env.canonicalPath(to, context);
    const place = real.ok ? real.value : to;
    const there = await env.fileInfo(place, context);
    const target = there.ok && there.value.kind === "directory" ? posix.join(place, basename(from)) : place;
    must(await env.createDir(posix.dirname(target), { recursive: true }, context));
    const part = partOf(target);
    try {
      must(await env.writeFile(part, "", context));
      const piece = Buffer.allocUnsafe(COPY_PIECE);
      let size = 0;
      for (;;) {
        const { bytesRead } = await file.read(piece, 0, COPY_PIECE, size);
        if (bytesRead === 0) break;
        must(await env.appendFile(part, piece.subarray(0, bytesRead), context));
        size += bytesRead;
      }
      must(await env.renameFile(part, target, context));
      return { ok: true, path: target, bytes: size };
    } catch (error) {
      await env.remove(part, { force: true }, withAbortSignal(AbortSignal.timeout(CLEAN_UP_MS), BACKGROUND_CONTEXT));
      throw error;
    }
  } finally {
    await file.close();
  }
}

async function copyFrom(env: RemoteExecutionEnv, from: string, to: string, context: Context) {
  const reader = must(await env.openBinaryReader(from, undefined, context));
  try {
    const place = await realpath(to).catch(() => to);
    const folder = await stat(place).then(
      (info) => info.isDirectory(),
      () => false,
    );
    const target = folder ? join(place, posix.basename(from)) : place;
    await mkdir(dirname(target), { recursive: true });
    const part = partOf(target);
    const file = await open(part, "wx");
    try {
      let size = 0;
      for (;;) {
        const bytes = must(await reader.read(size, COPY_PIECE, context));
        if (bytes.length === 0) break;
        await file.writeFile(bytes);
        size += bytes.length;
      }
      await file.close();
      await rename(part, target);
      return { ok: true, path: target, bytes: size };
    } catch (error) {
      await file.close().catch(() => undefined);
      await rm(part, { force: true });
      throw error;
    }
  } finally {
    await reader.close(BACKGROUND_CONTEXT);
  }
}
