// The prompt lab: a whole Gooko (the real server object, real `pi --mode rpc` children, the real bridge) in a throwaway
// home whose model is a stand-in for Anthropic's API (test/fixtures/mock-anthropic.ts). Every request a conversation
// sends to its model is kept as it went over the wire: the system prompt, the declared tools, the messages and the cache
// markers. What Gooko means to tell a model is planted with a marker each (`LAB-…`), so a test can ask of any request
// whether it carries a part, and how often.
//
// To read the requests yourself, name a folder: `GOOKO_PROMPT_WIRE=/tmp/wire node --test test/e2e/prompt-wire.test.ts`
// writes each lab's requests there as Markdown, with an index (docs/prompt-audit.md, "What the model is sent").
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { thresholds } from "../../extensions/long-term-memory.ts";
import { SUMMARY_SYSTEM_PROMPT } from "../../extensions/long-term-summary.ts";
import { saveAssistant, saveUserContext } from "../../src/assistant.ts";
import type { HostOptions } from "../../src/conversation-hooks.ts";
import { ConversationHost } from "../../src/conversations.ts";
import { Gooko } from "../../src/gooko.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import { saveMcpServer } from "../../src/mcp/config.ts";
import { personalMcp, sharedMcp, writeEffectiveMcp } from "../../src/mcp/layers.ts";
import { mainOf, personGookoDir } from "../../src/people.ts";
import { saveProject } from "../../src/projects.ts";
import type { ServerMessage } from "../../src/protocol.ts";
import { type ConversationRow, Store } from "../../src/store.ts";
import { CONVERSATION_HEADER, MockAnthropic, systemText, type WireRequest } from "../fixtures/mock-anthropic.ts";
import { git, tmpRoot } from "../helpers.ts";

export const LAB_MCP = fileURLToPath(new URL("../fixtures/lab-mcp.mjs", import.meta.url));

/** The model every conversation of the lab runs on: Pi's own catalog entry, so its request is the one a real install sends. */
export const LAB_MODEL = "anthropic/claude-sonnet-5-5";

export interface LabOptions {
  /** The key Pi sends: one that looks like a Claude subscription's makes Pi build the request it builds for those. */
  readonly apiKey?: string;
  /** Leave out the MCP servers (default: one shared, three personal, one of each way of loading). */
  readonly mcp?: boolean;
  /** The host's options besides the model (its waits, limits, the environment of its children, the command they run). */
  readonly host?: Partial<Omit<HostOptions, "model">>;
  /** Where Pi is told the provider is, in place of the stand-in's own address (a name only a proxy can resolve). */
  readonly baseUrl?: string;
  /** Gooko's own options: `scheduler: true` also watches background commands and starts what is due, as a server does. */
  readonly gooko?: ConstructorParameters<typeof Gooko>[3];
  /** Written into the lab's settings.json beside its own. */
  readonly settings?: Readonly<Record<string, unknown>>;
  /** `GOOKO_HTTP_PROXY` as the server was started with it: over the setting's proxy, and it may hold a password. */
  readonly envProxy?: string;
}

export interface PromptLab {
  readonly root: string;
  readonly home: ReturnType<typeof gookoHome>;
  readonly store: Store;
  readonly host: ConversationHost;
  readonly gooko: Gooko;
  readonly api: MockAnthropic;
  readonly owner: string;
  readonly main: string;
  /** The lab's project (a git repository with an AGENTS.md and a skill of its own). */
  readonly project: string;
  readonly repo: string;
  /** Sends the person's message and waits until the conversation settled; the requests that conversation made. */
  say(conversation: string, message: string, ms?: number): Promise<WireRequest[]>;
  /** Does `action` and waits for what it set going: the first request of the conversation of `kind` that was not there before. */
  started(kind: ConversationRow["kind"], action: () => Promise<unknown>): Promise<WireRequest>;
  /** Makes the conversation long enough for Gooko to compact it, and waits for that; the summary's request. */
  compact(conversation: string): Promise<WireRequest>;
  /** Stops a conversation's Pi child, so its next message starts a new one (what an hour's idleness does). */
  restart(conversation: string): Promise<void>;
  /** Resolves once no conversation runs and no request arrived for a while: what a message set going elsewhere is done. */
  quiet(ms?: number): Promise<void>;
  close(): Promise<void>;
}

