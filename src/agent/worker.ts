// The process of one conversation's agent. Gooko's server (src/agent/process.ts) starts it and talks to it over stdin and
// stdout; what the two say is in channel.ts.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { type AgentSessionServices, createAgentSessionServices, createMcpExtension, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import gooko from "../../extensions/gooko-bridge.ts";
import { connectHost } from "../../extensions/host.ts";
import { skillDirs, skillsByHand } from "../../extensions/skill-precedence.ts";
import { jsonLines } from "../jsonl.ts";
import { clearCatalogLock } from "./catalog-lock.ts";
import type { AgentCommand, AgentOptions, AnswerOf, CommandOf, CommandType, FromAgent, ToAgent } from "./channel.ts";
import { messageOf } from "./core.ts";
import { durableTools } from "./durable-tools.ts";
import { dropStore, storeOf } from "./import.ts";
import { holdAlone } from "./lock.ts";
import { Session } from "./session.ts";
import { chooseStartModel } from "./start-model.ts";

/** What the resource loader calls the extension given to it as `gooko`. */
const GOOKO = "<inline:gooko>";
const CATALOG_MS = 15_000;
/** Less than the server waits before it kills the process (`AgentProcess.stop`). */
const LAST_WORDS_MS = 4_000;

/** stdout carries the channel alone: whatever else writes there (an extension's console.log) goes to stderr. */
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;
const send = (message: FromAgent) => void write(`${JSON.stringify(message)}\n`);

// What the commands it runs see. The proxy and the cache are this process's own business: a script must not find them.
process.env.PI_CODING_AGENT = "true";
process.env.AI_AGENT = "pi";
delete process.env.NODE_USE_ENV_PROXY;
delete process.env.NODE_COMPILE_CACHE;
process.emitWarning = () => {};
// A promise an extension forgot about is no reason to cut a turn off.
process.on("unhandledRejection", (error) => console.error("unhandled rejection:", error));

/** Nobody answers any more. */
let ending = false;
/** What the extensions ask the server and have no answer to yet. */
const asked = new Map<string, (answer: unknown) => void>();
connectHost({
  log: (line) => send({ type: "log", line }),
  ask(method, payload, signal) {
    if (ending || signal?.aborted) return Promise.resolve(undefined);
    const id = randomUUID();
    return new Promise((done) => {
      const finish = (answer: unknown) => {
        signal?.removeEventListener("abort", giveUp);
        asked.delete(id);
        done(answer);
      };
      const giveUp = () => {
        send({ type: "host_drop", id });
        finish(undefined);
      };
      signal?.addEventListener("abort", giveUp, { once: true });
      asked.set(id, finish);
      send({ type: "host_call", id, method, payload });
    });
  },
});

async function services(options: AgentOptions, cwd: string): Promise<AgentSessionServices> {
  const builtin = { replaceable: true, builtin: true } as const;
  const bare = options.personal === false;
  const created = await createAgentSessionServices({
    cwd,
    // A project's own settings and extensions are not Gooko's to trust.
    settingsManager: SettingsManager.create(cwd, undefined, { projectTrusted: false }),
    modelRuntimeSignal: AbortSignal.timeout(CATALOG_MS),
    resourceLoaderOptions: {
      additionalExtensionPaths: [...(options.extensions ?? [])],
      additionalSkillPaths: [...(options.skills ?? [])],
      additionalPromptTemplatePaths: [...(options.prompts ?? [])],
      noThemes: true,
      ...(bare ? { noExtensions: true, noSkills: true, noPromptTemplates: true } : {}),
      ...(options.contextFiles === false ? { noContextFiles: true } : {}),
      ...(options.mcp === false ? { disabledBuiltinExtensions: ["mcp"] } : {}),
      ...(options.appendSystemPrompt ? { appendSystemPrompt: [options.appendSystemPrompt] } : {}),
      extensionFactories: [
        { name: "gooko", factory: gooko },
        { name: "durable-tools", factory: durableTools, ...builtin },
        { name: "mcp", factory: createMcpExtension(), ...builtin },
      ],
      // Gooko's own has its say first: the system prompt ends with what the others add.
      extensionsOverride: (loaded) => ({
        ...loaded,
        extensions: loaded.extensions.toSorted((a, b) => Number(b.path === GOOKO) - Number(a.path === GOOKO)),
      }),
    },
  });
  const { errors } = created.resourceLoader.getExtensions();
  const problems = [
    ...created.diagnostics.map(({ type, message }) => ({ fatal: type === "error", message })),
    ...errors.map(({ path, error }) => ({ fatal: true, message: `Failed to load extension "${path}": ${error}` })),
  ];
  for (const { message } of problems) console.error(message);
  if (problems.some(({ fatal }) => fatal)) process.exit(1);
  return created;
}

