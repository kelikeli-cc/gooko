// A person's getting-started guide (src/setup/onboarding.ts, the sidebar card's steps): who gets one, what counts as
// done, and that it never moves back.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { guideSteps, isProtectedFolder } from "../apps/desktop/src/views/setup/guideSteps.ts";
import { saveUserContext } from "../src/assistant.ts";
import { mainOf } from "../src/people.ts";
import { removeProjectConfig, saveProject } from "../src/projects/config.ts";
import { dismissOnboarding, foldOnboarding, readOnboarding } from "../src/setup/onboarding.ts";
import { scratch, TEST_USER, testHome, testStore } from "./helpers.ts";

function setup(name: string) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  let tasks = 0;
  const deps = { home, store, taskCount: () => tasks };
  return { root, home, store, deps, setTasks: (n: number) => (tasks = n) };
}

const none = { wrote: false, profile: false, project: false, task: false };

test("a person who has not started gets a guide; one who already wrote or added a project does not, for good", () => {
  assert.equal(foldOnboarding(undefined, none).eligible, true);
  assert.equal(foldOnboarding(undefined, { ...none, wrote: true }).eligible, false);
  assert.equal(foldOnboarding(undefined, { ...none, profile: true }).eligible, false);
  assert.equal(foldOnboarding(undefined, { ...none, project: true }).eligible, false);
  assert.equal(foldOnboarding(undefined, { ...none, task: true }).eligible, false);
  // Decided once: doing things later keeps the guide (that is what it is for), and an old install never gets one.
  const fresh = foldOnboarding(undefined, none);
  assert.equal(foldOnboarding(fresh, { wrote: true, profile: true, project: true, task: true }).eligible, true);
  const veteran = foldOnboarding(undefined, { ...none, wrote: true });
  assert.equal(foldOnboarding(veteran, none).eligible, false);
});

test("what is done only grows: removing the one project or emptying USER.md does not uncheck it", () => {
  const all = foldOnboarding(foldOnboarding(undefined, none), { wrote: true, profile: true, project: true, task: true });
  assert.deepEqual(foldOnboarding(all, none), all);
});

test("the guide is kept per person on the server; only the person's own chat message counts as writing", async () => {
  const { root, home, store, deps, setTasks } = setup("onboarding-read");
  const main = mainOf(TEST_USER);
  store.upsertConversation({ id: main, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: main });

  const first = readOnboarding(deps, TEST_USER);
  assert.deepEqual(first, { eligible: true, dismissed: false, wrote: false, done: { profile: false, project: false, task: false } });

  // A routine's trigger, a peer, an answer to a card and a stop are not the person writing.
  store.recordCommand("k-job", main, { type: "prompt", message: "routine" }, { origin: "system", intent: "job" });
  store.recordCommand("k-peer", main, { type: "prompt", message: "hi" }, { origin: "assistant:x", intent: "peer" });
  store.recordCommand("k-answer", main, { type: "answer", request: "r", answers: [] }, { origin: "owner", intent: "answer" });
  store.recordCommand("k-abort", main, { type: "abort" });
  // Nor is a message that was refused, or taken back before it went.
  store.recordCommand("k-refused", main, { type: "prompt", message: "hello?" }, { origin: "owner", intent: "chat" });
  store.setCommandState("k-refused", "failed", "no model");
  store.recordCommand("k-taken-back", main, { type: "follow_up", message: "and" }, { origin: "owner", intent: "chat" });
  store.setCommandState("k-taken-back", "cancelled");
  assert.equal(readOnboarding(deps, TEST_USER).wrote, false);
  store.recordCommand("k-chat", main, { type: "prompt", message: "hello" }, { origin: "owner", intent: "chat" });
  assert.equal(readOnboarding(deps, TEST_USER).wrote, true);

  saveUserContext(home, TEST_USER, "# Alice\n");
  const folder = join(root, "app");
  mkdirSync(folder);
  const project = await saveProject(home, { userId: TEST_USER, path: folder });
  setTasks(1);
  const done = readOnboarding(deps, TEST_USER);
  assert.deepEqual(done.done, { profile: true, project: true, task: true });
  assert.equal(done.eligible, true, "a person who started after the guide was decided keeps it");

  // Gone again: still done.
  removeProjectConfig(home, project);
  saveUserContext(home, TEST_USER, "");
  setTasks(0);
  assert.deepEqual(readOnboarding(deps, TEST_USER).done, { profile: true, project: true, task: true });

  // Closed on one device: closed for every device, and reading again keeps it closed.
  assert.equal(dismissOnboarding(deps, TEST_USER).dismissed, true);
  assert.equal(readOnboarding(deps, TEST_USER).dismissed, true);
  // Another person's guide is their own.
  assert.equal(readOnboarding(deps, "u-other").dismissed, false);
});

test("a session of theirs counts as a first task", () => {
  const { root, store, deps } = setup("onboarding-session");
  // Decided before the session: the person gets a guide, and the session ticks the step.
  assert.equal(readOnboarding(deps, TEST_USER).eligible, true);
  store.upsertConversation({ id: "s1", kind: "session", cwd: root, title: "Fix", userId: TEST_USER, ownerConversation: mainOf(TEST_USER) });
  assert.equal(readOnboarding(deps, TEST_USER).done.task, true);
  assert.equal(readOnboarding(deps, "u-other").done.task, false);
});

test("the sidebar guide: the owner's model step follows setup, and what this window already sees counts as done", () => {
  const state = foldOnboarding(undefined, none);
  const ids = (owner: boolean) => guideSteps(state, { owner, hasProjects: false, hasTask: false }).map((s) => s.id);
  assert.deepEqual(ids(true), ["model", "profile", "project", "task"]);
  assert.deepEqual(ids(false), ["profile", "project", "task"], "a member has no models to set up");
  const model = (steps: string[], skipped: string[] = []) =>
    guideSteps(state, { owner: true, setup: { steps: steps as never, skipped: skipped as never }, hasProjects: false, hasTask: false })[0]!.done;
  assert.equal(model([]), true);
  assert.equal(model(["test"]), false, "signed in but never answered");
  assert.equal(model([], ["model"]), false, "skipped is not done");
  // A project made on another device shows before the server is asked again.
  const live = guideSteps(state, { owner: false, hasProjects: true, hasTask: true });
  assert.deepEqual(
    live.map((s) => s.done),
    [false, true, true],
  );
});

test("macOS protected folder detection handles both /Users paths and tilde paths", () => {
  assert.equal(isProtectedFolder("/Users/alice/Desktop"), true);
  assert.equal(isProtectedFolder("/Users/alice/Documents/my-app"), true);
  assert.equal(isProtectedFolder("/Users/alice/Downloads/repo"), true);
  assert.equal(isProtectedFolder("~/Desktop/app"), true);
  assert.equal(isProtectedFolder("~/Documents"), true);
  assert.equal(isProtectedFolder("~/Downloads/archive"), true);
  assert.equal(isProtectedFolder("/Users/alice/Code/my-app"), false);
  assert.equal(isProtectedFolder("~/Code/my-app"), false);
});
