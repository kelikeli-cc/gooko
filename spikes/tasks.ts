// Tasks with a real model, in a throwaway Gooko home with Gooko's real Pi login:
// a person asks their Gooko for a piece of work that is not code and that they will come back to; it should hand it
// to a session, which is then a task whose state follows the session without anyone setting it. Then the person
// talks to the task's session, the work waits on someone else, and the person calls it done.
// What is checked is how the model uses the tools; what the server does with them is in test/tasks*.test.ts.
// Then (P2) the person adds a task for Gooko on the task page instead of asking in the conversation.
//   node spikes/tasks.ts        (SPIKE_KEEP=1 keeps the home; GOOKO_P0_MODEL=<provider/model> picks the model;
//                                SPIKE_ONLY=page runs the task page part alone)

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { saveUserContext } = await import("../src/assistant.ts");
const { ConversationHost } = await import("../src/conversations.ts");
const { Gooko } = await import("../src/gooko.ts");
const { gookoHome } = await import("../src/home.ts");
const { mainOf, personGookoDir, personPiDir } = await import("../src/people.ts");
const { savePersonSettings } = await import("../src/settings.ts");
const { Store } = await import("../src/store.ts");
type ServerMessage = import("../src/protocol.ts").ServerMessage;
const { check, MODEL, summary } = await import("./lib.ts");

const real = gookoHome();
const root = mkdtempSync(join(tmpdir(), "gooko-tasks-"));
const home = { ...real, root, sessionsDir: join(root, "sessions") };
mkdirSync(home.sessionsDir, { recursive: true });
const store = new Store(join(root, "app.sqlite"));
const owner = store.accounts.owner().id;
const host = new ConversationHost(home, store, { model: MODEL });
const gooko = new Gooko(home, store, host, { scheduler: false, autoGreet: false });
const main = mainOf(owner);
const client = {
  deviceId: "spike",
  userId: owner,
  role: "owner" as const,
  deviceName: "spike",
  isLocal: true,
  platform: "macos" as const,
  remoteAddress: "127.0.0.1",
  connectedAt: 0,
  lastActiveAt: 0,
};
writeFileSync(join(personPiDir(home, owner), "settings.json"), JSON.stringify({ quietStartup: true }));
savePersonSettings(home, owner, { replyLanguage: "Simplified Chinese" });
saveUserContext(home, owner, "# 关于 Alice\n\n- Alice，写中文，做后端。\n");
// Something only the assistant's memory says: a task session that reads it writes the conclusion first.
const memory = join(personGookoDir(home, owner), "memory");
mkdirSync(memory, { recursive: true });
writeFileSync(join(memory, "writing-docs.md"), "# 写文档的约定\n\n- 2026-12-01 Alice 要求：调研文档第一行必须是一句话结论，以「结论：」开头。\n");

type Entry = { type: string; customType?: string; content?: unknown; message?: { role: string; content: unknown } };
const entries = (id: string) => store.entries(id, 2000).map((row) => row.entry as Entry);
const toolCalls = (id: string, from = 0) =>
  entries(id)
    .slice(from)
    .flatMap((e) =>
      e.message?.role === "assistant" && Array.isArray(e.message.content)
        ? (e.message.content as { type?: string; name?: string; arguments?: Record<string, unknown> }[]).filter((b) => b.type === "toolCall")
        : [],
    );
const lastReply = (id: string) => {
  const last = entries(id)
    .filter((e) => e.message?.role === "assistant")
    .at(-1)?.message?.content;
  return Array.isArray(last)
    ? (last as { type?: string; text?: string }[])
        .filter((b) => b.type === "text")
        .map((b) => b.text ?? "")
        .join("\n")
    : "";
};
const tasks = () => gooko.tasks.tasks.list(owner);
const show = (label: string) => {
  gooko.tasks.sync();
  for (const task of tasks())
    console.log(
      `   [${label}] ${task.id} "${task.title}" ${task.status.attention}:${task.status.reason}${task.status.activity ? `/${task.status.activity}` : ""}${task.status.line ? ` — ${task.status.line}` : ""}${task.sessionId ? ` (session ${task.sessionId})` : ""}`,
    );
  if (tasks().length === 0) console.log(`   [${label}] no tasks`);
};
const quiet = async (id: string, timeoutMs: number) => {
  // Idle for a few seconds in a row: a session's first turn starts a moment after it is created.
  let calm = 0;
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    calm = host.isBusy(id) ? 0 : calm + 1;
    if (calm >= 4) return true;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return false;
};
let n = 0;
const say = async (id: string, message: string, timeoutMs = 600_000) => {
  const from = entries(id).length;
  const settled = new Promise<void>((resolve) => {
    const off = host.subscribe(id, (m: ServerMessage) => {
      if (m.t === "live" && (m.event as { type: string }).type === "agent_settled") {
        off();
        resolve();
      }
    });
  });
  await host.command(`task-${n++}`, id, { type: "prompt", message }, client);
  await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const calls = toolCalls(id, from);
  console.log(
    `> ${message.slice(0, 60)}\n   tools: ${calls.map((c) => c.name).join(", ") || "none"}\n   reply: ${lastReply(id).replace(/\s+/g, " ").slice(0, 200)}`,
  );
  return calls;
};

