// A finished session whose folder was put away, written in again (src/sessions/revive.ts): which branch it comes back
// on, what is never lost, and that what is sent meanwhile waits for the folder.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { Runtime } from "../src/conversation-runtime.ts";
import { loadProjects, saveProject } from "../src/projects.ts";
import { archiveSession } from "../src/sessions/archive.ts";
import { runSessionSetup, type SessionLifecycleContext } from "../src/sessions/lifecycle.ts";
import { loadFollowState, writeFollowState } from "../src/sessions/pr-follow-state.ts";
import { reviveSession, setupAction } from "../src/sessions/revive.ts";
import { SessionTurns } from "../src/sessions/turns.ts";
import type { ConversationRow } from "../src/store.ts";
import { git, repoWithUpstream, scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";
import { fakeSessionCtx } from "./session-ctx.ts";

/** One session with a worktree and a commit of its own; `gh` answers with `pr` for its branch. */
async function finished(name: string, options: { readonly setupScript?: string; readonly archiveScript?: string } = {}) {
  const root = realpathSync(scratch(`revive-${name}`));
  const home = testHome(root);
  const repo = repoWithUpstream(root);
  git(repo, "remote", "set-url", "upstream", join(root, "upstream.git"));
  const project = await saveProject(home, { userId: TEST_USER, path: repo, ...options });
  const store = testStore(join(root, "app.sqlite"));
  const jobs: Promise<unknown>[] = [];
  const ctx: SessionLifecycleContext = { ...fakeSessionCtx(home, store), trackJob: (job) => void jobs.push(job) };
  const done = async () => {
    while (jobs.length) await jobs.shift();
  };
  const bin = join(root, "bin");
  mkdirSync(bin);
  const gh = (answer: unknown) => {
    writeFileSync(join(bin, "gh"), `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(answer)}\nJSON\n`);
    chmodSync(join(bin, "gh"), 0o755);
  };
  gh([]);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  store.upsertConversation({
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
    id: "s1",
    kind: "session",
    cwd: "",
    title: "Fix the login",
    project,
    status: "preparing",
  });
  const own = () => loadProjects(home).find((p) => p.id === project)!;
  await runSessionSetup(ctx, "s1", own(), "fix-the-login", {
    project,
    title: "Fix the login",
    origin: "owner",
    userId: TEST_USER,
    ownerConversation: TEST_MAIN,
  });
  const row = () => store.conversation("s1")!;
  assert.equal(row().status, "ready", row().error ?? "");
  const said = { id: "e1", type: "message", message: { role: "user", content: "Fix the login" } };
  store.appendEntries("s1", [said]);
  const worktree = row().cwd;
  writeFileSync(join(worktree, "login.txt"), "fixed\n");
  git(worktree, "add", "login.txt");
  git(worktree, "commit", "-qm", "fix login");
  return {
    ctx,
    store,
    root,
    repo,
    worktree,
    branch: row().branch!,
    row,
    done,
    gh,
    notes: () => store.claimNotes("s1").map((n) => n.text),
    close: async () => {
      process.env.PATH = path;
      await ctx.prepare.close();
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("a session whose branch was not merged comes back on that branch, with its commits and a port of its own", async () => {
  const s = await finished("unmerged");
  try {
    const port = s.store.sessionPort("s1", 10);
    await archiveSession(s.ctx, "s1");
    assert.equal(existsSync(s.worktree), false);
    // Its ports went to another session meanwhile.
    s.store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "s2", kind: "session", cwd: s.root, title: "Other" });
    assert.equal(s.store.sessionPort("s2", 10), port);

    const revived: ConversationRow[] = [];
    assert.equal(reviveSession({ ...s.ctx, revived: (row) => void revived.push(row) }, "s1"), undefined);
    assert.equal(s.row().status, "preparing");
    assert.equal(s.store.sessionPort("s2", 10), port, "the other one runs on them");
    assert.equal(revived.length, 1);
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.equal(s.row().branch, s.branch);
    assert.equal(s.row().cwd, s.worktree, "the same folder, so what the conversation says about paths still holds");
    assert.equal(git(s.row().cwd, "rev-parse", "--abbrev-ref", "HEAD"), s.branch);
    assert.equal(readFileSync(join(s.row().cwd, "login.txt"), "utf8"), "fixed\n");
    assert.equal(s.row().workspaces.filter((w) => w.worktree).length, 1);
    assert.notEqual(s.store.sessionPort("s1", 10), port);
    assert.match(s.notes().join("\n"), new RegExp(`your branch ${s.branch}`));
  } finally {
    await s.close();
  }
});

test("a session whose pull request was merged comes back on a new branch from the latest base", async () => {
  const s = await finished("merged");
  try {
    const tip = git(s.worktree, "rev-parse", "HEAD");
    writeFollowState(s.ctx.store, "s1", { on: true, approved: ["https://github.com/acme/app/pull/7"], prs: {}, wakes: [1] });
    await archiveSession(s.ctx, "s1"); // its branch stays in the repository
    // Merged on GitHub, and the base moved on.
    writeFileSync(join(s.repo, "later.txt"), "later\n");
    git(s.repo, "add", "later.txt");
    git(s.repo, "commit", "-qm", "later");
    git(s.repo, "push", "-q", "upstream", "HEAD:main");
    s.gh({ number: 7, url: "https://github.com/acme/app/pull/7", state: "MERGED", headRefName: s.branch, headRefOid: tip });

    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.equal(s.row().branch, `${s.branch}-2`);
    assert.equal(git(s.row().cwd, "rev-parse", "--abbrev-ref", "HEAD"), `${s.branch}-2`);
    assert.equal(existsSync(join(s.row().cwd, "later.txt")), true, "from the latest base");
    assert.equal(git(s.repo, "rev-parse", s.branch), tip, "the old branch is left alone");
    // The merged pull request is not taken for the new branch's.
    assert.deepEqual({ on: loadFollowState(s.store, "s1").on, approved: loadFollowState(s.store, "s1").approved }, { on: false, approved: undefined });
    assert.match(s.notes().join("\n"), /its pull request was merged.*new branch/);
  } finally {
    await s.close();
  }
});

test("changes left uncommitted are there again, and its setup does not run over them", async () => {
  const s = await finished("dirty", { setupScript: '#!/bin/bash\necho run >> "$GOOKO_WORKTREE/../setup.log"\n' });
  try {
    writeFileSync(join(s.worktree, "draft.txt"), "not committed\n");
    const archived = await archiveSession(s.ctx, "s1");
    assert.equal(archived.kept, true);
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.equal(readFileSync(join(s.row().cwd, "draft.txt"), "utf8"), "not committed\n");
    assert.equal(readFileSync(join(s.worktree, "..", "setup.log"), "utf8"), "run\n");
  } finally {
    await s.close();
  }
});

test("taken up while it is still being put away: the folder is made after the cleanup, not under it", async () => {
  const s = await finished("racing", { archiveScript: "#!/bin/bash\nsleep 1\n" });
  try {
    const archiving = archiveSession(s.ctx, "s1");
    while (s.row().status !== "archived") await delay(5);
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await archiving;
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.equal(readFileSync(join(s.row().cwd, "login.txt"), "utf8"), "fixed\n");
  } finally {
    await s.close();
  }
});

test("setting it up again fails: Retry carries on, on the branch it has by then", async () => {
  const s = await finished("retry", { setupScript: '#!/bin/bash\n[ ! -e "$GOOKO_MAIN_CHECKOUT/../broken" ]\n' });
  try {
    await archiveSession(s.ctx, "s1");
    writeFileSync(join(s.root, "broken"), "");
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await s.done();
    assert.equal(s.row().status, "failed");
    rmSync(join(s.root, "broken"));
    // As after a restart: nothing about the try is remembered.
    s.ctx.setupTrackers.clear();
    await setupAction(s.ctx, "s1", "retry");
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.equal(s.row().branch, s.branch);
    assert.equal(s.row().workspaces.filter((w) => w.worktree).length, 1);
    assert.equal(s.notes().length, 1, "the model is told once");
  } finally {
    await s.close();
  }
});

test("its folder's name was taken by another session meanwhile: that one's folder is left alone", async () => {
  const s = await finished("taken");
  try {
    await archiveSession(s.ctx, "s1");
    mkdirSync(s.worktree, { recursive: true });
    writeFileSync(join(s.worktree, "theirs.txt"), "");
    s.store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "s2", kind: "session", cwd: s.worktree, title: "Other" });
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.notEqual(s.row().cwd, s.worktree);
    assert.equal(readFileSync(join(s.row().cwd, "login.txt"), "utf8"), "fixed\n");
    assert.equal(existsSync(join(s.worktree, "theirs.txt")), true);
  } finally {
    await s.close();
  }
});

