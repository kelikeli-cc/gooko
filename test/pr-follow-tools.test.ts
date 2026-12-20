import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { ASK_TO_FOLLOW, askToFollowAfterOpening, openedPullRequest } from "../extensions/pr-follow-tools.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { FOLLOWING_NOTE } from "../src/gooko/dialog-sessions.ts";
import { gookoHome } from "../src/home.ts";
import { mainOf } from "../src/people.ts";
import type { FollowResult } from "../src/sessions/pr-follow.ts";
import { Store } from "../src/store.ts";

const PR = "https://github.com/acme/app/pull/7";
const text = (t: string) => [{ type: "text" as const, text: t }];

test("only a bash call that ran gh pr create and printed the PR counts as opening one", () => {
  assert.equal(openedPullRequest({ command: "git push -u origin HEAD && gh pr create --fill" }, text(`${PR}\n`)), true);
  assert.equal(openedPullRequest({ command: "gh pr view 7" }, text(PR)), false);
  assert.equal(openedPullRequest({ command: "gh pr create --fill" }, text("aborted: you must first push the current branch")), false);
  assert.equal(openedPullRequest({}, text(PR)), false);
});

test("after a PR is opened in a session that does not follow it, the command's result asks to end the turn with the question", async () => {
  type Handler = (event: Record<string, unknown>, ctx: unknown) => Promise<{ content?: { type: string; text: string }[] } | undefined>;
  let handler: Handler | undefined;
  const pi = {
    on: (name: string, fn: Handler) => {
      if (name === "tool_result") handler = fn;
    },
  } as unknown as ExtensionAPI;
  let on = false;
  const asked: string[] = [];
  const payloads: unknown[] = [];
  askToFollowAfterOpening(pi, async <T>(_ctx: unknown, method: string, payload: unknown) => {
    asked.push(method);
    payloads.push(payload);
    return { on } as T;
  });
  const opened = { toolName: "bash", isError: false, input: { command: "gh pr create --fill" }, content: text(PR) };
  const result = await handler!(opened, {});
  assert.deepEqual(result?.content, [...text(PR), ...text(ASK_TO_FOLLOW)]);
  assert.match(ASK_TO_FOLLOW, /wrap_up/);
  assert.match(ASK_TO_FOLLOW, /Follow this PR/);
  assert.match(ASK_TO_FOLLOW, /follow_pr/);
  assert.deepEqual(asked, ["pr_follow_state"]);
  // Asked about the PR just opened, not whether the session follows some PR.
  assert.deepEqual(payloads[0], { pr: PR });
  // Already followed (its person turned the switch on), a failed command, any other command: nothing added.
  on = true;
  assert.equal(await handler!(opened, {}), undefined);
  on = false;
  assert.equal(await handler!({ ...opened, isError: true }, {}), undefined);
  assert.equal(await handler!({ ...opened, input: { command: "git push" } }, {}), undefined);
  assert.equal(asked.length, 2);
  // The PR the command opened is the address `gh pr create` printed last, not another one the command showed first.
  const other = "https://github.com/acme/app/pull/3";
  await handler!({ ...opened, input: { command: "gh pr view 3 --json url && gh pr create --fill" }, content: text(`${other}\n${PR}\n`) }, {});
  assert.deepEqual(payloads.at(-1), { pr: PR });
});

test("follow_pr, unfollow_pr and pr_follow_state answer for the session's own PR", async () => {
  const root = mkdtempSync(join(tmpdir(), "gooko-pr-follow-tools-"));
  try {
    const home = gookoHome({ GOOKO_HOME: root });
    const store = new Store(join(home.root, "app.sqlite"));
    const owner = store.accounts.owner();
    store.upsertConversation({ id: "s1", kind: "session", cwd: root, title: "s1", userId: owner.id, ownerConversation: mainOf(owner.id), status: "ready" });
    const row = store.conversation("s1")!;
    let on = false;
    let next: FollowResult = { following: false, reason: "no_open_pr", closed: { number: 6, url: PR, state: "MERGED" } };
    const UNFOLLOWED = "https://github.com/acme/app/pull/9";
    /** The PR each call was about, as the server was asked. */
    const about: unknown[] = [];
    const prFollow = {
      enabled: () => on,
      follows: (_id: string, url?: string) => {
        about.push(url);
        // A PR of the session it does not follow, while it follows another.
        return url === UNFOLLOWED ? false : on;
      },
      setEnabled: (_id: string, value: boolean, url?: string) => {
        about.push(url);
        // Switching off a PR it does not follow changes nothing.
        if (url !== UNFOLLOWED) on = value;
      },
      follow: async (_id: string, url?: string) => {
        about.push(url);
        if (next.following) on = true;
        return next;
      },
    };
    const call = (method: string, input: Record<string, unknown> = {}) =>
      handleGookoDialog({ home, store, prFollow } as never, row, method, input) as Promise<Record<string, unknown>>;
    const none = await call("follow_pr");
    assert.equal(none.following, false);
    assert.match(String(none.note), /no open pull request \(PR #6 is merged\)/);
    assert.deepEqual(await call("pr_follow_state"), { on: false });
    next = { following: true, prs: [{ number: 7, url: PR }] };
    assert.deepEqual(await call("follow_pr"), { following: true, prs: [{ number: 7, url: PR }], note: FOLLOWING_NOTE });
    assert.deepEqual(await call("pr_follow_state"), { on: true });
    // The PR named goes through: the one just opened, the one its person said yes to.
    about.length = 0;
    await call("pr_follow_state", { pr: PR });
    await call("follow_pr", { pr: PR });
    assert.deepEqual(about, [PR, PR]);
    about.length = 0;
    assert.match(String((await call("unfollow_pr")).note), /Stopped following/);
    assert.equal(on, false);
    assert.match(String((await call("unfollow_pr")).note), /was not being followed/);
    // Named, unfollow_pr stops that PR alone.
    await call("unfollow_pr", { pr: PR });
    assert.equal(about.at(-1), PR);
    // A blank address stops nothing: only leaving it out stops every PR.
    on = true;
    for (const blank of ["", "  "]) {
      const answer = await call("unfollow_pr", { pr: blank });
      assert.equal(answer.following, true);
      assert.match(String(answer.note), /nothing changed/);
    }
    assert.equal(on, true);
    // Asked to stop one it does not follow: the others stay followed, and the answer says so.
    const notFollowed = await call("unfollow_pr", { pr: UNFOLLOWED });
    assert.equal(notFollowed.following, true);
    assert.match(String(notFollowed.note), /was not being followed\. The session's other followed PRs stay followed/);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
