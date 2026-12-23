// Real Pi E2E for a finished session that is written in again (src/sessions/revive.ts): its folder is gone, and the
// same Pi session has to go on in the new one, with what the message was held back for told to the model.
import assert from "node:assert/strict";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { mainOf } from "../../src/people.ts";
import { loadProjects, saveProject } from "../../src/projects.ts";
import { archiveSession } from "../../src/sessions/archive.ts";
import { runSessionSetup, type SessionLifecycleContext } from "../../src/sessions/lifecycle.ts";
import { sessionFolderHooks, setupAction } from "../../src/sessions/revive.ts";
import { repoWithUpstream, scratch, testHome } from "../helpers.ts";
import { fakeSessionCtx } from "../session-ctx.ts";
import { realPi } from "./harness.ts";

test("real Pi E2E: a message to a finished session waits for its folder, then goes on in the same conversation", { timeout: 90_000 }, async () => {
  const root = realpathSync(scratch("e2e-revive"));
  const jobs: Promise<unknown>[] = [];
  const settle = async () => {
    while (jobs.length) await jobs.shift();
  };
  let ctx!: SessionLifecycleContext;
  const pi = await realPi("revive", [], { hooks: () => sessionFolderHooks(() => ctx) });
  const { host, store } = pi;
  const conv = "s1";
  const home = testHome(root);
  ctx = { ...fakeSessionCtx(home, store), host, trackJob: (job) => void jobs.push(job) };
  const userId = store.accounts.owner().id;
  const count = (role: string) => store.entries(conv, 100).filter((row) => (row.entry as { message?: { role?: string } }).message?.role === role).length;
  const until = async (ready: () => boolean, what: string) => {
    for (const end = Date.now() + 20_000; !ready(); await delay(50)) if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
  };
  try {
    const repo = repoWithUpstream(root);
    const project = await saveProject(home, { userId, path: repo, setupScript: '#!/bin/bash\n[ ! -e "$GOOKO_MAIN_CHECKOUT/../broken" ]\n' });
    store.upsertConversation({ id: conv, kind: "session", cwd: "", title: "Revive", userId, ownerConversation: mainOf(userId), project, status: "preparing" });
    await runSessionSetup(ctx, conv, loadProjects(home).find((p) => p.id === project)!, "revive", { project, title: "Revive", origin: "owner", userId });
    assert.equal(store.conversation(conv)!.status, "ready", store.conversation(conv)!.error ?? "");
    await host.command("m1", conv, { type: "prompt", message: "first" });
    await until(() => count("assistant") === 1, "the first reply");
    await until(() => !host.isRunning(conv), "the first run to settle");
    // One sent while its Pi is being stopped, one once it is put away: both wait for the new folder and go in order.
    const archiving = archiveSession(ctx, conv);
    await delay(0);
    assert.equal(store.conversation(conv)!.status, "ready");
    const second = host.command("m2", conv, { type: "prompt", message: "second" }, undefined, undefined, true);
    await until(() => store.conversation(conv)!.status !== "ready", "it to be put away");
    const acks = await Promise.all([second, host.command("m3", conv, { type: "prompt", message: "third" }, undefined, undefined, true)]);
    await archiving;
    assert.deepEqual(
      acks.map((ack) => ack.t === "ack" && ack.status),
      ["accepted", "accepted"],
    );
    await until(() => count("user") === 3 && count("assistant") === 3, "both to be answered");
    await settle();
    const said = store
      .entries(conv, 100)
      .map((row) => (row.entry as { message?: { role?: string; content?: unknown } }).message)
      .filter((message) => message?.role === "user")
      .map((message) => JSON.stringify(message!.content));
    for (const [i, text] of ["first", "second", "third"].entries()) assert.match(said[i]!, new RegExp(text));
    assert.equal(store.conversation(conv)!.status, "ready");

    // Its folder cannot be made: the message comes back as not sent, and Retry leaves a session that takes the next one.
    await until(() => !host.isRunning(conv), "the runs to settle");
    await archiveSession(ctx, conv);
    writeFileSync(join(root, "broken"), "");
    await host.command("m4", conv, { type: "prompt", message: "fourth" }, undefined, undefined, true);
    await until(() => store.commandState("m4")?.state === "interrupted", "the message to come back");
    await settle();
    assert.equal(store.conversation(conv)!.status, "failed");
    rmSync(join(root, "broken"));
    await setupAction(ctx, conv, "retry");
    await settle();
    await host.command("m5", conv, { type: "prompt", message: "fifth" });
    await until(() => count("assistant") === 4, "the reply after Retry");
  } finally {
    await settle().catch(() => undefined);
    await pi.close();
    rmSync(root, { recursive: true, force: true });
  }
});
