// What each kind of conversation is told and given: the system prompt in full, the tools with their schemas, and how both
// behave when something they are made from changes.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { saveUserContext } from "../../src/assistant.ts";
import { personGookoDir } from "../../src/people.ts";
import type { WireRequest } from "../fixtures/mock-anthropic.ts";
import { scenario } from "./parity.ts";

const tool = (name: string, input: unknown) => `[TOOLJSON:${name}:${JSON.stringify(input)}]`;
/** Every declared tool whole: a description or a schema that changes reaches the model. */
const tools = (request: WireRequest | undefined) =>
  ((request?.body.tools ?? []) as Record<string, unknown>[]).map(({ cache_control: _marker, ...declared }) => declared);

scenario("prompt/main", {}, async (lab) => {
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "hello" }));
  const [first] = lab.requests(lab.main);
  lab.note("system", lab.system(first));
  lab.note("tools", tools(first));
});

scenario("prompt/assistant", {}, async (lab) => {
  const nova = lab.store.listConversations().find((row) => row.kind === "assistant")!.id;
  await lab.settles(nova, () => lab.send(nova, { type: "prompt", message: "hello" }));
  const [first] = lab.requests(nova);
  lab.note("system", lab.system(first));
  lab.note("tools", tools(first));
});

scenario("prompt/session", {}, async (lab) => {
  const id = await lab.session();
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  const [first] = lab.requests(id);
  lab.note("system", lab.system(first));
  lab.note("tools", tools(first));
});

scenario("prompt/task-session", {}, async (lab) => {
  const id = lab.gooko.createSession({ userId: lab.owner, title: "Compare two things", origin: "owner" });
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: "hello" }));
  const [first] = lab.requests(id);
  lab.note("system", lab.system(first));
  lab.note(
    "tools",
    tools(first).map((declared) => declared.name),
  );
});

scenario("prompt/routine-run", {}, async (lab) => {
  const routine = { id: "lab-routine", name: "Lab routine", kind: "manual", prompt: "check the thing", project: lab.project };
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: `save it ${tool("save_schedule", routine)}` }));
  const run = await lab.started("run", () =>
    lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: `run it ${tool("run_schedule", { id: "lab-routine" })}` })),
  );
  lab.note("system", lab.system(run));
  lab.note("tools", tools(run));
});

scenario("prompt/changes-reach-the-next-turn", {}, async (lab) => {
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "hello" }));
  saveUserContext(lab.home, lab.owner, "# Alice\n\nShe moved to Lisbon.\n");
  const memory = join(personGookoDir(lab.home, lab.owner), "memory");
  writeFileSync(join(memory, "work.md"), "# A new topic\n\n- a line\n");
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "after the profile changed" }));
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "and once more" }));
  await lab.restart(lab.main);
  await lab.settles(lab.main, () => lab.send(lab.main, { type: "prompt", message: "after a restart" }));
});

scenario("prompt/subscription-key", { apiKey: ["sk", "ant", "oat01", "lab"].join("-") }, async (lab) => {
  const id = await lab.session();
  await lab.settles(id, () => lab.send(id, { type: "prompt", message: `hello ${tool("bash", { command: "echo hi" })}` }));
  const [first] = lab.requests(id);
  lab.note("beta header", first?.headers["anthropic-beta"]);
  lab.note(
    "tool names",
    tools(first).map((declared) => declared.name),
  );
  lab.note(
    "system blocks",
    ((first?.body.system ?? []) as { text: string; cache_control?: unknown }[]).map((b) => [b.text.slice(0, 60), b.cache_control ?? null]),
  );
});
