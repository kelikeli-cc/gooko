import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { saveAssistant } from "../src/assistant.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { buildLaunch } from "../src/gooko/launch.ts";
import { mainOf } from "../src/people.ts";
import { ensureProjectsGit, getProjectDetail, loadProjects, projectCommitsSettled, projectNotesMeta, projectNotesPath, saveProject } from "../src/projects.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

test("note_project enforces ownership, role scope, line validation, secret guard, deduplication, and concurrency", async () => {
  const root = scratch("project-notes");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const repoA = scratch("repo-a");
  const repoB = scratch("repo-b");
  const repoOther = scratch("repo-other");

  const alice = store.accounts.owner().id;
  const bob = store.accounts.createMember("Bob");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: alice, ownerConversation: TEST_MAIN });
  store.upsertConversation({ id: mainOf(bob.id), kind: "main", cwd: root, title: "Gooko", userId: bob.id, ownerConversation: mainOf(bob.id) });

  const savedAssistant = await saveAssistant(home, { userId: alice, name: "Coder", description: "Coding helper" });
  const assistant = savedAssistant.assistant;
  store.upsertConversation({
    id: assistant.conversationId,
    kind: "assistant",
    cwd: savedAssistant.dir,
    title: "Coder",
    userId: alice,
    ownerConversation: TEST_MAIN,
  });

  const projA = await saveProject(home, { userId: alice, path: repoA, title: "Alpha" });
  const projB = await saveProject(home, { userId: alice, path: repoB, title: "Beta" });
  const projBob = await saveProject(home, { userId: bob.id, path: repoOther, title: "BobApp" });
  ensureProjectsGit(home);
  await projectCommitsSettled();

  store.upsertConversation({
    id: "sess-a",
    kind: "session",
    cwd: repoA,
    title: "Session A",
    userId: alice,
    ownerConversation: TEST_MAIN,
    project: projA,
  });
  store.upsertConversation({
    id: "sess-scratch",
    kind: "session",
    cwd: scratch("sess-scratch-dir"),
    title: "Scratch",
    userId: alice,
    ownerConversation: TEST_MAIN,
  });
  store.upsertConversation({
    id: "run-a",
    kind: "run",
    cwd: repoA,
    title: "Routine Run",
    userId: alice,
    ownerConversation: TEST_MAIN,
    project: projA,
  });

  const ctx = {
    home,
    store,
    assistants: () => [assistant],
    host: { launchEnv: () => undefined },
  } as unknown as Parameters<typeof handleGookoDialog>[0];

  const call = (convId: string, payload: unknown) => handleGookoDialog(ctx, store.conversation(convId)!, "note_project", payload);

  // Session appends to its own project without needing to pass `project`.
  const first = (await call("sess-a", { note: "Local postgres listens on port 5433 instead of 5432." })) as {
    added: boolean;
    count: number;
    path: string;
  };
  assert.equal(first.added, true);
  assert.equal(first.count, 1);
  assert.equal(first.path, projectNotesPath(home, projA));

  // Non-main assistant can append to the person's project too.
  const second = (await call(assistant.conversationId, {
    project: projA,
    note: "CI skips macOS notarization when APPLE_ID env is unset.",
  })) as { added: boolean; count: number };
  assert.equal(second.added, true);
  assert.equal(second.count, 2);

  // Session cannot write to another project (own or someone else's) or from a scratch session.
  await assert.rejects(() => call("sess-a", { project: projB, note: "cross project" }), zhError(/只能读写自己所在的项目/));
  await assert.rejects(() => call("sess-a", { project: projBob, note: "other user project" }), zhError(/没有这个项目/));
  await assert.rejects(() => call("sess-scratch", { note: "no project" }), zhError(/不属于任何项目/));

  // Background run cannot call note_project.
  await assert.rejects(() => call("run-a", { project: projA, note: "from run" }), /not allowed in a background routine/);

  // Another person's project appears nonexistent to main and assistants.
  await assert.rejects(() => call(TEST_MAIN, { project: projBob, note: "sneak" }), zhError(/没有这个项目/));
  await assert.rejects(() => call(assistant.conversationId, { project: projBob, note: "sneak" }), zhError(/没有这个项目/));

  // Validation rejects empty, multiline, oversized (>300 chars), and secret-like lines.
  await assert.rejects(() => call("sess-a", { note: "   " }), zhError(/不能为空/));
  await assert.rejects(() => call("sess-a", { note: "line one\nline two" }), zhError(/单行/));
  await assert.rejects(() => call("sess-a", { note: "x".repeat(301) }), zhError(/最多 300 字/));
  await assert.rejects(() => call("sess-a", { note: `Use token ghp_${"a".repeat(36)} for staging` }), zhError(/密钥/));

  // Duplicate check ignores extra whitespace and optional bullet/date prefix.
  const dup = (await call("sess-a", { note: "  Local   postgres listens on port 5433 instead of 5432. " })) as {
    added: boolean;
    duplicate: boolean;
    count: number;
  };
  assert.equal(dup.added, false);
  assert.equal(dup.duplicate, true);
  assert.equal(dup.count, 2);

  // Concurrent calls to the same project both persist without losing either line.
  await Promise.all([call(TEST_MAIN, { project: projA, note: "Concurrent note one." }), call("sess-a", { note: "Concurrent note two." })]);
  assert.equal(projectNotesMeta(home, projA).count, 4);
  const content = readFileSync(projectNotesPath(home, projA), "utf8");
  assert.match(content, /Concurrent note one\./);
  assert.match(content, /Concurrent note two\./);

  // get_project returns notes metadata without note contents.
  const detail = getProjectDetail(home, projA);
  assert.equal(detail.notes?.path, projectNotesPath(home, projA));
  assert.equal(detail.notes?.count, 4);
  assert.equal(typeof detail.notes?.updatedAt, "number");
  assert.equal("content" in (detail.notes ?? {}), false);

  const emptyDetail = getProjectDetail(home, projB);
  assert.equal(emptyDetail.notes?.count, 0);
  assert.equal(existsSync(projectNotesPath(home, projB)), false);

  // Git commit records the writing conversation id.
  await projectCommitsSettled();
  const log = execFileSync("git", ["-C", join(root, "projects"), "log", "--oneline", "-n", "5"], { encoding: "utf8" });
  assert.match(log, /gooko: .* note \(sess-a\)/);

  store.close?.();
});