type Block = { type: string; text?: string; cache_control?: { ttl?: string } };

/** A request as Markdown: its parameters, the tools by name and size, the system prompt and every message in full. */
export function renderWire(request: WireRequest): string {
  const { tools, system, messages, ...rest } = request.body as {
    tools?: (Block & { name: string; description?: string; defer_loading?: boolean })[];
    system?: Block[] | string;
    messages?: ({ role: string; content: string | Block[] } & Record<string, unknown>)[];
  };
  const marked = (block: Block) => (block.cache_control ? ` [cache ${block.cache_control.ttl ?? "5m"}]` : "");
  const blocks = (content: string | Block[] | undefined) => (typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []));
  const lines = [
    `# Request ${request.n}`,
    "",
    `- cache (characters): read ${request.cache.read}, written ${request.cache.write}, after the last marker ${request.cache.fresh}`,
    `- parameters: \`${JSON.stringify(rest)}\``,
    `- headers: \`${JSON.stringify(request.headers)}\``,
    "",
    `## Tools (${tools?.length ?? 0})`,
    "",
    ...(tools ?? []).map((tool) => `- \`${tool.name}\`${tool.defer_loading ? " (deferred)" : ""}${marked(tool)}: ${JSON.stringify(tool).length} characters`),
    "",
    "## System",
  ];
  for (const block of blocks(system)) lines.push("", `### block${marked(block)}`, "", block.text ?? JSON.stringify(block));
  lines.push("", "## Messages");
  (messages ?? []).forEach(({ role, content, ...extra }, i) => {
    lines.push("", `### [${i}] ${role}${Object.keys(extra).length > 0 ? ` ${JSON.stringify(extra)}` : ""}`);
    for (const block of blocks(content)) lines.push("", `(${block.type}${marked(block)})`, block.type === "text" ? (block.text ?? "") : JSON.stringify(block));
  });
  return `${lines.join("\n")}\n`;
}

/** Writes the lab's requests to `$GOOKO_PROMPT_WIRE/<name>/`, one file each and an index of them. */
function writeWire(name: string, requests: readonly WireRequest[]): void {
  const base = process.env.GOOKO_PROMPT_WIRE;
  if (!base) return;
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  const index = ["| # | conversation | system prompt begins | tools | read | written | fresh |", "|---|---|---|---|---|---|---|"];
  for (const request of requests) {
    const file = `${String(request.n).padStart(3, "0")}.md`;
    writeFileSync(join(dir, file), renderWire(request));
    const system = request.body.system as Block[] | string | undefined;
    const begins = (typeof system === "string" ? system : (system?.at(-1)?.text ?? "")).slice(0, 60).replace(/[|\n]/g, " ");
    index.push(
      `| [${request.n}](${file}) | ${request.conversation ?? ""} | ${begins} | ${(request.body.tools as unknown[] | undefined)?.length ?? 0} | ${request.cache.read} | ${request.cache.write} | ${request.cache.fresh} |`,
    );
  }
  writeFileSync(join(dir, "index.md"), `${index.join("\n")}\n`);
}

