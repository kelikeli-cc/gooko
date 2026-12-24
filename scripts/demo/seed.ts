// Writes the demo's story (story.ts) into a Gooko home of its own: the database, the assistants, the projects with real
// Git repositories and worktrees, and what `gh` is to answer. It uses the server's own functions, so the demo keeps up
// with how Gooko stores things.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Cron } from "croner";
import { saveAssistant, saveUserContext } from "../../src/assistant.ts";
import { designAvatars } from "../../src/avatar.ts";
import { memberMessage } from "../../src/gooko/dialog-access.ts";
import { saveIdentity } from "../../src/gooko/identity.ts";
import { ensurePersonPiDir } from "../../src/gooko/person.ts";
import { gookoHome, prepareHome } from "../../src/home.ts";
import { pick } from "../../src/local-text.ts";
import { mainOf } from "../../src/people.ts";
import { saveProject } from "../../src/projects.ts";
import type { AvatarSpec } from "../../src/protocol.ts";
import { BUILTIN_SCHEDULES } from "../../src/routines/builtins.ts";
import { DEFAULT_TIMEZONE } from "../../src/routines/cron.ts";
import { validateScheduleInput } from "../../src/routines/scheduler.ts";
import { notesHeadline } from "../../src/sessions/news.ts";
import { runResultCard } from "../../src/sessions/result-cards.ts";
import { savePersonSettings, saveSettings } from "../../src/settings.ts";
import { extractAskQuestionsFromCall } from "../../src/shared/ask-questions.ts";
import { type NoteDetails, Store } from "../../src/store.ts";
import { TaskStore } from "../../src/tasks/store.ts";
import { CONVERSATION_HEADER } from "./model.ts";
import { type DemoLanguage, FILES, type Line, MORNING_BRIEF, type Story } from "./story.ts";

const MODEL = "anthropic/claude-sonnet-5-5";
const MINUTE = 60_000;
const here = dirname(fileURLToPath(import.meta.url));

/** Where one language's demo lives. Everything it writes is under `root`. */
export const demoPlaces = (root: string) => ({
  root,
  /** GOOKO_HOME. */
  home: join(root, "gooko"),
  /** The made-up person's home folder: HOME of the demo's server. */
  user: join(root, "alice"),
  bin: join(root, "bin"),
  /** The desktop app's profile. */
  window: join(root, "window"),
});

/** The picture that comes with Gooko, or a drawn one: the first design on that background. */
function avatarOf(avatar: NonNullable<Story["assistants"][number]["avatar"]>): AvatarSpec {
  if (avatar === "starlight") return { kind: "preset", id: avatar };
  return { kind: "art", art: designAvatars("demo", 12).find((art) => art.bg === avatar.background)! };
}

type Entry = { readonly id: string } & Record<string, unknown>;

const usage = { input: 1200, output: 300, cacheRead: 0, cacheWrite: 0, totalTokens: 1500, cost: { total: 0 } };

