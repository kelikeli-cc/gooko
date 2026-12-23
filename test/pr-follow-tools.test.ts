import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { FOLLOWING_NOTE } from "../src/gooko/dialog-sessions.ts";
import { gookoHome } from "../src/home.ts";
import { mainOf } from "../src/people.ts";
import type { FollowResult } from "../src/sessions/pr-follow.ts";
import { Store } from "../src/store.ts";

const PR = "https://github.com/acme/app/pull/7";

test("follow_pr and unfollow_pr answer for the session's own PR", async () => {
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
    next = { following: true, prs: [{ number: 7, url: PR }] };
    assert.deepEqual(await call("follow_pr"), { following: true, prs: [{ number: 7, url: PR }], note: FOLLOWING_NOTE });
    // The PR named goes through: the one just opened, the one its person said yes to.
    about.length = 0;
    await call("follow_pr", { pr: PR });
    assert.deepEqual(about, [PR]);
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