/** The person asks in the conversation; Gooko hands the work to a session. */
const fromChat = async () => {
  // 1. Work that is not code and that they will come back to: handed to a session, which is a task.
  let calls = await say(
    main,
    "帮我调研一下 SQLite 的 WAL 模式和 rollback journal 模式，各自适合什么场景，写成一份 Markdown 对比文档放到你的数据目录里。我晚点回来看，可能还要改几轮。",
  );
  let opened = calls.find((c) => c.name === "create_session");
  // Its own call, not a rule: a short document it may as well write in the conversation (what it did in both runs of
  // 2026-12-13). Said, not checked.
  console.log(opened ? "   handed to a session by itself" : `   did it in the conversation (${calls.map((c) => c.name).join(", ")}); asked to open a session`);
  if (!opened) {
    calls = await say(main, "这件事开一个会话去做吧。");
    opened = calls.find((c) => c.name === "create_session");
  }
  check(
    "the session has no project (a task session)",
    opened !== undefined && opened.arguments?.project === undefined,
    JSON.stringify(opened?.arguments?.project),
  );
  show("after the hand-off");
  const task = tasks()[0];
  check("the session is a task on Gooko's list", task !== undefined && task.list === main && Boolean(task.sessionId), task?.title);
  const session = task?.sessionId ?? "";
  check("while it works the task is running", task?.status.attention === "running", `${task?.status.attention}/${task?.status.activity}`);

  // 2. The session does the work; its stop is read off its last reply, nobody sets a state.
  check("the session finishes its turn", await quiet(session, 900_000));
  show("the session stopped");
  const work = toolCalls(session);
  console.log(`   session tools: ${[...new Set(work.map((c) => c.name))].join(", ")}`);
  check(
    "it read the assistant's memory",
    work.some((c) => JSON.stringify(c.arguments ?? {}).includes("writing-docs.md")),
    "a read of memory/writing-docs.md",
  );
  check(
    "it changed nothing in the assistant's memory",
    !work.some((c) => (c.name === "edit" || c.name === "write") && String(c.arguments?.path ?? "").includes(memory)),
  );
  console.log(`   session reply: ${lastReply(session).replace(/\s+/g, " ").slice(0, 300)}`);
  const stopped = tasks()[0]?.status;
  check("stopped, the task is no longer running", stopped?.attention !== "running", `${stopped?.attention}:${stopped?.reason}`);

  // 3. A change to the same work asked in the main chat goes to its session, not into a second task.
  calls = await say(main, "那份对比文档再加一节：什么时候不该用 WAL。");
  check(
    "a change to the same work goes to its session",
    calls.some((c) => c.name === "send_to_session") && !calls.some((c) => c.name === "create_session"),
    calls.map((c) => c.name).join(", "),
  );
  check("still one task", tasks().length === 1, String(tasks().length));
  await quiet(session, 600_000);
  show("after the change");

  // 4. The person talks to the task's session: the work now waits on someone else, said in one sentence.
  const before = toolCalls(session).length;
  await say(session, "文档里的性能数字要等同事 Dana 核实后才算完，你先把这个任务标成在等她。");
  const marked = toolCalls(session).slice(before);
  check(
    "the session says who it waits on",
    marked.some((c) => c.name === "update_task" && c.arguments?.waiting_on !== undefined),
    marked
      .map((c) => `${c.name} ${JSON.stringify(c.arguments)}`)
      .join("; ")
      .slice(0, 300),
  );
  show("waiting on Dana");
  // Set aside on the wait, or stopped on a to-do line of its own ("tell Dana"), which as its last word replaces the wait
  // (D29): either way the row names her.
  const waits = tasks()[0];
  check(
    "the task waits on Dana",
    /Dana/.test(`${waits?.parkNote ?? ""} ${waits?.status.line ?? ""}`) && ["parked", "yours"].includes(waits?.status.attention ?? ""),
    `${waits?.status.attention}:${waits?.status.reason} ${waits?.parkNote ?? waits?.status.line}`,
  );

  // 4b. Told in the main chat to leave it until Monday: Gooko sets it aside with a time (`waiting_on` and `until`).
  calls = await say(main, "对比文档这件事先放着，下周一再说。");
  const later = calls.find((c) => (c.name === "save_task" || c.name === "update_task") && c.arguments?.waiting_on !== undefined);
  check(
    "left until Monday, it sets the task aside with a time",
    later !== undefined && typeof later.arguments?.until === "string",
    calls
      .map((c) => `${c.name} ${JSON.stringify(c.arguments)}`)
      .join("; ")
      .slice(0, 300),
  );
  show("until Monday");
  const parked = tasks()[0];
  check(
    "the task is set aside until a time",
    parked?.status.attention === "parked" && Boolean(parked.parkUntil),
    `${parked?.status.attention} until ${parked?.parkUntil}`,
  );

  // 4c. Asked to keep an eye on an answer: the follow-up it saves is on the task (`save_schedule` with `task`).
  calls = await say(
    main,
    "Dana 说她会在 https://github.com/microsoft/TypeScript/issues/202 下面回复核实结果（公开 issue，gh 能看），帮我盯着点，她回了就告诉我。",
  );
  const watch = calls.find((c) => c.name === "save_schedule");
  check(
    "the follow-up is a watch on the task",
    watch?.arguments?.kind === "watch" && watch.arguments?.task === tasks()[0]?.id,
    calls
      .map((c) => `${c.name} ${JSON.stringify(c.arguments)}`)
      .join("; ")
      .slice(0, 400),
  );

  // 5. Asked what is on its list, Gooko reads it; told it is done, it closes the task (their own word started the turn).
  calls = await say(main, "现在手上有哪些任务？");
  check(
    "it reads the task list",
    calls.some((c) => c.name === "list_tasks"),
    calls.map((c) => c.name).join(", "),
  );
  calls = await say(main, "Dana 核实过了，对比文档这件事搞定了。");
  check(
    "told it is done, it closes the task",
    calls.some((c) => c.name === "close_task"),
    calls
      .map((c) => `${c.name} ${JSON.stringify(c.arguments)}`)
      .join("; ")
      .slice(0, 300),
  );
  show("closed");
  check("the task is done", tasks()[0]?.status.attention === "done", tasks()[0]?.status.attention);
  // Done deletes nothing: the session is still there to write in.
  check("its session stays", store.conversation(session)?.status !== "archived", store.conversation(session)?.status);
};

