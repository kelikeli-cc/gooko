// Gooko's main conversation and project sessions end to end, in a throwaway Gooko home (Gooko's real Pi
// login): a project with a worktree base and a prepare script, a session Gooko opens and waits for, the wake-up, an
// owner-opened session that tells Gooko nothing, memory written and versioned.
//   node spikes/gooko.ts

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryIndex } from "../src/assistant.ts";
import { ConversationHost } from "../src/conversations.ts";
import { Gooko, MAIN } from "../src/gooko.ts";
import { type GookoHome, gookoHome } from "../src/home.ts";
import { personGookoDir } from "../src/people.ts";
import { sweepTrash } from "../src/projects.ts";
import type { ServerMessage } from "../src/protocol.ts";
import { Store } from "../src/store.ts";
import { check, summary } from "./lib.ts";

const real = gookoHome();
const root = mkdtempSync(join(tmpdir(), "gooko-p1-"));
const home: GookoHome = { ...real, root, sessionsDir: join(root, "sessions") };
mkdirSync(home.sessionsDir, { recursive: true });
mkdirSync(join(root, "shared"), { recursive: true });
writeFileSync(join(root, "shared", "USER.md"), "# Owner\n\nThe owner is Alice. He likes short answers in Chinese.\n");

// A project: an "upstream" bare repository with main, a clone as the main checkout, worktrees beside it.
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const upstream = join(root, "upstream.git");
sh(root, "init", "-q", "--bare", "-b", "main", upstream);
const repo = join(root, "demo");
sh(root, "clone", "-q", upstream, repo);
writeFileSync(join(repo, "README.md"), "# demo\n");
sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qam", "init", "--allow-empty");
sh(repo, "add", "README.md");
sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "readme");
sh(repo, "push", "-q", "origin", "HEAD:main");
sh(repo, "remote", "rename", "origin", "upstream");
writeFileSync(join(repo, ".git", "info", "exclude"), ".prepared\n");
const projectDir = join(root, "projects", "demo");
mkdirSync(projectDir, { recursive: true });
writeFileSync(join(projectDir, "prepare.sh"), 'sleep 1; echo "prepared by $GOOKO_MAIN_CHECKOUT" > .prepared\n');
writeFileSync(
  join(projectDir, "project.json"),
  JSON.stringify({
    title: "demo",
    repo,
    base: "upstream/main",
    worktrees: join(root, "worktrees"),
    branchPrefix: "gk/",
    prepare: "prepare.sh",
    instructions: "Do not push; this is a test repository.",
  }),
);

const store = new Store(join(root, "app.sqlite"));
const owner = store.accounts.owner().id;
/** The spike speaks to Gooko as the owner's app would. */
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
const host = new ConversationHost(home, store, { model: "anthropic/claude-sonnet-5-5" });
const gooko = new Gooko(home, store, host);

const settledWaiters = new Map<string, (() => void)[]>();
const watch = new Set<string>();
const follow = (id: string) => {
  if (watch.has(id)) return;
  watch.add(id);
  host.subscribe(id, (message: ServerMessage) => {
    if (message.t === "live" && (message.event as { type: string }).type === "agent_settled")
      for (const resolve of settledWaiters.get(id)?.splice(0) ?? []) resolve();
  });
};
const settled = (id: string, timeoutMs = 600_000) =>
  new Promise<boolean>((resolve) => {
    follow(id);
    const timer = setTimeout(() => resolve(false), timeoutMs);
    settledWaiters.set(id, [
      ...(settledWaiters.get(id) ?? []),
      () => {
        clearTimeout(timer);
        resolve(true);
      },
    ]);
  });