test("two put-away sessions name one folder: what is left in it stays the one's that was in it last", async () => {
  const s = await finished("twice");
  try {
    await archiveSession(s.ctx, "s1"); // its folder is gone
    // Another took the name, and left changes behind.
    git(s.repo, "worktree", "add", "-q", "-b", "theirs", s.worktree, "main");
    writeFileSync(join(s.worktree, "theirs.txt"), "");
    s.store.upsertConversation({
      ...{ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "s2", kind: "session", cwd: s.worktree, title: "Other", project: s.row().project! },
      ...{ branch: "theirs", workspaces: [{ ...s.row().workspaces[0]!, branch: "theirs" }], extraDirs: [] },
    });
    const later = { id: "e2", type: "message", timestamp: new Date(Date.now() + 60_000).toISOString(), message: { role: "user", content: "x" } };
    s.store.appendEntries("s2", [later]);
    s.store.archiveConversation("s2");
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await s.done();
    assert.notEqual(s.row().cwd, s.worktree);
    assert.equal(s.row().branch, s.branch);
    assert.equal(reviveSession(s.ctx, "s2"), undefined);
    await s.done();
    assert.equal(s.store.conversation("s2")!.cwd, s.worktree);
    assert.equal(existsSync(join(s.worktree, "theirs.txt")), true);
  } finally {
    await s.close();
  }
});

