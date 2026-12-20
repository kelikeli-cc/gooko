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
  askToFollowAfterOpening(pi, async <T>(_ctx: unknown, method: string) => {
    asked.push(method);
    return { on } as T;
  });
  const opened = { toolName: "bash", isError: false, input: { command: "gh pr create --fill" }, content: text(PR) };
  const result = await handler!(opened, {});
  assert.deepEqual(result?.content, [...text(PR), ...text(ASK_TO_FOLLOW)]);
  assert.match(ASK_TO_FOLLOW, /wrap_up/);
  assert.match(ASK_TO_FOLLOW, /Follow this PR/);
  assert.match(ASK_TO_FOLLOW, /follow_pr/);
  assert.deepEqual(asked, ["pr_follow_state"]);
  // Already followed (its person turned the switch on), a failed command, any other command: nothing added.
  on = true;
  assert.equal(await handler!(opened, {}), undefined);
  on = false;
  assert.equal(await handler!({ ...opened, isError: true }, {}), undefined);
  assert.equal(await handler!({ ...opened, input: { command: "git push" } }, {}), undefined);
  assert.equal(asked.length, 2);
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
    const prFollow = {
      enabled: () => on,
      setEnabled: (_id: string, value: boolean) => {
        on = value;
      },
      follow: async () => {
        if (next.following) on = true;
        return next;
      },
    };
    const call = (method: string) => handleGookoDialog({ home, store, prFollow } as never, row, method, {}) as Promise<Record<string, unknown>>;
    const none = await call("follow_pr");
    assert.equal(none.following, false);
    assert.match(String(none.note), /no open pull request \(PR #6 is merged\)/);
    assert.deepEqual(await call("pr_follow_state"), { on: false });
    next = { following: true, prs: [{ number: 7, url: PR }] };
    assert.deepEqual(await call("follow_pr"), { following: true, prs: [{ number: 7, url: PR }], note: FOLLOWING_NOTE });
    assert.deepEqual(await call("pr_follow_state"), { on: true });
    assert.match(String((await call("unfollow_pr")).note), /Stopped following/);
    assert.equal(on, false);
    assert.match(String((await call("unfollow_pr")).note), /was not being followed/);
    store.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