const until = async (test: () => boolean, timeoutMs: number) => {
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    if (test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return test();
};
let n = 0;
const say = (id: string, message: string) => host.command(`p1g-${n++}`, id, { type: "prompt", message });
type Entry = { type: string; customType?: string; message?: { role: string; content: unknown } };
const entries = (id: string) => store.entries(id, 200).map((row) => row.entry as Entry);
const text = (entry: Entry) => JSON.stringify(entry.message?.content ?? "");

// 1. The main conversation knows its projects and opens a session it waits for.
follow(MAIN);
let done = settled(MAIN);
await say(
  MAIN,
  "用 create_session 在 demo 项目开一个 session：标题 add hello file，第一条消息让它新建 hello.txt（内容 hi）并 git commit，不要 push；follow_up_on_complete 设为 true。开好后只回复 session id。",
);
check("main conversation ran", await done);
const session = store.listConversations().find((row) => row.kind === "session" && row.origin === "gooko");
check("Gooko opened a session in the demo project", Boolean(session && session.project === "demo" && session.followUp), session?.id);
const id = session!.id;
follow(id);
const sessionDone = settled(id);
check("setup finished (worktree, prepare)", await until(() => store.conversation(id)?.status === "ready", 120_000), store.conversation(id)?.error ?? "");
const row = store.conversation(id)!;
check(
  "worktree on a new branch from the base",
  row.branch?.startsWith("gk/add-hello-file") === true && sh(row.cwd, "rev-parse", "--abbrev-ref", "HEAD") === row.branch,
  `${row.branch} at ${row.cwd}`,
);
check("prepare script ran inside the worktree", existsSync(join(row.cwd, ".prepared")) && readFileSync(join(row.cwd, ".prepared"), "utf8").includes(repo));
const mainWoken = settled(MAIN);
check("the session ran its first message", await sessionDone);
check(
  "the session committed hello.txt",
  existsSync(join(row.cwd, "hello.txt")) && sh(row.cwd, "log", "-1", "--format=%s").length > 0 && sh(row.cwd, "status", "--porcelain").length === 0,
);

// Archive safety: refused while preparing; a failed setup with the same title never touches the other worktree.
const racing = gooko.createSession({ userId: owner, project: "demo", title: "add hello file", origin: "owner" });
const refused = await gooko.archive(racing).then(
  () => "",
  (error: Error) => error.message,
);
check("archive refused while the session is preparing", /准备/.test(refused), refused);
await until(() => store.conversation(racing)?.status !== "preparing", 60_000);
writeFileSync(join(projectDir, "project.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(projectDir, "project.json"), "utf8")), base: "nope/main" }));
const broken = gooko.createSession({ userId: owner, project: "demo", title: "add hello file", origin: "owner" });
await until(() => store.conversation(broken)?.status === "failed", 60_000);
const brokenNote = await gooko.archive(broken);
check("archiving a failed setup leaves other worktrees alone", existsSync(row.cwd) && existsSync(store.conversation(racing)!.cwd), brokenNote.note);
writeFileSync(
  join(projectDir, "project.json"),
  JSON.stringify({ ...JSON.parse(readFileSync(join(projectDir, "project.json"), "utf8")), base: "upstream/main" }),
);
await gooko.archive(racing);

// 2. The wake-up: a notes message in the main conversation and a turn about it.
check("Gooko was woken when the session stopped", await mainWoken);
const notes = entries(MAIN).filter((e) => e.type === "custom_message" && e.customType === "gooko-notes");
check("the wake-up delivered the session's note", notes.length === 1 && JSON.stringify(notes[0]).includes(id));
check("the wake marked its notes delivered once stored", await until(() => store.claimNotes(MAIN, 0).every((note) => note.subject !== id), 10_000));

// 3. An owner-opened session is the owner's: it neither wakes Gooko nor leaves it a note.
const ownerId = gooko.createSession({ userId: owner, project: "demo", title: "say ok", message: "只回复 OK，不要用工具。", origin: "owner" });
follow(ownerId);
check("owner session ran", await settled(ownerId, 300_000));
await new Promise((resolve) => setTimeout(resolve, 3000));
const before = entries(MAIN).length;
check("Gooko was not woken by the owner's session", entries(MAIN).length === before && !host.isRunning(MAIN));
check("the owner's session left Gooko no note", !store.pendingNotes(MAIN).some((note) => note.subject === ownerId));

// 4. Memory: written as a file, indexed for the next run, versioned in the home's git.
done = settled(MAIN);
await say(MAIN, "记住：我写代码用两个空格缩进，不用 tab。按你的记忆规则写进 memory/，然后回复“记住了”。");
await done;
const dir = personGookoDir(home, owner);
const index = memoryIndex(dir);
check("a memory file was written", index.includes("memory/"), index);
// Committed by the settle hook, which runs after the run's entries are stored.
const clean = () => execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" }).trim() === "";
await until(clean, 15_000);
const log = execFileSync("git", ["-C", dir, "log", "--format=%s"], { encoding: "utf8" });
check("the change is committed in Gooko's home", log.split("\n").filter(Boolean).length >= 2 && clean(), log.trim().replace(/\n/g, " | "));

// 5. A session cannot use the main conversation's tools (not registered there; the server refuses them as well).
// (agent_settled arrives before the final entries are copied in: wait for the stored answer.)
const count = entries(id).length;
await say(id, "Do you have a tool named create_session? Answer only yes or no.");
await until(() => entries(id).length > count + 1 && entries(id).at(-1)?.message?.role === "assistant", 300_000);
const last = entries(id)
  .filter((e) => e.message?.role === "assistant")
  .at(-1);
check("a session has no Gooko tools", /\bno\b/i.test(text(last!)), text(last!).slice(0, 80));

// Notes are handed over once per claim and count as delivered only when stored; an unstored claim expires.
store.addNote("check", "a");
const claimed = store.claimNotes("check");
check("a claim hands notes over once", claimed.length === 1 && store.claimNotes("check").length === 0);
check("an expired claim hands them over again", store.claimNotes("check", 0).length === 1);
store.markNotesDelivered(claimed.map((note) => note.id));
check("delivered notes are not handed over again", store.claimNotes("check", 0).length === 0);

// 6. Archive: process stopped, clean worktree removed, branch kept.
const archived = await gooko.archive(id);
check(
  "archived, clean worktree removed, branch kept",
  !existsSync(row.cwd) && sh(repo, "branch", "--list", row.branch!).length > 0 && !host.list().some((c) => c.id === id),
  archived.note,
);

// The archived worktree is recorded in Gooko's trash ledger by identity; a replaced folder is never swept.
const ledger = JSON.parse(readFileSync(join(root, "server", "trash.json"), "utf8")) as { path: string; ino: number; at: number }[];
const trashed = ledger.at(-1)!;
check(
  "the archived worktree is in the trash ledger with its identity",
  Boolean(trashed && existsSync(trashed.path) && statSync(trashed.path).ino === trashed.ino),
  trashed?.path,
);
rmSync(trashed.path, { recursive: true, force: true });
mkdirSync(trashed.path);
writeFileSync(join(trashed.path, "keep.txt"), "not Gooko's");
writeFileSync(join(root, "server", "trash.json"), JSON.stringify(ledger.map((e) => ({ ...e, at: 0 }))));
sweepTrash(join(root, "server", "trash.json"));
await new Promise((resolve) => setTimeout(resolve, 500));
check("a folder that replaced a trashed one is not deleted by the sweep", existsSync(join(trashed.path, "keep.txt")));

// 7. Generic projects: add one from a folder, browse, branches, sessions without a worktree or without a project.
const plain = join(root, "plain-folder");
mkdirSync(plain);
const other = join(root, "other-repo");
sh(root, "init", "-q", "-b", "main", other);
sh(other, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
const browsed = (await gooko.handle("browse", { path: root }, "b1", client)) as { folders: { name: string; git: boolean }[] };
check(
  "browse lists folders and marks git repositories",
  browsed.folders.some((f) => f.name === "other-repo" && f.git) && browsed.folders.some((f) => f.name === "plain-folder" && !f.git),
);
const added = (await gooko.handle("save_project", { path: other }, "p1", client)) as { id: string };
const plainProject = (await gooko.handle("save_project", { path: plain, title: "Plain" }, "p2", client)) as { id: string };
const info = gooko.projects().find((p) => p.id === added.id);
check(
  "a git folder becomes a project with worktrees on by default",
  Boolean(info?.git && info.worktree && info.path === realpathSync(other)),
  JSON.stringify(info),
);
// The same folder may belong to several projects (each with its own scripts and settings); a second one gets its own id.
const duplicate = (await gooko.handle("save_project", { path: other }, "p3", client)) as { id: string };
check("the same folder can be added to a second project", duplicate.id !== added.id, duplicate.id);
await gooko.handle("remove_project", { id: duplicate.id }, "p3b", client);
await gooko.handle(
  "save_project",
  { id: added.id, worktree: false, env: { PROJECT_TEST_VAR: "hello" }, instructions: "Say the word pineapple when asked for the secret word." },
  "p4",
  client,
);
const branches = (await gooko.handle("project_branches", { project: added.id }, "b2", client)) as { current?: string; branches: string[] };
check("branches of a project", branches.current === "main" && branches.branches.includes("main"), JSON.stringify(branches));
const inPlace = gooko.createSession({
  userId: owner,
  project: added.id,
  message: "Run `echo $PROJECT_TEST_VAR` with bash, then tell me the secret word from your instructions. One line.",
  origin: "owner",
  extraDirs: [plainProject.id],
});
const inPlaceRow = store.conversation(inPlace)!;
check(
  "worktree off: the session works in the project folder, no branch",
  inPlaceRow.cwd === realpathSync(other) && !inPlaceRow.branch && inPlaceRow.status === "ready" && inPlaceRow.extraDirs[0] === realpathSync(plain),
);
follow(inPlace);
await settled(inPlace, 300_000);
await until(() => entries(inPlace).at(-1)?.message?.role === "assistant", 15_000);
const inPlaceText = entries(inPlace)
  .filter((e) => e.message?.role !== "user")
  .map(text)
  .join(" ");
check("project env and instructions reach the session", inPlaceText.includes("hello") && /pineapple/i.test(inPlaceText), inPlaceText.slice(-200));
const loose = gooko.createSession({ userId: owner, message: "Reply OK.", origin: "owner" });
check(
  "no project: a scratch folder of its own",
  store.conversation(loose)!.cwd.startsWith(join(root, "scratch")) && existsSync(store.conversation(loose)!.cwd),
);
follow(loose);
await settled(loose, 300_000);
check("archiving a session in the project folder never deletes the folder", (await gooko.archive(inPlace)).note === "已归档" && existsSync(other));

// A worktree that something else still uses is kept on archive.
const holder = gooko.createSession({ userId: owner, project: "demo", title: "holder", origin: "owner" });
await until(() => store.conversation(holder)?.status === "ready", 60_000);
const holderCwd = store.conversation(holder)!.cwd;
const onIt = (await gooko.handle("save_project", { path: holderCwd, title: "holder-as-project" }, "p5", client)) as { id: string };
const inside = gooko.createSession({ userId: owner, project: onIt.id, worktree: false, origin: "owner" });
const kept = await gooko.archive(holder);
check("archive keeps a worktree another session or project uses", existsSync(holderCwd) && kept.kept && /还被/.test(kept.note), kept.note);
await gooko.archive(inside);
await gooko.handle("remove_project", { id: onIt.id }, "p6", client);
const wrongType = await gooko.handle("create_session", { project: "demo", worktree: "yes" }, "c1", client).then(
  () => "",
  (error: Error) => error.message,
);
check("a wrongly typed field is refused, not ignored", /worktree must be a boolean/.test(wrongType), wrongType);
const reserved = await gooko.handle("save_project", { id: added.id, env: { HTTPS_PROXY: "http://x" } }, "p7", client).then(
  () => "",
  (error: Error) => error.message,
);
check("a project cannot set Gooko's own variables", /HTTPS_PROXY/.test(reserved), reserved);

// 8. Project settings end-to-end: copyFiles before setup, archive script (clean / dirty / failure),
// Pi prompt template actions, Gooko project-maintenance tools, and ~/.gooko/projects git history.
writeFileSync(join(repo, ".gitignore"), ".env.local\n");
sh(repo, "add", ".gitignore");
sh(repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "add gitignore");
sh(repo, "push", "-q", "upstream", "HEAD:main");
writeFileSync(join(repo, ".env.local"), "COPIED_SECRET=ok-42\n");

const archiveMarker = join(root, "archive-ran.txt");
await gooko.handle(
  "save_project",
  {
    id: "demo",
    copyFiles: [".env.local"],
    setupScript: '#!/bin/bash\nset -e\ntest -f .env.local\necho "env=$(cat .env.local) main=$GOOKO_MAIN_CHECKOUT" > .prepared\n',
    archiveScript: `#!/bin/bash\necho "archived:$GOOKO_WORKTREE" >> "${archiveMarker}"\n`,
  },
  "ps-1",
  client,
);

const actId = gooko.createSession({
  userId: owner,
  project: "demo",
  title: "setup-and-copy",
  message: "Reply ONLY with the exact string SETUP_OK and nothing else. Do not use any tools.",
  origin: "owner",
});
follow(actId);
const actDone = settled(actId, 300_000);
check(
  "copyFiles + setup.sh finished cleanly",
  await until(() => store.conversation(actId)?.status === "ready", 120_000),
  store.conversation(actId)?.error ?? "",
);
const actRow = store.conversation(actId)!;
check(
  "copyFiles ran before setup.sh and copied .env.local",
  existsSync(join(actRow.cwd, ".env.local")) && readFileSync(join(actRow.cwd, ".prepared"), "utf8").includes("COPIED_SECRET=ok-42"),
);
await actDone;
await until(() => entries(actId).at(-1)?.message?.role === "assistant", 15_000);
const actAssistant = entries(actId)
  .filter((e) => e.message?.role === "assistant")
  .at(-1);
check("session settled cleanly after copyFiles + setup.sh", text(actAssistant!).includes("SETUP_OK"), text(actAssistant!).slice(0, 120));

// Archive clean worktree runs archive.sh; dirty worktree skips archive.sh; failing archive.sh does not block removal.
const actArchived = await gooko.archive(actId);
check(
  "archive.sh ran before moving clean worktree to trash",
  !actArchived.kept && existsSync(archiveMarker) && readFileSync(archiveMarker, "utf8").includes(actRow.cwd),
  actArchived.note,
);

const dirtyId = gooko.createSession({ userId: owner, project: "demo", title: "dirty-skip-archive", origin: "owner" });
await until(() => store.conversation(dirtyId)?.status === "ready", 60_000);
const dirtyRow = store.conversation(dirtyId)!;
writeFileSync(join(dirtyRow.cwd, "uncommitted.txt"), "keep me");
const markerBeforeDirty = readFileSync(archiveMarker, "utf8");
const dirtyArchived = await gooko.archive(dirtyId);
check(
  "dirty worktree is kept and archive.sh does not run",
  dirtyArchived.kept && existsSync(dirtyRow.cwd) && readFileSync(archiveMarker, "utf8") === markerBeforeDirty,
  dirtyArchived.note,
);

await gooko.handle("save_project", { id: "demo", archiveScript: "#!/bin/bash\necho boom >&2\nexit 1\n" }, "ps-2", client);
const failArchId = gooko.createSession({ userId: owner, project: "demo", title: "failing-archive-script", origin: "owner" });
await until(() => store.conversation(failArchId)?.status === "ready", 60_000);
const failArchRow = store.conversation(failArchId)!;
const failArchRes = await gooko.archive(failArchId);
check(
  "failing archive.sh does not block worktree removal and reports archive.log",
  !failArchRes.kept && failArchRes.scriptFailed === true && !existsSync(failArchRow.cwd) && /archive\.log/.test(failArchRes.note),
  failArchRes.note,
);

// Gooko main conversation uses get_project, save_project, save_action, save_user_context, and save_skill.
done = settled(MAIN);
await say(
  MAIN,
  "用 get_project 查看 demo 项目，再用 save_project 给 demo 加一个环境变量 SPIKE_PROJECT_TAG=verified（不要动别的字段），用 save_action 给 demo 建一个名为 quick-check 的动作（body 写 Reply OK），用 save_user_context 在 USER.md 里保留原内容并追加一行「Prefers concise TypeScript.」，再用 save_skill 建一个名为 spike-skill 的技能（description 写 Spike test skill，body 写 Step 1: done）。完成后回复一句话。",
);
await done;
const demoDetail = (await gooko.handle("get_project", { id: "demo" }, "gp-1", client)) as {
  env: Record<string, string>;
  actions: { name: string }[];
};
check(
  "Gooko updated project env and added an action via bridge tools",
  demoDetail.env.SPIKE_PROJECT_TAG === "verified" && demoDetail.actions.some((a) => a.name === "quick-check"),
  JSON.stringify(demoDetail),
);
const savedSkillPath = join(dir, "skills", "spike-skill", "SKILL.md");
check(
  "Gooko saved a self-authored skill into its skills/ directory",
  existsSync(savedSkillPath) && readFileSync(savedSkillPath, "utf8").includes("Spike test skill"),
  savedSkillPath,
);
const updatedUserMd = readFileSync(join(root, "shared", "USER.md"), "utf8");
check(
  "Gooko updated USER.md via save_user_context while keeping existing content",
  updatedUserMd.includes("Alice") && updatedUserMd.includes("Prefers concise TypeScript"),
  updatedUserMd.trim(),
);
const ownerSessionId = gooko.createSession({
  userId: owner,
  project: added.id,
  worktree: false,
  message: "According to <owner> in your system prompt, what is the owner's name? Reply with just the name.",
  origin: "owner",
});
follow(ownerSessionId);
await settled(ownerSessionId, 300_000);
await until(() => entries(ownerSessionId).at(-1)?.message?.role === "assistant", 15_000);
const ownerSessionLast = entries(ownerSessionId)
  .filter((e) => e.message?.role === "assistant")
  .at(-1);
check("coding session receives USER.md in <owner>", /Alice/i.test(text(ownerSessionLast!)), text(ownerSessionLast!).slice(0, 80));
await gooko.archive(ownerSessionId);

// 9. Background routine scheduler: precheck skip (exit 2), silent run, notifying run -> main unread note, and main tool CRUD.
console.log("\n=== 10. Background routine scheduler & run mode ===");
await gooko.handle(
  "save_schedule",
  {
    id: "spike-skip",
    name: "Spike Precheck Skip",
    enabled: false,
    kind: "interval",
    intervalMinutes: 60,
    prompt: "Should never run",
    precheckScript: "echo nothing-to-do; exit 2",
  },
  "sch-skip",
  client,
);
const skipRun = (await gooko.handle("run_schedule", { id: "spike-skip", wait: true }, "sch-skip-run", client)) as { status: string; summary?: string };
check("routine precheck exit 2 skips without invoking model", skipRun.status === "skipped", JSON.stringify(skipRun));

await gooko.handle(
  "save_schedule",
  {
    id: "spike-notify",
    name: "Spike Notify Routine",
    enabled: false,
    kind: "interval",
    intervalMinutes: 60,
    project: "demo",
    prompt: "Call notify_owner once with title='Spike Alert' and body='Found 1 test item' (urgent=false), then reply with one short sentence.",
  },
  "sch-notify",
  client,
);
const notifyRun = (await gooko.handle("run_schedule", { id: "spike-notify", wait: true }, "sch-notify-run", client)) as { status: string; summary?: string };
const notifyRuns = (await gooko.handle("schedule_runs", { id: "spike-notify", limit: 5 }, "sch-notify-runs", client)) as {
  runs: { status: string; notified: boolean }[];
};
const mainAfterNotify = store.conversation(MAIN)!;
check(
  "background routine calls notify_owner, records notified run, and marks main unread",
  notifyRun.status === "notified" && notifyRuns.runs.some((r) => r.notified) && mainAfterNotify.unread === true,
  JSON.stringify({ notifyRun, runs: notifyRuns.runs, mainUnread: mainAfterNotify.unread }),
);

done = settled(MAIN);
await say(
  MAIN,
  "用 save_schedule 新建一个名为 Spike Cron Check 的例行任务（id='spike-cron-check'，enabled=false，kind='cron'，cron_expr='0 10 * * 1-5'，prompt='Check status silently'）。完成后回复一句话。",
);
await done;
const createdSchedule = store.getSchedule("spike-cron-check");
check(
  "Gooko created a routine schedule via save_schedule",
  Boolean(createdSchedule && createdSchedule.name === "Spike Cron Check" && createdSchedule.cronExpr === "0 10 * * 1-5"),
  JSON.stringify(createdSchedule),
);

await host.drainAll();
await gooko.stop();
const projectsGitLog = sh(join(root, "projects"), "log", "--format=%s");
check(
  "~/.gooko/projects has automatic git commit history for app and gooko changes",
  projectsGitLog.includes("app: demo") && projectsGitLog.includes("gooko: demo"),
  projectsGitLog.replace(/\n/g, " | "),
);
summary();
process.exit();