test("a session that works in the project's own folder goes on there, its added worktree beside it", async () => {
  const s = await finished("local");
  try {
    const added = s.row().workspaces[0]!;
    s.store.setWorktree("s1", s.repo, "");
    const own = { repo: s.repo, name: "app", path: s.repo, git: true, worktree: false, primary: true };
    const { primary: _primary, ...beside } = added;
    s.store.setWorkspaces("s1", [own, beside]);
    s.store.setExtraDirs("s1", [added.path]);
    await archiveSession(s.ctx, "s1");
    assert.equal(existsSync(added.path), false);
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.equal(s.row().cwd, s.repo);
    assert.deepEqual(
      s
        .row()
        .workspaces.filter((w) => w.primary)
        .map((w) => w.path),
      [s.repo],
    );
    assert.equal(git(s.row().workspaces.find((w) => w.worktree)!.path, "rev-parse", "--abbrev-ref", "HEAD"), s.branch);
  } finally {
    await s.close();
  }
});

test("its branch was pushed and deleted here, not merged: it comes back with what was pushed", async () => {
  const s = await finished("pushed");
  try {
    git(s.worktree, "push", "-q", "-u", "upstream", s.branch);
    await archiveSession(s.ctx, "s1", { deleteBranch: true });
    assert.equal(git(s.repo, "branch", "--list", s.branch), "", "git lets a pushed branch go");
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.equal(s.row().branch, s.branch);
    assert.equal(readFileSync(join(s.row().cwd, "login.txt"), "utf8"), "fixed\n");
  } finally {
    await s.close();
  }
});