async function main(): Promise<void> {
  const cwd = process.cwd();
  const options = JSON.parse(process.argv[2] ?? "{}") as AgentOptions;
  holdAlone(join(options.sessionDir, "agent.lock"));
  await clearCatalogLock(getAgentDir());
  const parts = await services(options, cwd);
  const id = randomUUID();
  const file = options.sessionFile ? await storeOf(options.sessionFile) : join(options.sessionDir, `${id}.sqlite`);
  // The server hears of the file once this has started: one of a start that failed would be made again at each try.
  const discard = (error: unknown) => {
    if (file !== options.sessionFile) dropStore(file);
    throw error;
  };
  const session = await Session.open({
    file,
    cwd,
    id,
    services: parts,
    tools: options,
    goesOn: options.goesOn,
    emit: send,
    onProblem: (error) => console.error(error),
    skillsByHand: (loaded) => skillsByHand(loaded, skillDirs(cwd)),
    onBroken(error) {
      console.error("The store of this conversation cannot go on:", error);
      process.exit(1);
    },
  }).catch(discard);
  await chooseStartModel(session, parts, options).catch(discard);

  async function end(exitCode: number): Promise<void> {
    if (ending) return;
    ending = true;
    // What does not end by then is cut off, as in a crash: the next start picks up what is stored.
    setTimeout(() => process.exit(exitCode), LAST_WORDS_MS);
    const dismiss = () => {
      for (const answer of [...asked.values()]) answer(undefined);
    };
    await session.close(dismiss).catch((error) => console.error(error));
    // `exit` drops what the pipe has not taken yet.
    await new Promise((sent) => write("", sent));
    process.exit(exitCode);
  }
  for (const [signal, exitCode] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    // A second one is a request not to wait.
    process.on(signal, () => (ending ? process.exit(exitCode) : void end(exitCode)));
  }

  // The server is gone without a word: what the turn has so far is still to be stored.
  for (const pipe of [process.stdout, process.stderr]) pipe.on("error", () => void end(0));

  void parts.modelRuntime.refresh({ signal: AbortSignal.timeout(CATALOG_MS) }).catch(() => undefined);
  await session.start(({ extensionPath, event, error }) => send({ type: "extension_error", extensionPath, event, error }));
  process.stdin.on(
    "data",
    jsonLines((line) => {
      const message = JSON.parse(line) as ToAgent;
      if (message.type === "host_answer") asked.get(message.id)?.(message.answer);
      else void handle(session, parts, message);
    }),
  );
  process.stdin.on("end", () => void end(0));
}

async function handle(session: Session, services: AgentSessionServices, command: AgentCommand & { readonly id: string }): Promise<void> {
  const { id } = command;
  let answered = false;
  const answer = (data: unknown) => {
    if (!answered) send({ type: "response", id, data });
    answered = true;
  };
  try {
    if (command.type === "prompt") {
      const { message, images, queue, answers } = command;
      await session.prompt(message, { images, queue, answers, source: "rpc", taken: (disposition) => answer({ disposition }) });
    } else if (command.type === "go_on") await session.goOn(command.time, (goesOn) => answer({ goesOn }));
    else answer(await (HANDLERS[command.type] as Handler<CommandType>)(command, session, services));
  } catch (error) {
    if (answered) console.error(error);
    else send({ type: "response", id, error: messageOf(error) });
  }
}

type Handler<T extends CommandType> = (command: CommandOf<T>, session: Session, services: AgentSessionServices) => AnswerOf<T> | Promise<AnswerOf<T>>;

const HANDLERS: { readonly [T in Exclude<CommandType, "prompt" | "go_on">]: Handler<T> } = {
  abort: (_command, session) => session.stop(),
  arrange_queue: ({ order }, session) => session.arrangeQueue(order),
  clear_queue: async (_command, session) => ({ withdrawn: await session.clearQueue() }),
  get_entries: ({ since }, { transcript }) => ({ entries: (since !== undefined && transcript.since(since)) || transcript.getEntries() }),
  get_models: (_command, _session, { modelRuntime }) => ({ models: modelRuntime.getAvailableSnapshot() }),
  get_state: (_command, session) => ({
    model: session.choice.model,
    thinkingLevel: session.choice.thinkingLevel,
    isStreaming: session.isStreaming,
    isCompacting: session.isCompacting,
    restsOn: session.restsOn,
    waiting: session.waiting,
    sessionFile: session.transcript.file,
  }),
  async set_model({ provider, modelId }, session, { modelRuntime }) {
    const model = modelRuntime.getAvailableSnapshot().find((one) => one.provider === provider && one.id === modelId);
    if (!model) throw new Error(`Model not found: ${provider}/${modelId}`);
    await session.choice.setModel(model);
  },
  set_thinking_level: ({ level }, session) => session.choice.setThinkingLevel(level),
};

main().catch((error) => {
  console.error(messageOf(error));
  process.exit(1);
});
