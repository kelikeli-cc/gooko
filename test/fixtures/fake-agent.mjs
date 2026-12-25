// A scripted stand-in for the agent's process (test/host-runtime.test.ts): what src/agent/channel.ts says, no model. The prompt text
// says what the run does: "hold" keeps it running until abort, "crash" exits mid-run, "hang" keeps it running and never answers Stop,
// "linger" keeps it running and ends 400 ms after Stop, as with a tool slow to let go ("linger forever": never),
// "die on stop" keeps it running and exits when Stop asks for the queue,
// "compact" is followed by a compaction like the long-term memory's (no prompt is taken until it ends; "compact forever":
// one that ends only when aborted), "refuse" is refused (as a missing API key would be), "at once" has the answer to
// the prompt and the whole run leave in one write, as a run that ends at once is read. A "slow to queue" sent mid-run is
// in the queue at once and answered 300 ms later; one "busy when it comes" keeps it from reading anything for 200 ms.
// FAKE_AGENT_QUEUE_FILE: where the messages that wait are kept for the next one, as the real one keeps them.
// It keeps nothing else of the turn an earlier one died in: FAKE_AGENT_GO_ON says what going on with it does ("answer", the
// default; "hold"; "crash"; "nothing left"; "late start": the first dies as it begins, and is read to begin after that).
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

// The models it can use, read once at start like the real one's snapshot (FAKE_AGENT_MODELS_FILE: a JSON list; FAKE_AGENT_MODELS_MS: how long it takes to say them; FAKE_AGENT_SET_MODEL_MS: to take one).
const models = process.env.FAKE_AGENT_MODELS_FILE ? JSON.parse(readFileSync(process.env.FAKE_AGENT_MODELS_FILE, "utf8")) : [{ provider: "test", id: "mock" }];

const entries = [];
let streaming = false;
let hung = false;
let linger = 0;
let dies = false;
let compacting = false;
let compactionTimer;
const endCompaction = (aborted) => {
  clearTimeout(compactionTimer);
  compacting = false;
  write({ type: "compaction_end", reason: "manual", aborted, willRetry: false });
};
let next = 0;
const queueFile = process.env.FAKE_AGENT_QUEUE_FILE;
const queue = queueFile && existsSync(queueFile) ? JSON.parse(readFileSync(queueFile, "utf8")) : [];
const keepQueue = () => queueFile && writeFileSync(queueFile, JSON.stringify(queue));
const waiting = () => queue.map(({ id, mode }) => ({ id, mode }));
// Lines held back to leave in one write ("at once").
let held;
const write = (record) => {
  const line = `${JSON.stringify(record)}\n`;
  if (held) held.push(line);
  else process.stdout.write(line);
};
const entry = (role, text, sentAs) => {
  const id = `e${++next}`;
  entries.push({
    type: "message",
    id,
    parentId: entries.at(-1)?.id ?? null,
    timestamp: new Date().toISOString(),
    ...(sentAs ? { sentAs } : {}),
    message: { role, content: [{ type: "text", text }] },
  });
  write({ type: "message_end", message: { role } });
};
const settle = (aborted = false) => {
  streaming = false;
  if (queue.splice(0).length > 0) write({ type: "queue_update", waiting: [] });
  keepQueue();
  write({ type: "agent_end", messages: [] });
  write({ type: "agent_settled", aborted });
};
const run = (message, role = "user", sentAs) => {
  streaming = true;
  write({ type: "agent_start" });
  entry(role, message, sentAs);
  if (message.includes("crash")) return setTimeout(() => process.exit(1), 20);
  if (message.includes("hang")) {
    hung = true;
    return;
  }
  if (message.includes("linger")) {
    linger = message.includes("forever") ? Infinity : 400;
    return;
  }
  if (message.includes("die on stop")) dies = true;
  if (message.includes("hold") || dies) return;
  entry("assistant", `echo ${message}`);
  settle();
  if (message.includes("compact")) {
    compacting = true;
    write({ type: "compaction_start", reason: "manual" });
    if (!message.includes("forever")) compactionTimer = setTimeout(() => endCompaction(false), 300);
  }
};

