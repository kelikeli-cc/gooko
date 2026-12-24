// A scripted stand-in for `pi --mode rpc` (test/host-runtime.test.ts): the JSONL protocol, no model. The prompt text
// says what the run does: "hold" keeps it running until abort, "crash" exits mid-run, "hang" keeps it running and never answers Stop,
// "linger" keeps it running and ends 400 ms after Stop, as with a tool slow to let go ("linger forever": never),
// "die on stop" keeps it running and exits when Stop asks for the queue,
// "compact" is followed by a compaction like the long-term memory's (Pi refuses prompts until it ends; "compact forever":
// one that ends only when aborted), "refuse" is refused (as a missing API key would be), "at once" has the answer to
// the prompt and the whole run leave in one write, as a run that ends at once is read. A "slow to queue" sent mid-run is
// in the queue at once and answered 300 ms later.
import { readFileSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";

// The models it can use, read once at start like Pi's snapshot (FAKE_PI_MODELS_FILE: a JSON list; FAKE_PI_MODELS_MS: how long it takes to say them; FAKE_PI_SET_MODEL_MS: to take one).
const models = process.env.FAKE_PI_MODELS_FILE ? JSON.parse(readFileSync(process.env.FAKE_PI_MODELS_FILE, "utf8")) : [{ provider: "test", id: "mock" }];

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
const queue = { steering: [], followUp: [] };
// Lines held back to leave in one write ("at once").
let held;
const write = (record) => {
  const line = `${JSON.stringify(record)}\n`;
  if (held) held.push(line);
  else process.stdout.write(line);
};
const entry = (role, text) => {
  const id = `e${++next}`;
  entries.push({
    type: "message",
    id,
    parentId: entries.at(-1)?.id ?? null,
    timestamp: new Date().toISOString(),
    message: { role, content: [{ type: "text", text }] },
  });
  write({ type: "message_end", message: { role } });
};
const settle = (aborted = false) => {
  streaming = false;
  queue.steering.length = 0;
  queue.followUp.length = 0;
  write({ type: "agent_end", messages: [] });
  write({ type: "agent_settled", aborted });
};
const run = (message) => {
  streaming = true;
  write({ type: "agent_start" });
  entry("user", message);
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
const slow = Number(process.env.FAKE_PI_STATE_MS ?? 0);

function handle(command) {
  if (hung && (command.type === "clear_queue" || command.type === "abort")) return;
  const reply = (data, extra = {}) =>
    write({ id: command.id, type: "response", command: command.type, success: true, ...(data === undefined ? {} : { data }), ...extra });
  switch (command.type) {
    case "get_state": {
      const state = {
        model: { provider: "test", id: "mock" },
        thinkingLevel: "off",
        isStreaming: streaming,
        isCompacting: compacting,
        sessionFile: undefined,
        pendingMessageCount: queue.steering.length + queue.followUp.length,
      };
      return slow ? setTimeout(() => reply(state), slow) : reply(state);
    }
    case "set_model":
      return setTimeout(() => reply(), Number(process.env.FAKE_PI_SET_MODEL_MS ?? 0));
    case "get_entries": {
      const at = command.since ? entries.findIndex((e) => e.id === command.since) : -1;
      if (command.since && at === -1) return write({ id: command.id, type: "response", command: "get_entries", success: false, error: "unknown entry" });
      return reply({ entries: entries.slice(at + 1), leafId: entries.at(-1)?.id ?? null });
    }
    case "prompt": {
      if (command.message.startsWith("/")) return reply({ disposition: "handled" });
      if (compacting) {
        const error = "Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.";
        return write({ id: command.id, type: "response", command: "prompt", success: false, error });
      }
      if (command.message.includes("refuse")) return write({ id: command.id, type: "response", command: "prompt", success: false, error: "No API key" });
      if (!streaming) {
        if (command.message.includes("at once")) held = [];
        reply({ disposition: "started" });
        run(command.message);
        if (held) {
          const lines = held.join("");
          held = undefined;
          process.stdout.write(lines);
        }
        return;
      }
      queue[command.streamingBehavior === "steer" ? "steering" : "followUp"].push(command.message);
      write({ type: "queue_update", steering: [...queue.steering], followUp: [...queue.followUp] });
      if (command.message.includes("slow to queue")) return setTimeout(() => reply({ disposition: "queued" }), 300);
      return reply({ disposition: "queued" });
    }
    case "clear_queue": {
      if (dies) process.exit(1);
      const data = { steering: [...queue.steering], followUp: [...queue.followUp] };
      queue.steering.length = 0;
      queue.followUp.length = 0;
      write({ type: "queue_update", steering: [], followUp: [] });
      return reply(data);
    }
    case "abort":
      // Pi's abort ends a compaction too.
      if (compacting) endCompaction(true);
      if (streaming && linger === Infinity) return;
      if (streaming && linger)
        return setTimeout(() => {
          if (streaming) settle(true);
          reply();
        }, linger);
      if (streaming) settle(true);
      return reply();
    case "get_available_models":
      return setTimeout(() => reply({ models }), Number(process.env.FAKE_PI_MODELS_MS ?? 0));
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
