// A server on a home another one used before: what a restart or an update leaves the next one with. `openAgain` opens it
// in this process; run as a script it is a server of its own, which a scenario can kill with whatever it is doing:
//   node test/parity/again.ts <root>     a line of `{key, id, command}` on stdin sends it; the answers go to stdout
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { ConversationHost } from "../../src/conversations.ts";
import { Gooko } from "../../src/gooko.ts";
import { gookoHome } from "../../src/home.ts";
import type { ClientContext, Command, ServerMessage } from "../../src/protocol.ts";
import { Store } from "../../src/store.ts";
import { LAB_MODEL } from "../e2e/prompt-lab.ts";
import type { Stage } from "./parity.ts";

export interface Again {
  readonly host: ConversationHost;
  readonly gooko: Gooko;
  readonly store: Store;
  close(): Promise<void>;
}

/** The server object on the home at `root`, with the lab's options. */
function open(root: string): Again {
  const home = gookoHome({ GOOKO_HOME: root });
  const store = new Store(join(root, "app.sqlite"));
  const host = new ConversationHost(home, store, { model: LAB_MODEL, stopTimeoutMs: 5_000, env: { HOME: join(root, "home") } });
  const gooko = new Gooko(home, store, host, { autoGreet: false, scheduler: false, wakeDebounceMs: 50 });
  return {
    host,
    gooko,
    store,
    close: async () => {
      await host.drainAll(10_000);
      await gooko.stop(10_000);
      store.close();
    },
  };
}

/** The lab's own server ends as it does for an update: its turns settle, then it lets everything go. */
export async function shutDown(lab: Stage): Promise<void> {
  await lab.host.drainAll(20_000);
  await lab.gooko.stop(10_000);
}

export interface NextServer extends Again {
  send(id: string, command: Command, key?: string): Promise<ServerMessage>;
  /** Resolves when the conversation settled once more after `action`. */
  settles(id: string, action: () => Promise<unknown>): Promise<void>;
}

/** The next server on the lab's home, once the lab's own is shut down. What it shows of `ids` joins what the lab's watcher saw. */
export function openAgain(lab: Stage, ids: readonly string[]): NextServer {
  const next = open(lab.root);
  for (const id of ids) next.host.watchConversation(id, (frame) => (lab.watch(id) as ServerMessage[]).push(frame));
  let key = 0;
  return {
    ...next,
    send: (id, command, as) => next.host.command(as ?? `again-${++key}`, id, command, lab.client),
    settles: async (id, action) => {
      const before = lab.seen(id, "agent_settled");
      await action();
      await lab.until(() => lab.seen(id, "agent_settled") > before && !next.host.isBusy(id), `${id} to settle on the next server`, 60_000);
    },
  };
}

export interface ServerProcess {
  readonly child: ChildProcess;
  readonly acks: ServerMessage[];
  send(key: string, id: string, command: Command): void;
  /** Ends it at once, as a crash or a power cut does. */
  die(): Promise<void>;
}

/** A server of its own on the lab's home (the lab's must be shut down), taking the commands of the lab's device. */
export function spawnServer(lab: Stage): ServerProcess {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), lab.root, JSON.stringify(lab.client)], { stdio: ["pipe", "pipe", "inherit"] });
  const acks: ServerMessage[] = [];
  createInterface({ input: child.stdout! }).on("line", (line) => {
    if (line.startsWith("{")) acks.push(JSON.parse(line) as ServerMessage);
  });
  return {
    child,
    acks,
    send: (key, id, command) => void child.stdin!.write(`${JSON.stringify({ key, id, command })}\n`),
    die: async () => {
      const ended = once(child, "exit");
      child.kill("SIGKILL");
      await ended;
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = open(process.argv[2]!);
  const client = JSON.parse(process.argv[3]!) as ClientContext;
  for await (const line of createInterface({ input: process.stdin })) {
    const { key, id, command } = JSON.parse(line) as { key: string; id: string; command: Command };
    void server.host.command(key, id, command, client).then((ack) => console.log(JSON.stringify(ack)));
  }
  // Its scenario ended without killing it.
  await server.close();
  process.exit(0);
}