// How long it takes to say how it is (a slow start).
const slow = Number(process.env.FAKE_AGENT_STATE_MS ?? 0);

function handle(command) {
  if (hung && (command.type === "clear_queue" || command.type === "abort")) return;
  const reply = (data) => write({ type: "response", id: command.id, data });
  const refuse = (error) => write({ type: "response", id: command.id, error });
  switch (command.type) {
    case "get_state": {
      const state = {
        model: { provider: "test", id: "mock" },
        thinkingLevel: "off",
        isStreaming: streaming,
        isCompacting: compacting,
        waiting: queue,
        sessionFile: undefined,
      };
      return slow ? setTimeout(() => reply(state), slow) : reply(state);
    }
    case "set_model":
      return setTimeout(() => reply(), Number(process.env.FAKE_AGENT_SET_MODEL_MS ?? 0));
    case "get_entries": {
      const at = command.since ? entries.findIndex((e) => e.id === command.since) : -1;
      return reply({ entries: entries.slice(at + 1) });
    }
    case "prompt": {
      if (command.message.startsWith("/")) return reply({ disposition: "handled" });
      if (compacting) return reply({ disposition: "compacting" });
      if (command.message.includes("refuse")) return refuse("No API key");
      if (!streaming) {
        if (command.message.includes("at once")) held = [];
        reply({ disposition: "started" });
        run(command.message, "user", command.queue?.id);
        if (held) {
          const lines = held.join("");
          held = undefined;
          process.stdout.write(lines);
        }
        return;
      }
      if (command.message.includes("busy when it comes")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      queue.push(command.queue);
      keepQueue();
      write({ type: "queue_update", waiting: waiting() });
      if (command.message.includes("slow to queue")) return setTimeout(() => reply({ disposition: "queued" }), 300);
      return reply({ disposition: "queued" });
    }
    case "go_on": {
      const does = process.env.FAKE_AGENT_GO_ON ?? "answer";
      if (does === "nothing left") return reply({ goesOn: false });
      if (does === "late start" && command.time === 1) {
        // Whoever holds its stdout writes after it is gone.
        spawn("sh", ["-c", `sleep 0.1; echo '{"type":"agent_start"}'`], { detached: true, stdio: ["ignore", "inherit", "ignore"] });
        return process.exit(1);
      }
      reply({ goesOn: true });
      next = command.time * 1000; // its entries are new ones
      return run(`go on ${command.time}: ${does}`, "custom");
    }
    case "clear_queue": {
      if (dies) process.exit(1);
      const withdrawn = waiting();
      queue.length = 0;
      keepQueue();
      write({ type: "queue_update", waiting: [] });
      return reply({ withdrawn });
    }
    case "arrange_queue": {
      const order = command.order.flatMap((place) => queue.filter(({ id }) => id === place.id).map((item) => ({ ...item, ...place })));
      const withdrawn = waiting().filter(({ id }) => !order.some((item) => item.id === id));
      queue.splice(0, queue.length, ...order);
      keepQueue();
      return reply({ waiting: waiting(), withdrawn });
    }
    case "abort":
      // Stop ends a compaction too.
      if (compacting) endCompaction(true);
      if (streaming && linger === Infinity) return;
      if (streaming && linger)
        return setTimeout(() => {
          if (streaming) settle(true);
          reply();
        }, linger);
      if (streaming) settle(true);
      return reply();
    case "get_models":
      return setTimeout(() => reply({ models }), Number(process.env.FAKE_AGENT_MODELS_MS ?? 0));
    default:
      return reply();
  }
}

const decoder = new StringDecoder("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += decoder.write(chunk);
  for (let at = buffer.indexOf("\n"); at !== -1; at = buffer.indexOf("\n")) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    if (line) handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