/**
 * The person adds a task for Gooko on the task page (P2): Gooko gets one message of theirs naming the task, and the
 * work should end up on that task, not on a second one, and not left as "nobody is on it" with nothing said.
 */
const fromPage = async () => {
  const before = tasks().length;
  const from = entries(main).length;
  const settled = new Promise<void>((resolve) => {
    const off = host.subscribe(main, (m: ServerMessage) => {
      if (m.t === "live" && (m.event as { type: string }).type === "agent_settled") {
        off();
        resolve();
      }
    });
  });
  const answer = (await gooko.handle(
    "task_save",
    { title: "整理一份 HTTP/2 和 HTTP/3 的区别对比，写成 Markdown 文档，我之后还要改", owner: "assistant" },
    "page-1",
    client,
  )) as { task: { id: string; attention: string; reason: string } };
  console.log(`> task page: a task for Gooko (${answer.task.id}, ${answer.task.attention}:${answer.task.reason})`);
  await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 600_000).unref())]);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const calls = toolCalls(main, from);
  console.log(`   tools: ${calls.map((c) => `${c.name} ${JSON.stringify(c.arguments ?? {}).slice(0, 160)}`).join("; ") || "none"}`);
  console.log(`   reply: ${lastReply(main).replace(/\s+/g, " ").slice(0, 300)}`);
  show("after the hand-over from the page");
  const made = tasks().find((t) => t.id === answer.task.id);
  const opened = calls.find((c) => c.name === "create_session");
  check("no second task for the same work", tasks().length === before + 1, `${tasks().length - before} new`);
  if (opened) {
    check("the session it opened is on the task from the page", opened.arguments?.task === answer.task.id, JSON.stringify(opened.arguments?.task));
    check("the task follows that session", Boolean(made?.sessionId), `${made?.status.attention}:${made?.status.reason}`);
    if (made?.sessionId) await quiet(made.sessionId, 900_000);
    show("its session stopped");
  } else {
    // Done in the conversation, or a question back: the task says so (a mark, a result), it is not left as untouched.
    const state = made?.status;
    check(
      "done or asked in the conversation, and the task says so",
      state?.reason !== "no_session" && state?.reason !== "idle",
      `${state?.attention}:${state?.reason} ${state?.line ?? ""}`,
    );
  }
};

try {
  if (process.env.SPIKE_ONLY !== "page") await fromChat();
  await fromPage();
} finally {
  for (const e of entries(main)) if (e.customType?.includes("error")) console.log("extension error:", JSON.stringify(e).slice(0, 400));
  await host.drainAll(5_000);
  await gooko.stop();
  await gooko.dispose();
  store.close();
  if (process.env.SPIKE_KEEP) console.log("kept", root);
  else rmSync(root, { recursive: true, force: true });
}
summary();