export async function seedDemo(root: string, story: Story, language: DemoLanguage, modelUrl: string): Promise<{ readonly token: string }> {
  const places = demoPlaces(root);
  const code = join(places.user, "Code");
  for (const dir of [code, places.bin, places.window]) mkdirSync(dir, { recursive: true });

  // No request leaves this computer: Git may not use the network, and `gh` is the demo's own.
  writeFileSync(
    join(places.user, ".gitconfig"),
    '[user]\n\tname = Alice\n\temail = alice@example.com\n[protocol "https"]\n\tallow = never\n[protocol "ssh"]\n\tallow = never\n',
  );
  const gh = join(places.bin, "gh");
  writeFileSync(gh, `#!/bin/sh\nexec "${process.execPath}" "${join(here, "gh.mjs")}" "${join(root, "prs.json")}" "$@"\n`);
  chmodSync(gh, 0o755);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: { PATH: process.env.PATH, HOME: places.user, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8" }).trim();

  const home = gookoHome({ GOOKO_HOME: places.home });
  prepareHome(home);
  const anthropic = { baseUrl: modelUrl, apiKey: "demo", headers: { [CONVERSATION_HEADER]: "$GOOKO_CONVERSATION" } };
  writeFileSync(join(home.piDir, "models.json"), JSON.stringify({ providers: { anthropic } }));
  const worktrees = join(home.root, "worktrees");
  saveSettings(home, { model: MODEL, worktreeRoot: worktrees, branchPrefix: "alice/", memoryCapture: { enabled: false }, memoryDream: { enabled: false } });

  const store = new Store(join(home.root, "server", "app.sqlite"));
  const { db } = store.files;
  const now = Date.now();
  const owner = store.accounts.owner().id;
  store.accounts.renameUser(owner, story.person);
  savePersonSettings(home, owner, { replyLanguage: story.replyLanguage });
  saveUserContext(home, owner, story.about);
  ensurePersonPiDir(home, owner);
  const main = mainOf(owner);
  // Gooko's own working folder, where the apps may open files from.
  const files = join(home.root, "users", owner, "gooko");
  mkdirSync(files, { recursive: true });
  for (const from of ["shared", language]) cpSync(join(here, "files", from), files, { recursive: true });

  // The other person here: a member with a phone of their own.
  const partner = store.accounts.createMember(story.partner.name).id;
  store.redeemPairingCode(store.createPairingCode(partner), story.partner.device);
  saveIdentity(home, partner, { name: story.partner.gooko });

  const brief = BUILTIN_SCHEDULES.find((routine) => routine.id === MORNING_BRIEF)!;
  const routines = [
    { ...brief, name: pick(brief.name, language), description: pick(brief.description, language), cronExpr: brief.cronExpr!, delivery: "findings" as const },
    ...story.routines.map((routine) => ({
      ...routine,
      builtin: undefined,
      kind: "cron" as const,
      prompt: routine.description,
      delivery: "conversation" as const,
    })),
  ];
  /** When a routine last ran before `before`. */
  const lastRun = (cronExpr: string, before: number) =>
    new Cron(cronExpr, { timezone: DEFAULT_TIMEZONE, paused: true }).previousRuns(1, new Date(before))[0]!.getTime();

  let count = 0;
  const message = (at: number, value: Record<string, unknown>): Entry => ({
    id: `demo${++count}`,
    type: "message",
    timestamp: new Date(at).toISOString(),
    message: value,
  });
  const assistant = (at: number, content: readonly unknown[], stopReason: "stop" | "toolUse"): Entry =>
    message(at, { role: "assistant", content, stopReason, usage, model: MODEL.split("/")[1], provider: "anthropic" });
  const result = (at: number, toolCallId: string, toolName: string, text: string): Entry =>
    message(at, { role: "toolResult", toolCallId, toolName, content: [{ type: "text", text }], isError: false });
  const custom = (at: number, customType: string, content: string, details: Record<string, unknown>): Entry => ({
    id: `demo${++count}`,
    type: "custom_message",
    customType,
    timestamp: new Date(at).toISOString(),
    content,
    display: true,
    details,
  });
  const write = (conversation: string, lines: readonly Line[]) => {
    let at = now - 60 * MINUTE;
    const entries = lines.flatMap((written, index): Entry[] => {
      const line = JSON.parse(JSON.stringify(written).replaceAll(FILES, files)) as Line;
      at = line.minutesAgo === undefined ? at + 6_000 : now - line.minutesAgo * MINUTE;
      const notes = (text: string, details: Record<string, unknown>) =>
        custom(at, "gooko-notes", `[Gooko notes]\n${text}`, { mode: "wake", noteIds: [1], ...details });
      const headed = (text: string, details: NoteDetails) => notes(text, { ...notesHeadline([{ text, details }]) });
      if ("user" in line) return [message(at, { role: "user", content: [{ type: "text", text: line.user }] })];
      if ("routine" in line) {
        const { name, cronExpr, delivery } = routines.find((routine) => routine.id === line.routine)!;
        const next = lines.slice(index + 1).find((later) => later.minutesAgo !== undefined)?.minutesAgo ?? 0;
        at = lastRun(cronExpr, now - next * MINUTE);
        return [
          delivery === "conversation"
            ? custom(at, "gooko-routine-result", `Routine result: ${name}\n\n${line.says}`, { name })
            : headed(line.says, { kind: "routine", routine: name }),
        ];
      }
      if ("fromPartner" in line) {
        const { name: person, gooko } = story.partner;
        return [headed(memberMessage(person, gooko, line.fromPartner), { kind: "member", person, assistant: gooko })];
      }
      if ("card" in line) {
        const { id: conversationId, title } = story.sessions.find((session) => session.id === line.card)!;
        const run = { kind: "session", conversationId, title, state: "done", fromSeq: 0, toSeq: store.lastSeq(conversationId) } as const;
        return [notes(title, { cards: [runResultCard(store, run, at)] })];
      }
      const call = `call${++count}`;
      if ("tool" in line) {
        const started = at;
        at += (line.seconds ?? 2) * 1000;
        return [
          assistant(started, [{ type: "toolCall", id: call, name: line.tool, arguments: line.args }], "toolUse"),
          result(at, call, line.tool, line.result),
        ];
      }
      const text = { type: "text", text: line.reply };
      if (!line.todo && !line.next) return [assistant(at, [text], "stop")];
      const wrapUp = { ...(line.todo ? { todo: line.todo } : {}), replies: (line.next ?? []).map((label) => ({ label })) };
      return [
        assistant(at - 2_000, [{ type: "toolCall", id: call, name: "wrap_up", arguments: wrapUp }], "toolUse"),
        result(at - 1_500, call, "wrap_up", "ok"),
        assistant(at, [text], "stop"),
      ];
    });
    store.appendEntries(conversation, entries);
  };

  // Projects: a repository each, its `main` also what `origin/main` points at.
  const projects = new Map<string, { readonly id: string; readonly repo: string }>();
  for (const project of story.projects) {
    const repo = join(code, project.id);
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    for (const [path, text] of Object.entries(project.files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "init");
    git(repo, "remote", "add", "origin", `https://github.com/acme/${project.id}.git`);
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    projects.set(project.id, { id: await saveProject(home, { userId: owner, title: project.title, folders: [repo] }), repo });
  }

  store.upsertConversation({ id: main, kind: "main", cwd: files, title: "Gooko", userId: owner, ownerConversation: main });

  const pullRequests: unknown[] = [];
  const tasks = new TaskStore(db);
  for (const session of story.sessions) {
    const project = session.project ? projects.get(session.project) : undefined;
    let cwd = project?.repo ?? files;
    if (project && session.branch) {
      cwd = join(worktrees, project.id, session.id);
      git(project.repo, "worktree", "add", "-q", "-b", session.branch, cwd, "origin/main");
      for (const [path, text] of Object.entries(session.changes ?? {})) {
        mkdirSync(dirname(join(cwd, path)), { recursive: true });
        writeFileSync(join(cwd, path), text);
      }
      if (session.commit) {
        git(cwd, "add", "-A");
        git(cwd, "commit", "-qm", session.commit);
      }
      if (session.pr) git(cwd, "update-ref", `refs/remotes/origin/${session.branch}`, "HEAD");
    }
    store.upsertConversation({
      id: session.id,
      kind: "session",
      cwd,
      title: session.title,
      userId: owner,
      ownerConversation: main,
      model: MODEL,
      ...(project ? { project: project.id } : {}),
      ...(project && session.branch
        ? {
            branch: session.branch,
            base: "origin/main",
            workspaces: [
              { repo: project.repo, name: session.project!, path: cwd, git: true, worktree: true, branch: session.branch, base: "origin/main", primary: true },
            ],
          }
        : {}),
    });
    write(session.id, session.lines);
    db.prepare("UPDATE conversations SET created_at = ?, moved_at = ? WHERE id = ?").run(
      now - session.createdMinutesAgo * MINUTE,
      now - session.createdMinutesAgo * MINUTE,
      session.id,
    );
    store.setUnread(session.id, session.unread ?? false);
    const repliedAt = now - (session.lines.findLast((line) => line.minutesAgo !== undefined)?.minutesAgo ?? 0) * MINUTE;
    const { needsText, doneMinutesAgo, doneNote, laterDays, laterNote } = session.task ?? {};
    if (needsText) tasks.update(session.id, { needsKind: "review", needsText, markedBy: "session" }, repliedAt);
    if (doneMinutesAgo) tasks.update(session.id, { doneAt: now - doneMinutesAgo * MINUTE, doneBy: "person", doneNote: doneNote ?? null }, now);
    if (laterDays) tasks.update(session.id, { parkedAt: now, parkUntil: now + laterDays * 24 * 60 * MINUTE, parkNote: laterNote ?? null }, now);
    if (session.question) {
      const id = `ask-${session.id}`;
      const call = { id, name: "ask_user", arguments: { questions: [session.question] } };
      const at = repliedAt + MINUTE;
      store.appendEntries(session.id, [
        assistant(at, [{ type: "toolCall", ...call }], "toolUse"),
        result(at + 1000, id, "ask_user", '{"status":"awaiting_owner_response"}'),
      ]);
      store.attention.open({
        id,
        conversationId: session.id,
        kind: "question",
        payload: { callId: id, questions: extractAskQuestionsFromCall(call) },
      });
    }
    if (session.pr) {
      const { number, checks, state = "OPEN" } = session.pr;
      const at = new Date(now - 20 * MINUTE).toISOString();
      pullRequests.push({
        number,
        url: `https://github.com/acme/${session.project}/pull/${number}`,
        title: session.commit,
        state,
        isDraft: false,
        baseRefName: "main",
        headRefName: session.branch,
        headRepositoryOwner: { login: "acme" },
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        reviewDecision: "",
        author: { login: "alice" },
        createdAt: at,
        headRefOid: git(cwd, "rev-parse", "HEAD"),
        additions: 21,
        deletions: 1,
        comments: [],
        statusCheckRollup: Object.entries(checks).map(([name, status]) => ({
          __typename: "CheckRun",
          name,
          status: status === "pass" ? "COMPLETED" : "IN_PROGRESS",
          conclusion: status === "pass" ? "SUCCESS" : null,
          startedAt: at,
        })),
      });
    }
  }
  writeFileSync(join(root, "prs.json"), JSON.stringify(pullRequests));

  write(main, story.main);
  for (const { name, description, avatar, color, unread, lines } of story.assistants) {
    const look = { ...(avatar ? { avatar: avatarOf(avatar) } : {}), ...(color ? { color } : {}) };
    const { assistant: made, dir } = saveAssistant(home, { userId: owner, name, description, ...look });
    const id = made.conversationId;
    store.upsertConversation({ id, kind: "assistant", cwd: dir, title: name, userId: owner, ownerConversation: id });
    write(id, lines);
    store.setUnread(id, unread ?? false);
  }

  for (const routine of routines) {
    const { builtin } = routine;
    store.upsertSchedule({ ...validateScheduleInput({ ...routine, userId: owner }, now), ...(builtin ? { builtin } : {}) });
    store.updateScheduleAfterRun(routine.id, { lastRunAt: lastRun(routine.cronExpr, now), lastStatus: "ok" });
  }
  for (const { project, ...suggestion } of story.suggestions) {
    store.suggestions.suggest({
      ...suggestion,
      userId: owner,
      list: main,
      sourceKind: "routine",
      routineId: MORNING_BRIEF,
      ...(project ? { projectId: projects.get(project)!.id } : {}),
    });
  }
  const { token } = store.registerDevice("Demo");
  store.close();
  return { token };
}
