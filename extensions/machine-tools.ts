// Pi bridge tools that work on another computer of the person's (src/machines/dialog.ts answers). Reading, editing and
// writing are Pi's own tools with that computer's files under them, so they take and say what the local ones do.
import {
  createEditToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  defineTool,
  formatSize,
  truncateTail,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { sniffRasterImageMime } from "../src/files/types.ts";
import type { MachineCommandResult } from "../src/machines/dialog.ts";
import { sameName } from "../src/machines/saved.ts";
import type { HostCall, JsonWrap } from "./host.ts";

type Refused = { readonly error?: string; readonly code?: string };

/** A machine as the agent knew it when it started. */
export interface KnownMachine {
  readonly id: string;
  readonly name: string;
}

export function createMachineTools(host: HostCall, json: JsonWrap, machines: readonly KnownMachine[]) {
  const names = machines.map(({ name }) => `"${name}"`).join(", ");
  const machine = Type.String({ description: `Which one, by name: ${names}` });
  const PATHS = "Paths are that machine's: absolute, or from the home folder there.";

  const ask = async <T extends object>(
    method: string,
    payload: { readonly machine: string; readonly [key: string]: unknown },
    signal: AbortSignal | undefined,
  ): Promise<T> => {
    // Names may change hands while this agent runs; the machine it means does not.
    const known = machines.find(({ name }) => sameName(name) === sameName(payload.machine));
    if (!known) throw new Error(`No machine is called "${payload.machine}". Your person's machines: ${names}.`);
    const answer = await host<T & Refused>(method, { ...payload, machineId: known.id }, signal);
    if (signal?.aborted) throw new Error("Operation aborted");
    if (!answer) throw new Error("Gooko's server did not answer");
    if (answer.error !== undefined) throw Object.assign(new Error(answer.error), { code: answer.code });
    return answer;
  };

  /** One of Pi's file tools at work on `name`: it asks for the file once, to see that it is there and to read it. */
  const files = (name: string, signal: AbortSignal | undefined) => {
    const read = new Map<string, Promise<Buffer>>();
    const readFile = (path: string) => {
      const file = read.get(path) ?? ask<{ data: string }>("machine_read", { machine: name, path }, signal).then(({ data }) => Buffer.from(data, "base64"));
      read.set(path, file);
      return file;
    };
    return {
      readFile,
      access: async (path: string) => void (await readFile(path)),
      detectImageMimeType: async (path: string) => sniffRasterImageMime(await readFile(path)),
      put: async (method: "machine_write" | "machine_edit", path: string, content: string) =>
        void (await ask(method, { machine: name, path, content }, signal)),
    };
  };

  /** Pi's tools would put `~` and a relative path on this computer. */
  const placed = async <T extends { machine: string; path: string }>({ machine: name, ...input }: T, signal: AbortSignal | undefined) => {
    if (input.path.startsWith("/")) return input;
    return { ...input, path: (await ask<{ path: string }>("machine_path", { machine: name, path: input.path }, signal)).path };
  };

  const pi = { read: createReadToolDefinition("/"), edit: createEditToolDefinition("/"), write: createWriteToolDefinition("/") };

  return [
    defineTool({
      name: "machine_bash",
      label: "Run on another computer",
      description:
        "Run a shell command on another computer of your person's, as them: only when they want something done or looked up there, or over its network. Everything else you do is on the computer Gooko runs on. " +
        "It runs there or, when that computer is offline, not at all: say so then, and do not run it here instead. " +
        `Returns stdout and stderr, cut to the last ${DEFAULT_MAX_LINES} lines or ${DEFAULT_MAX_BYTES / 1024}KB; the whole output is then in a file there. They may be using that computer: leave what you did not start alone.`,
      executionMode: "sequential",
      parameters: Type.Object({
        machine,
        description: Type.String({ description: "What this command does, in a few words, in the language your person writes in. Shown to them." }),
        command: Type.String({ description: "Shell command to execute" }),
        cwd: Type.Optional(Type.String({ description: "Folder there to run it in (default: the home folder)" })),
        timeout: Type.Optional(Type.Number({ description: "Stopped after this many seconds (default 120, at most 3600)" })),
      }),
      async execute(_id, { description: _shown, ...params }, signal) {
        const result = await ask<MachineCommandResult>("machine_bash", params, signal);
        const text = said(params.machine, result);
        if (result.end !== 0) throw new Error(text);
        return { content: [{ type: "text" as const, text }], details: undefined };
      },
    }),
    defineTool({
      name: "machine_read",
      label: "Read on another computer",
      description: `Read a file on another computer of your person's (see machine_bash): text, with offset and limit for a long one, or an image. ${PATHS}`,
      parameters: Type.Object({ machine, ...pi.read.parameters.properties }),
      async execute(id, params, signal, _onUpdate, ctx) {
        const { readFile, access, detectImageMimeType } = files(params.machine, signal);
        const tool = createReadToolDefinition("/", { operations: { readFile, access, detectImageMimeType } });
        return await tool.execute(id, await placed(params, signal), signal, undefined, ctx);
      },
    }),
    defineTool({
      name: "machine_edit",
      label: "Edit on another computer",
      description: `Change a text file on another computer of your person's by exact replacement, as edit does here. ${PATHS}`,
      executionMode: "sequential",
      parameters: Type.Object({ machine, ...pi.edit.parameters.properties }),
      async execute(id, params, signal, _onUpdate, ctx) {
        const { readFile, access, put } = files(params.machine, signal);
        const tool = createEditToolDefinition("/", { operations: { readFile, access, writeFile: (path, content) => put("machine_edit", path, content) } });
        return await tool.execute(id, await placed(params, signal), signal, undefined, ctx);
      },
    }),
    defineTool({
      name: "machine_write",
      label: "Write on another computer",
      description: `Create or overwrite a text file on another computer of your person's; its folders are made. ${PATHS}`,
      executionMode: "sequential",
      parameters: Type.Object({ machine, ...pi.write.parameters.properties }),
      async execute(id, params, signal, _onUpdate, ctx) {
        const { put } = files(params.machine, signal);
        const operations = { mkdir: async () => undefined, writeFile: (path: string, content: string) => put("machine_write", path, content) };
        const tool = createWriteToolDefinition("/", { operations });
        return await tool.execute(id, await placed(params, signal), signal, undefined, ctx);
      },
    }),
    defineTool({
      name: "machine_copy",
      label: "Copy between computers",
      description:
        "Copy one file, of any kind and size, between the computer Gooko runs on (where your other tools work) and another computer of your person's. An existing file is replaced. For a folder, pack it first.",
      executionMode: "sequential",
      parameters: Type.Object({
        machine,
        direction: Type.Union([Type.Literal("to_machine"), Type.Literal("from_machine")]),
        source: Type.String({ description: "The file, on the computer it is on now" }),
        destination: Type.String({ description: "Where it goes on the other: a file path, or a folder that exists" }),
      }),
      async execute(_id, params, signal) {
        return json(await ask("machine_copy", params, signal));
      },
    }),
  ];
}

const WHY_NO_CODE = {
  timeout: "Stopped: it ran into its time limit",
  unknown: "Nobody knows how it ended, or whether it did all of its work",
} as const;

/** What a command printed, and where the rest is, as bash says it here. */
function said(machine: string, { output, file, end, why }: MachineCommandResult): string {
  const { content, truncated } = truncateTail(output);
  const notes = [
    ...(truncated ? [`[Showing the last ${formatSize(Buffer.byteLength(content))} of the output.${file ? ` Full output on ${machine}: ${file}` : ""}]`] : []),
    ...(end === 0 ? [] : [typeof end === "number" ? `Command exited with code ${end}` : `${WHY_NO_CODE[end]}${why ? `: ${why}` : ""}`]),
  ];
  return [content.trimEnd() || "(no output)", ...notes].join("\n\n");
}