const skill = (dir: string, name: string, description: string) => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nLAB-SKILL-BODY ${name}\n`);
};

export async function promptLab(name: string, options: LabOptions = {}): Promise<PromptLab> {
  const root = mkdtempSync(join(tmpRoot(), `gooko-lab-${name}-`));
  const home = gookoHome({ GOOKO_HOME: root, ...(options.envProxy ? { GOOKO_HTTP_PROXY: options.envProxy } : {}) });
  prepareHome(home);
  const api = await new MockAnthropic().start();
  // Pi's own `anthropic` provider and model, sent to the stand-in instead of api.anthropic.com. Each Pi process says
  // whose it is: the host gives it its conversation's id in the environment, and Pi reads header values from there.
  const anthropic = { baseUrl: options.baseUrl ?? api.url, apiKey: options.apiKey ?? "lab-key", headers: { [CONVERSATION_HEADER]: "$GOOKO_CONVERSATION" } };
  writeFileSync(join(home.piDir, "models.json"), `${JSON.stringify({ providers: { anthropic } })}\n`);
  writeFileSync(join(root, "settings.json"), `${JSON.stringify({ model: LAB_MODEL, worktreeRoot: join(root, "worktrees"), ...options.settings })}\n`);

  const store = new Store(join(root, "app.sqlite"));
  const owner = store.accounts.owner().id;
  store.accounts.renameUser(owner, "Alice");
  saveUserContext(home, owner, "# Alice\n\nLAB-USER-MD Alice writes Go and likes short answers.\n");

  // Skills in each folder a conversation reads them from.
  skill(join(root, "shared", "skills"), "lab-shared-skill", "LAB-SKILL-DESC shared");
  const repo = join(root, "repo");
  git(root, "init", "-q", "-b", "main", repo);
  writeFileSync(join(repo, "AGENTS.md"), "# Repository rules\n\nLAB-REPO-AGENTS-MD run the linter before committing.\n");
  mkdirSync(join(repo, ".pi"), { recursive: true });
  writeFileSync(join(repo, ".pi", "APPEND_SYSTEM.md"), "LAB-REPO-APPEND-SYSTEM-MD keep logs quiet.\n");
  skill(join(repo, ".agents", "skills"), "lab-repo-skill", "LAB-SKILL-DESC repository");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");

  if (options.mcp !== false) {
    const server = (label: string, tools = 2) => ({
      transport: "stdio" as const,
      command: process.execPath,
      args: [LAB_MCP],
      env: { LAB_MCP_NAME: label, LAB_MCP_TOOLS: String(tools) },
    });
    saveMcpServer(sharedMcp(home), { name: "labshared", ...server("labshared"), exposure: "deferred", description: "LAB-MCP-DESC shared" });
    saveMcpServer(personalMcp(home, owner), { name: "labdirect", ...server("labdirect"), exposure: "direct", description: "LAB-MCP-DESC direct" });
    saveMcpServer(personalMcp(home, owner), { name: "labdeferred", ...server("labdeferred", 12), exposure: "deferred", description: "LAB-MCP-DESC deferred" });
    saveMcpServer(personalMcp(home, owner), { name: "labcode", ...server("labcode"), exposure: "codemode", description: "LAB-MCP-DESC codemode" });
  }

  // Before Gooko starts: it makes a conversation for every assistant it finds.
  saveAssistant(home, { userId: owner, name: "Nova", description: "LAB-ASSISTANT-DESC research", soul: "# Nova\n\nLAB-NOVA-SOUL-MD curious.\n" });
  // Keep the developer's own ~/.agents/skills out of the lab's requests and wire dumps.
  const hostHome = join(root, "home");
  mkdirSync(hostHome, { recursive: true });
  const host = new ConversationHost(home, store, {
    model: LAB_MODEL,
    stopTimeoutMs: 5_000,
    ...options.host,
    env: { HOME: hostHome, ...options.host?.env },
  });
  const gooko = new Gooko(home, store, host, { autoGreet: false, scheduler: false, wakeDebounceMs: 50, ...options.gooko });
  writeEffectiveMcp(home, owner);
  const gookoDir = personGookoDir(home, owner);
  skill(join(gookoDir, "skills"), "lab-own-skill", "LAB-SKILL-DESC own");
  writeFileSync(join(gookoDir, "SOUL.md"), "# Soul\n\nLAB-SOUL-MD warm and brief.\n");
  writeFileSync(join(gookoDir, "AGENTS.md"), "# Gooko's notes to itself\n\nLAB-HOME-AGENTS-MD check memory before answering.\n");
  writeFileSync(join(gookoDir, "memory", "travel.md"), "# LAB-MEMORY-TITLE travel plans\n\n- LAB-MEMORY-BODY Lisbon in May.\n");
  const project = await saveProject(home, {
    userId: owner,
    title: "LAB-PROJECT-TITLE lab",
    folders: [repo],
    worktree: false,
    instructions: "LAB-PROJECT-INSTRUCTIONS keep changes small.",
  });
  skill(join(root, "projects", project, "skills"), "lab-project-skill", "LAB-SKILL-DESC project");

  const client = {
    deviceId: "lab-device",
    userId: owner,
    role: "owner" as const,
    deviceName: "Lab Mac",
    isLocal: true,
    platform: "macos" as const,
    remoteAddress: "127.0.0.1",
    connectedAt: 0,
    lastActiveAt: 0,
  };
  let key = 0;
  const say = async (conversation: string, message: string, ms = 60_000) => {
    const before = api.requests.length;
    let settled = false;
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${conversation} to settle after "${message.slice(0, 40)}"`)), ms);
      const unwatch = host.watchConversation(conversation, (frame: ServerMessage) => {
        if (settled || frame.t !== "live" || (frame.event as { type?: string }).type !== "agent_settled") return;
        settled = true;
        clearTimeout(timer);
        unwatch();
        resolve();
      });
    });
    const ack = await host.command(`lab-${name}-${++key}`, conversation, { type: "prompt", message }, client);
    if (ack.t === "ack" && ack.status !== "accepted") throw new Error(`refused: ${JSON.stringify(ack)}`);
    await done;
    return api.requests.slice(before).filter((request) => request.conversation === conversation);
  };
  const quiet = async (ms = 60_000) => {
    const end = Date.now() + ms;
    let seen = -1;
    let still = 0;
    while (still < 8) {
      if (Date.now() > end) throw new Error("the lab never went quiet");
      await new Promise((resolve) => setTimeout(resolve, 250));
      const running = store.listConversations().some((row) => host.isRunning(row.id));
      still = !running && api.requests.length === seen ? still + 1 : 0;
      seen = api.requests.length;
    }
  };
  return {
    root,
    home,
    store,
    host,
    gooko,
    api,
    owner,
    main: mainOf(owner),
    project,
    repo,
    say,
    restart: async (conversation) => {
      await host.recycle(conversation);
    },
    quiet,
    started: async (kind, action) => {
      const known = new Set(api.requests.map((request) => request.conversation));
      const find = () =>
        api.requests.find((request) => request.conversation && !known.has(request.conversation) && store.conversation(request.conversation)?.kind === kind);
      await action();
      await api.until(() => find() !== undefined, `a new ${kind} conversation's first request`);
      await quiet();
      return find()!;
    },
    compact: async (conversation) => {
      const isSummary = (request: WireRequest) => request.conversation === conversation && systemText(request).includes(SUMMARY_SYSTEM_PROMPT);
      const before = api.requests.length;
      api.reply = (request) => (isSummary(request) ? "## Open\n- LAB-CHECKPOINT nothing open\n\n## To remember\n- (none)" : undefined);
      // Pi keeps the newest messages as they are (about 20k tokens): these turns are what there is to summarize.
      for (let i = 0; i < 6; i += 1) await say(conversation, `LAB-FILLER ${i} ${"lorem ipsum dolor sit amet ".repeat(1500)}`);
      // The next answer reports a context at Gooko's threshold for the largest window: it compacts once the turn is over.
      api.inflateNext = thresholds(Number.POSITIVE_INFINITY).compactAt;
      await say(conversation, "LAB-FILLER the turn that makes it long");
      const find = () => api.requests.slice(before).find(isSummary);
      await api.until(() => find() !== undefined, "the summary's request");
      await quiet();
      api.reply = undefined;
      return find()!;
    },
    close: async () => {
      writeWire(name, api.requests);
      await host.drainAll(10_000);
      await gooko.stop(10_000);
      store.close();
      await api.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
