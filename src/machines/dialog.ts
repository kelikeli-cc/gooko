// What the `machine_…` tools (extensions/machine-tools.ts) ask the server for: a command, a file, a copy, on one of the
// person's machines. A failure of the work itself is an answer (`error`, with Node's code when it has one); a machine
// that cannot be used throws.
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/chord/context";
import type { FileError, Result } from "@earendil-works/pi-durable/env";
import type { ConversationRow } from "../store.ts";
import type { Machine, Machines } from "./machines.ts";

/** What a command answers: the end of what it printed, and where all of it is when that is more. */
export interface MachineCommandResult {
  readonly output: string;
  /** Something came before `output`. */
  readonly cut: boolean;
  /** The file on that machine with everything it printed. */
  readonly file?: string;
  /** `exit` with its code, or why it has none. */
  readonly end: number | "timeout" | "stopped" | "unknown";
  /** What is known of an `unknown` end (not `error`: the call was answered). */
  readonly why?: string;
}

/** More than a tool result shows (Pi cuts at 2,000 lines or 50 KB), so that the cut is made in one place. */
const TAIL = { maxBytes: 100 * 1024, maxLines: 3_000 };
const SPILL = { afterBytes: 50 * 1024, afterLines: 2_000 };
const MAX_FILE_BYTES = 10 * 2 ** 20;
const COPY_PIECE = 4 * 2 ** 20;
const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 3_600;

export async function handleMachineDialog(
  ctx: { readonly machines: Machines },
  row: ConversationRow,
  method: string,
  input: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<unknown> {
  const need = (key: string): string => {
    const value = input[key];
    if (typeof value !== "string" || !value) throw new Error(`${key} is required`);
    return value;
  };
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  return await ctx.machines.use(row.userId, need("machine"), async (machine) => {
    const path = (key: string) => onMachine(machine, need(key));
    switch (method) {
      case "machine_info":
        return { home: machine.home, platform: machine.platform };
      case "machine_bash":
        return await run(machine, need("command"), input, context);
      case "machine_read":
        return await read(machine, path("path"), context);
      case "machine_write":
      case "machine_edit": {
        if (typeof input.content !== "string") throw new Error("content is required");
        const file = path("path");
        const made = method === "machine_write" ? await machine.env.createDir(posix.dirname(file), { recursive: true }, context) : undefined;
        if (made && !made.ok) return failed(made.error);
        const written = await machine.env.writeFile(file, input.content, context);
        return written.ok ? { ok: true } : failed(written.error);
      }
      case "machine_copy":
        return input.direction === "from_machine"
          ? await copyFrom(machine, path("source"), here(row, need("destination")), context)
          : await copyTo(machine, here(row, need("source")), path("destination"), context);
      default:
        throw new Error(`unknown method ${method}`);
    }
  });
}

/** A path as that machine means it: `~` and relative ones start at the home of its account. */
const onMachine = (machine: Machine, path: string) => posix.resolve(machine.home, path.replace(/^~(?=\/|$)/, "."));
const here = (row: ConversationRow, path: string) =>
  /^~(?=\/|$)/.test(path) ? join(homedir(), path.slice(1)) : join(path.startsWith("/") ? "" : row.cwd, path);

const failed = (error: FileError) => ({ error: error.message, code: error.code === "not_found" ? "ENOENT" : error.code });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

function must<T>(result: Result<T, Error>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

async function run(machine: Machine, command: string, input: Readonly<Record<string, unknown>>, context: Context): Promise<MachineCommandResult> {
  const asked = Number(input.timeout);
  const timeout = asked > 0 ? Math.min(asked, MAX_TIMEOUT_S) : DEFAULT_TIMEOUT_S;
  let output = "";
  let cut = false;
  const result = await machine.env.exec(
    command,
    {
      ...(typeof input.cwd === "string" && input.cwd ? { cwd: onMachine(machine, input.cwd) } : {}),
      timeout,
      spill: SPILL,
      window: { ...TAIL, minIntervalMs: 1_000, bytesPerSecond: 2 ** 20 },
      onOutput: (text, _context, { skipped }) => {
        output = skipped ? text : output + text;
        cut ||= skipped !== undefined;
        if (output.length <= TAIL.maxBytes * 2) return;
        output = output.slice(-TAIL.maxBytes);
        cut = true;
      },
    },
    context,
  );
  const said = { output, cut };
  if (result.ok) return { ...said, end: result.value.exitCode, ...(result.value.spillPath ? { file: result.value.spillPath } : {}) };
  const { code, message, spillPath } = result.error;
  const end = code === "timeout" ? "timeout" : code === "aborted" ? "stopped" : "unknown";
  return { ...said, end, ...(spillPath ? { file: spillPath } : {}), ...(end === "unknown" ? { why: message } : {}) };
}

async function read(machine: Machine, path: string, context: Context) {
  const info = await machine.env.fileInfo(path, context);
  if (!info.ok) return failed(info.error);
  if (info.value.size > MAX_FILE_BYTES)
    return {
      error: `${path} is ${Math.round(info.value.size / 2 ** 20)} MB, too large to read whole: take the part you need with machine_bash.`,
      code: "EFBIG",
    };
  const bytes = await machine.env.readBinaryFile(path, context);
  return bytes.ok ? { data: Buffer.from(bytes.value).toString("base64") } : failed(bytes.error);
}

/** A copy is made beside its place and moved there once whole: one cut off leaves what was there before. */
const partOf = (path: string) => `${path}.${randomUUID().slice(0, 8)}.part`;

async function copyTo(machine: Machine, from: string, to: string, context: Context) {
  const { env } = machine;
  const file = await open(from, "r");
  try {
    if (!(await file.stat()).isFile()) throw new Error(`${from} is not a file: pack a folder first (tar)`);
    const there = await env.fileInfo(to, context);
    const target = there.ok && there.value.kind === "directory" ? posix.join(to, basename(from)) : to;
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
      await env.remove(part, { force: true }, BACKGROUND_CONTEXT);
      throw error;
    }
  } finally {
    await file.close();
  }
}

async function copyFrom(machine: Machine, from: string, to: string, context: Context) {
  const reader = must(await machine.env.openBinaryReader(from, undefined, context));
  try {
    const folder = await stat(to).then(
      (info) => info.isDirectory(),
      () => false,
    );
    const target = folder ? join(to, posix.basename(from)) : to;
    await mkdir(dirname(target), { recursive: true });
    const part = partOf(target);
    const file = await open(part, "wx");
    try {
      let size = 0;
      for (;;) {
        const bytes = must(await reader.read(size, COPY_PIECE, context));
        if (bytes.length === 0) break;
        await file.write(bytes);
        size += bytes.length;
      }
      await file.close();
      await rename(part, target);
      return { ok: true, path: target, bytes: size };
    } catch (error) {
      await file.close().catch(() => undefined);
      await rm(part, { force: true });
      throw new Error(messageOf(error));
    }
  } finally {
    await reader.close(BACKGROUND_CONTEXT);
  }
}
