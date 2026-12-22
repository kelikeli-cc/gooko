// Pi bridge tools for tasks: an assistant reads and keeps its list, a session keeps
// its own task. Nobody sets where a task stands: the server works it out from the session's facts, these marks and the
// task's park.
import { defineTool, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

type HostCall = <T>(ctx: ExtensionContext, method: string, payload: unknown) => Promise<T | undefined>;
type JsonWrap = (value: unknown) => { content: { type: "text"; text: string }[]; details: unknown };

const STATES =
  "`attention` and `reason` are worked out by the server and cannot be set; the first that holds wins. blocked: question (a question waits on your person), failed (its last turn or its setup failed). parked: set aside, by your person (later) or by an assistant or a session (`waiting_on`); `parked_by`, `parked_days`, `park_note` and `park_until` say more. yours: todo (something for them to look at or do; a session's `wrap_up` todo becomes one when its turn ends), ready (finished, for them to mark done), woke (their park's time came), due (their own task, due today or earlier). running (`activity` says what keeps it busy). news: reply (a reply they have not read). quiet: idle (`activity` checks: its pull request's checks still run), no_session (nobody is on it), mine (their own, not due). done (`done_by` server: finished by itself, its pull request merged or nothing moving on it for a week). `marked_by` says who wrote a set-aside, ready or needs-you mark: an assistant, the task's session (your person talks to a session directly too; it says when their own message started that turn, and the session's digest shows what they said), or the server (a merged pull request).";

const resources = Type.Optional(
  Type.Array(
    Type.Object({
      kind: Type.Optional(Type.String({ description: "doc, sheet, pr, ticket, mail, chat, file, other" })),
      name: Type.String({ description: "Its name as your person knows it" }),
      link: Type.Optional(Type.String({ description: "Its https address, exactly as the tool that showed it to you gave it" })),
    }),
    { description: "The pages behind the work or made by it, at most 5. Replaces the whole list" },
  ),
);

/** Where a suggestion or a task comes from: the server makes one key of it, so the same thing is one thing whoever finds it. */
const sourceParam = Type.Optional(
  Type.Object(
    {
      link: Type.Optional(Type.String({ description: "Its https address, exactly as the tool that showed it to you gave it" })),
      app: Type.Optional(Type.String({ description: "The app it is in (github, slack, jira, linear, mail, calendar…), with `id`, when there is no link" })),
      id: Type.Optional(
        Type.String({ description: "Its id in that app: owner/repo#number, a channel and a message's time, a ticket's key, a mail conversation's id" }),
      ),
      thread: Type.Optional(Type.String({ description: "For a reply in a thread: the id of the thread's first message" })),
    },
    { description: "The pull request, message, ticket or mail this is about, when there is one" },
  ),
);

/** A suggestion's own fields, the same for suggest_task and for the one a routine's notify_owner may carry. */
const suggestionFields = {
  title: Type.String({ description: "The work, one line of at most 80 characters, starting with what would be done" }),
  why: Type.Optional(Type.String({ description: "Why now, at most 100 characters" })),
  noticed: Type.Optional(Type.String({ description: "What you saw, one or two sentences: who, what, when" })),
  plan: Type.Optional(Type.String({ description: "How you would go about it, two to four short steps" })),
  source: sourceParam,
  source_updated_at: Type.Optional(
    Type.String({
      description: "When its source last changed, ISO-8601, as the app says. A suggestion that went unanswered comes back only when this is newer",
    }),
  ),
  priority: Type.Optional(Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")])),
  list: Type.Optional(
    Type.String({
      description:
        "Gooko and its routines only: the assistant whose area this work is in (its id or name, see <gooko-assistants>). It goes on that assistant's list, and that assistant's session does it when your person starts it. Leave out for your own",
    }),
  ),
};

/**
 * The marks that say why work stopped. A session says "theirs to look at" with `wrap_up`'s todo; a task with no session
 * has `needs_you`. The todo means it is their turn now, so a session that waits or is stuck leaves it out (D29).
 */
const notTheirTurn = (session: boolean) =>
  session
    ? ". A `wrap_up` todo says it is your person's turn now and would replace this mark: leave it out, unless there is something they can do right now"
    : "";
const marksFor = (session: boolean) => ({
  waiting_on: Type.Optional(
    Type.String({
      description: `The work stopped on something other than your person: one sentence on who or what it waits on (as your person knows them) or why it is stuck. Sets the task aside, off their list, until \`until\`, until something needs them, or until ${session ? "this session's" : "its session's"} next turn. \`none\` takes it off${notTheirTurn(session)}`,
    }),
  ),
  until: Type.Optional(
    Type.String({
      description: "With waiting_on: when to bring it back to your person by itself, ISO-8601 with the offset (when they or the source gave a time)",
    }),
  ),
  ready_to_close: Type.Optional(
    Type.Boolean({
      description: `true: the work is finished and nothing is left for anyone; your person closes the task themselves. Not for something they still have to send, merge or do by hand: that is theirs to look at (${session ? "give it as `wrap_up`'s todo" : "a session gives it as `wrap_up`'s todo; a task with no session takes needs_you review"}). false takes the mark off`,
    }),
  ),
  done_note: Type.Optional(Type.String({ description: "With ready_to_close: what came out, one or two sentences that read without the conversation" })),
  resources,
});

export function createTaskTools(host: HostCall, json: JsonWrap) {
  const suggestions = Type.Optional(
    Type.Boolean({ description: "Also the suggestions that wait on the list for your person; `from_this_routine` marks the ones this routine made" }),
  );
  /** A routine reads the list of the conversation it runs for: it has no list of its own to choose. */
  const listTasksOf = (run: boolean) =>
    defineTool({
      name: "list_tasks",
      label: "List tasks",
      description: run
        ? `The tasks on the list of the conversation this routine runs for that are not finished, and the ones finished in the last three days. ${STATES}`
        : `The tasks on your list that are not finished, and the ones finished in the last three days. Your person's own Gooko sees every assistant's list (\`list: "mine"\` for its own only). ${STATES}`,
      parameters: run
        ? Type.Object({ suggestions })
        : Type.Object({
            list: Type.Optional(
              Type.Union([Type.Literal("mine"), Type.Literal("all")], { description: "Gooko only: its own list, or every assistant's (default)" }),
            ),
            project: Type.Optional(
              Type.String({
                description:
                  "Only this project's open tasks that a new session there could carry on: look before create_session in a project, to pass its `task`",
              }),
            ),
            suggestions,
          }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "list_tasks", params));
      },
    });
  const assistant = [
    listTasksOf(false),
    defineTool({
      name: "save_task",
      label: "Save task",
      description:
        "Add a task to your list, or change one (`id`). A session you open with create_session gets its task by itself, so this is for work with no session: something you did here and want on record, something that waits, something your person keeps as their own (`whose: person`, which you then leave alone). Do not call save_task and then run multi-step testing, browser investigations, or coding inline in this assistant chat—call create_session instead (it creates the task for you). Adding one that is already there adds nothing and returns it with `existing: true`. The marks below say why the work stopped; writing one takes off the ones it contradicts, and the next turn of the task's session clears them all. A task your person set aside stays so until they take it back or something needs them.",
      parameters: Type.Object({
        id: Type.Optional(Type.String({ description: "The task to change; leave out to add one" })),
        title: Type.Optional(Type.String({ description: "One line, at most 140 characters (required for a new task)" })),
        summary: Type.Optional(Type.String({ description: "One or two sentences on where it stands, for someone who opens it fresh" })),
        whose: Type.Optional(Type.Union([Type.Literal("assistant"), Type.Literal("person")], { description: "Whose it is to do (default: yours)" })),
        parent: Type.Optional(Type.String({ description: "The id of the open task this one is part of. `none` clears it" })),
        needs_you: Type.Optional(
          Type.Union([Type.Literal("input"), Type.Literal("review"), Type.Literal("none")], {
            description:
              "It waits on your person: for an answer (input), or to look at or do something (review). A session says this itself (ask_user, or `wrap_up`'s todo, which shows here as review), so set it on a task with no session. `none` takes it off, as when they already did what a todo asked",
          }),
        ),
        needs_text: Type.Optional(Type.String({ description: "With needs_you: the question, or what is ready and what to do with it" })),
        ...marksFor(false),
        source: sourceParam,
        due_on: Type.Optional(Type.String({ description: "YYYY-MM-DD, only when your person or the source gave a date. `none` clears it" })),
        priority: Type.Optional(Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")])),
        list: Type.Optional(Type.String({ description: "Gooko only: move it to this assistant's list (its id or name, `main` for Gooko's own)" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "save_task", params));
      },
    }),
    defineTool({
      name: "archive_task",
      label: "Archive task",
      description:
        "Take a task off the list without finishing it, as when your person drops the work (`restore: true` brings it back). Its session, if it has one, is archived with it and does not come back.",
      parameters: Type.Object({
        id: Type.String({ description: "The task's id" }),
        restore: Type.Optional(Type.Boolean({ description: "Bring an archived task back" })),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "archive_task", params));
      },
    }),
  ];
  const closeTask = (session: boolean) =>
    defineTool({
      name: "close_task",
      label: "Close task",
      description: `Mark ${session ? "this session's task" : "a task"} done, on your person's own word: it is refused unless their message started this turn and says it is done or asks you to close it. Finished work that they have not called done is shown with ready_to_close instead. Nothing is deleted: ${session ? "this session stays, and your person writing here again opens the task again" : "its session stays, and your person writing there again opens the task again"}.`,
      parameters: session ? Type.Object({}) : Type.Object({ id: Type.String({ description: "The task's id" }) }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "close_task", params));
      },
    });
  const session = [
    defineTool({
      name: "update_task",
      label: "Update task",
      description:
        "Keep this session's task true where the server cannot see it. Whether you are running, stopped on a question (ask_user) or on a `wrap_up` todo, or failed, it sees by itself; say here that the work waits on someone else or is stuck (waiting_on), or is finished, and which pages it rests on. A new turn clears these marks, so say again where things stand before you stop. Refused when this session has no task.",
      parameters: Type.Object({
        summary: Type.Optional(Type.String({ description: "One or two sentences on where the work stands, for someone who opens the task fresh" })),
        ...marksFor(true),
      }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "update_own_task", params));
      },
    }),
    closeTask(true),
  ];
  const suggest = [
    defineTool({
      name: "suggest_task",
      label: "Suggest task",
      description:
        "Suggest a piece of work for your person to pick up or leave: it shows among their suggestions without a notification, and becomes a task only when they add it. For something you noticed that is worth doing and can wait until they next look. Not for what cannot wait (a routine notifies with notify_owner, which may carry a suggestion), and not for what they asked you to do, which is a task. The server keeps each source to one waiting suggestion; its answer says when nothing was added, and why. Asked in a conversation what else is worth doing, suggest at most three.",
      parameters: Type.Object(suggestionFields),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "suggest_task", params));
      },
    }),
    defineTool({
      name: "dismiss_suggestion",
      label: "Take back suggestion",
      description:
        "Take back a waiting suggestion that no longer holds: the message was answered, the bill was paid, the pull request was merged. A routine that suggests reads the ones it made before (list_tasks with `suggestions`) and takes back those. Not a way to decide for your person: one that still holds stays until they answer it.",
      parameters: Type.Object({ id: Type.String({ description: "The suggestion's id" }) }),
      async execute(_id, params, _signal, _onUpdate, ctx) {
        return json(await host(ctx, "dismiss_suggestion", params));
      },
    }),
  ];
  return { assistant: [...assistant, closeTask(false), ...suggest], session, run: [listTasksOf(true), ...suggest] };
}