test("buildLaunch tells project sessions and project runs about notes only when notes exist", async () => {
  const root = scratch("project-notes-launch");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const repoA = scratch("launch-repo-a");
  const repoB = scratch("launch-repo-b");

  mkdirSync(join(root, "users", TEST_USER, "gooko", "memory"), { recursive: true });
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });

  const projWithNotes = await saveProject(home, { userId: TEST_USER, path: repoA, title: "WithNotes" });
  const projEmpty = await saveProject(home, { userId: TEST_USER, path: repoB, title: "NoNotes" });

  store.upsertConversation({
    id: "sess-with",
    kind: "session",
    cwd: repoA,
    title: "With",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    project: projWithNotes,
  });
  store.upsertConversation({
    id: "sess-empty",
    kind: "session",
    cwd: repoB,
    title: "Empty",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    project: projEmpty,
  });
  store.upsertConversation({
    id: "run-with",
    kind: "run",
    cwd: repoA,
    title: "Run With",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    project: projWithNotes,
  });
  store.upsertConversation({
    id: "run-empty",
    kind: "run",
    cwd: repoB,
    title: "Run Empty",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    project: projEmpty,
  });

  const ctx = {
    home,
    store,
    activeRunSchedule: () => undefined,
    sessionPort: () => 41000,
  };

  // Before notes exist, neither session nor run mentions project notes.
  assert.doesNotMatch((await buildLaunch(ctx, store.conversation("sess-empty")!)).appendSystemPrompt ?? "", /Project notes:/);
  assert.doesNotMatch((await buildLaunch(ctx, store.conversation("run-empty")!)).appendSystemPrompt ?? "", /Project notes:/);

  const dialogCtx = { home, store } as unknown as Parameters<typeof handleGookoDialog>[0];
  await handleGookoDialog(dialogCtx, store.conversation("sess-with")!, "note_project", {
    note: "Dev server requires running `pnpm build:core` first.",
  });
  assert.equal(loadProjects(home).length, 2);

  const sessLaunch = await buildLaunch(ctx, store.conversation("sess-with")!);
  const runLaunch = await buildLaunch(ctx, store.conversation("run-with")!);
  const expectedPath = projectNotesPath(home, projWithNotes);
  assert.ok(sessLaunch.appendSystemPrompt?.includes(`Project notes: ${expectedPath} (1 entry).`));
  assert.ok(runLaunch.appendSystemPrompt?.includes(`Project notes: ${expectedPath} (1 entry).`));
  // Content stays on disk (read on demand), never injected into system prompt.
  assert.doesNotMatch(sessLaunch.appendSystemPrompt ?? "", /pnpm build:core/);
  assert.doesNotMatch(runLaunch.appendSystemPrompt ?? "", /pnpm build:core/);

  store.close?.();
});

test("a note reaches the project's other sessions already under way, at their next turn", async () => {
  const root = scratch("project-notes-live");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const project = await saveProject(home, { userId: TEST_USER, path: scratch("live-repo"), title: "Live" });
  const other = await saveProject(home, { userId: TEST_USER, path: scratch("live-other"), title: "Other" });
  const session = (id: string, inProject: string) =>
    store.upsertConversation({ id, kind: "session", cwd: root, title: id, userId: TEST_USER, ownerConversation: TEST_MAIN, project: inProject });
  for (const id of ["s-writer", "s-live", "s-idle"]) session(id, project);
  session("s-elsewhere", other);
  const live = new Set(["s-writer", "s-live", "s-elsewhere"]);
  const changed: string[] = [];
  const host = { launchEnv: (id: string) => (live.has(id) ? {} : undefined), notifyNotesChanged: (id: string) => changed.push(id) };
  const ctx = { home, store, host } as unknown as Parameters<typeof handleGookoDialog>[0];
  await handleGookoDialog(ctx, store.conversation("s-writer")!, "note_project", { project, note: "The API mock needs port 4010 free." });
  const notes = (id: string) => store.pendingNotes(id).map((note) => note.text);
  assert.equal(notes("s-live").length, 1);
  assert.match(notes("s-live")[0]!, /^A project note was added \(.+notes\.md\): - \d{4}-\d\d-\d\d The API mock needs port 4010 free\.$/);
  // Not the one that wrote it, one that will read the notes when it starts, nor a session of another project.
  for (const id of ["s-writer", "s-idle", "s-elsewhere"]) assert.deepEqual(notes(id), [], id);
  assert.deepEqual(changed, ["s-live"]);
  await projectCommitsSettled();
  store.close?.();
});