test("its branch is checked out elsewhere: a new one starts from it, and its base stays the project's", async () => {
  const s = await finished("inuse");
  try {
    const base = s.row().workspaces[0]!.base;
    await archiveSession(s.ctx, "s1");
    git(s.repo, "worktree", "add", "-q", join(s.root, "elsewhere"), s.branch);
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await s.done();
    assert.equal(s.row().branch, `${s.branch}-2`);
    assert.equal(s.row().workspaces[0]!.base, base);
    assert.equal(readFileSync(join(s.row().cwd, "login.txt"), "utf8"), "fixed\n");
  } finally {
    await s.close();
  }
});

test("cancelled, then tried again after a restart: setup still does not run over what was left in its folder", async () => {
  const s = await finished("cancelled", { setupScript: '#!/bin/bash\necho run >> "$GOOKO_WORKTREE/../setup.log"\n' });
  try {
    writeFileSync(join(s.worktree, "draft.txt"), "not committed\n");
    await archiveSession(s.ctx, "s1");
    assert.equal(reviveSession(s.ctx, "s1"), undefined);
    await setupAction(s.ctx, "s1", "cancel");
    await s.done();
    s.ctx.setupTrackers.clear();
    await setupAction(s.ctx, "s1", "retry");
    await s.done();
    assert.equal(s.row().status, "ready", s.row().error ?? "");
    assert.equal(readFileSync(join(s.worktree, "..", "setup.log"), "utf8"), "run\n");
    assert.equal(s.notes().length, 1);
  } finally {
    await s.close();
  }
});

test("a removed project: it says so at once and stays finished", async () => {
  const s = await finished("gone");
  try {
    await archiveSession(s.ctx, "s1");
    rmSync(join(s.root, "projects"), { recursive: true, force: true });
    assert.match(reviveSession(s.ctx, "s1")!.en, /project was removed/);
    assert.equal(s.row().status, "archived");
  } finally {
    await s.close();
  }
});

test("a message waiting for its session's folder does not hold up the person's other sessions", async () => {
  const status = new Map<string, ConversationRow["status"]>([
    ["reviving", "preparing"],
    ["other", "ready"],
  ]);
  const runtime = (id: string) => ({ id, runs: [], slotHeld: false, awaitingSlot: false, handoff: { holdAll: () => undefined } }) as unknown as Runtime;
  const runtimes = new Map(["reviving", "other"].map((id) => [id, runtime(id)]));
  const turns = new SessionTurns(1, runtimes, (id) => ({ kind: "session", userId: TEST_USER, status: status.get(id)!, error: null }));
  let went = false;
  const waiting = turns
    .take(runtimes.get("reviving")!, TEST_USER, () => undefined)
    .then(() => {
      went = true;
    });
  assert.equal(turns.free("other", TEST_USER), true);
  await turns.take(runtimes.get("other")!, TEST_USER, () => undefined);
  assert.equal(went, false);
  status.set("reviving", "ready");
  runtimes.get("other")!.slotHeld = false;
  turns.wake();
  await waiting;
});

test("finished before its first setup ever made a folder: it is set up as a new one is, never at work without a folder", async () => {
  const s = await finished("nofolder");
  try {
    const project = s.row().project!;
    const row = {
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: "s2",
      kind: "session",
      cwd: "",
      title: "Fix the logout",
      project,
      status: "failed",
    } as const;
    s.store.upsertConversation({ ...row, firstMessage: "Fix the logout" });
    await archiveSession(s.ctx, "s2");
    const sent: string[] = [];
    const command = async (_key: string, id: string, input: { message?: string }) => {
      sent.push(`${id}: ${input.message}`);
      return { t: "ack", key: "", status: "accepted" };
    };
    assert.equal(reviveSession({ ...s.ctx, host: { ...s.ctx.host, command } as never }, "s2"), undefined);
    await s.done();
    const now = s.store.conversation("s2")!;
    assert.equal(now.status, "ready", now.error ?? "");
    assert.ok(now.cwd && existsSync(now.cwd));
    assert.notEqual(now.branch, s.branch);
    assert.deepEqual(sent, ["s2: Fix the logout"]);
  } finally {
    await s.close();
  }
});
