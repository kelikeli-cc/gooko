import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { basename } from "node:path";
import test from "node:test";

type CiJobs = Record<"macos_tests" | "desktop_app" | "ios", boolean>;

const {
  checksFor,
  parityAreas,
  PARITY,
}: {
  checksFor(files: readonly string[], options?: { pullRequest?: boolean }): { local: string[]; ci: CiJobs };
  parityAreas(files: readonly string[]): string[];
  PARITY: Record<string, string[]>;
} = await import(new URL("../scripts/verify-changed.mjs", import.meta.url).href);

const none: CiJobs = { ios: false, macos_tests: false, desktop_app: false };

test("verify:changed maps changed paths to the checks they call for, locally and in CI", () => {
  const cases: [string[], string[], Partial<CiJobs>][] = [
    [[], ["verify"], {}],
    [["docs/update.md", "README.md"], ["verify"], {}],
    // The protocol is read by the iOS tests too: every layer runs.
    [["src/protocol.ts"], ["verify", "e2e", "tear", "ios", "macos"], { ios: true, macos_tests: true, desktop_app: true }],
    [["src/attention/store.ts"], ["verify", "e2e", "tear", "macos"], { macos_tests: true, desktop_app: true }],
    [["apps/desktop/src/client.ts"], ["verify", "e2e", "tear"], { desktop_app: true }],
    // What a model is sent: the wire test (test/e2e/prompt-wire.test.ts) is among the real-Pi ones.
    [["extensions/gooko-bridge.ts"], ["verify", "e2e", "macos"], { macos_tests: true, desktop_app: true }],
    [["src/gooko/launch.ts"], ["verify", "e2e", "macos"], { macos_tests: true, desktop_app: true }],
    [["src/project.ts"], ["verify", "e2e", "macos"], { macos_tests: true, desktop_app: true }],
    [["test/fixtures/mock-anthropic.ts"], ["verify", "guard-tests", "e2e", "macos"], { macos_tests: true }],
    [["apps/ios/Gooko/App.swift"], ["verify", "ios"], { ios: true }],
    [["apps/ios/GookoTests/ReducerTests.swift"], ["verify", "guard-tests", "ios"], { ios: true }],
    // The script that runs them, locally and in CI.
    [["scripts/ios-test.sh"], ["verify", "ios", "macos"], { ios: true, macos_tests: true }],
    // A fixture the iOS tests read.
    [["test/fixtures/tool-words.json"], ["verify", "guard-tests", "ios", "macos"], { ios: true, macos_tests: true }],
    [["test/fixtures/markdown-streaming-tail.json"], ["verify", "guard-tests", "ios", "macos"], { ios: true, macos_tests: true }],
    [["test/fixtures/link-icons.json"], ["verify", "guard-tests", "ios", "macos"], { ios: true, macos_tests: true }],
    [["test/fixtures/gooko-uris.json"], ["verify", "guard-tests", "ios", "macos"], { ios: true, macos_tests: true }],
    // A table the iOS app ships.
    [["src/shared/link-icons.json"], ["verify", "ios", "macos"], { ios: true, macos_tests: true, desktop_app: true }],
    // A protocol version's frozen samples, any version (a prefix ending in `*`).
    [["test/fixtures/protocol-samples-p16.json"], ["verify", "guard-tests", "ios", "macos"], { ios: true, macos_tests: true }],
    [["apps/desktop/src/views/conversation/Row.tsx"], ["verify", "scroll"], { desktop_app: true }],
    [["apps/desktop/src/views/Conversation.tsx"], ["verify", "scroll"], { desktop_app: true }],
    [["apps/desktop/scroll-lab.html"], ["verify", "scroll"], { desktop_app: true }],
    [["apps/desktop/scripts/scroll-lab-runner.cjs"], ["verify", "scroll", "macos"], { macos_tests: true, desktop_app: true }],
    [["test/models/wake-gate.tear.ts"], ["verify", "guard-tests", "tear", "macos"], { macos_tests: true }],
    [["skills/code-review/SKILL.md"], ["verify"], { desktop_app: true }],
    // A Mac job's workflow turns that job on, the table itself all of them; locally they are files like any other.
    [[".github/workflows/ci.yml"], ["verify"], {}],
    [[".github/workflows/ios.yml"], ["verify"], { ios: true }],
    [["scripts/verify-changed.mjs"], ["verify", "macos"], { ios: true, macos_tests: true, desktop_app: true }],
    [[".github/actions/setup/action.yml"], ["verify"], { macos_tests: true, desktop_app: true }],
    // The pinned Node: what the tests run on and the desktop app ships.
    [["mise.toml"], ["verify", "macos"], { macos_tests: true, desktop_app: true }],
    // A file is matched whole, a folder by its prefix.
    [["LICENSE.md", "srcs/protocol.ts", "src/protocol.ts.bak"], ["verify", "macos"], { macos_tests: true, desktop_app: true }],
  ];
  for (const [files, local, ci] of cases) {
    const { local: ran, ci: jobs } = checksFor(files);
    assert.deepEqual(ran, local, files.join(", "));
    assert.deepEqual(jobs, { ...none, ...ci }, files.join(", "));
  }
});

test("a pull request takes a Mac only for what the iOS tests read or what makes the Mac app", () => {
  const cases: [string, Partial<CiJobs>][] = [
    ["src/attention/store.ts", {}],
    ["apps/desktop/src/views/Conversation.tsx", {}],
    ["test/fixtures/tool-words.json", { ios: true }],
    ["apps/ios/Gooko/App.swift", { ios: true }],
    ["apps/desktop/scripts/shortcuts.applescript", { macos_tests: true, desktop_app: true }],
    [".github/actions/mac-plan/action.yml", { ios: true, macos_tests: true, desktop_app: true }],
  ];
  for (const [file, ci] of cases) assert.deepEqual(checksFor([file], { pullRequest: true }).ci, { ...none, ...ci }, file);
});

test("a change to the engine runs the behaviour scenarios it is about, another Pi or what they share all of them", () => {
  const every = globSync("test/parity/*.test.ts").map((path) => basename(path, ".test.ts"));
  // An area the table leaves out, or a part of the engine under an old name, would quietly never be checked.
  assert.deepEqual(Object.keys(PARITY).sort(), every.sort());
  for (const part of Object.values(PARITY).flat()) assert.equal(globSync(part).length, 1, part);

  assert.deepEqual(parityAreas(["src/agent/session.ts"]), ["turns", "queue", "stop"]);
  assert.deepEqual(parityAreas(["src/agent/images.ts", "src/server.ts"]), ["turns", "queue", "stop", "files"]);
  assert.deepEqual(parityAreas(["test/parity/again.ts", "test/parity/old/worked.jsonl"]), ["old-session", "recovery"]);
  assert.deepEqual(parityAreas(["test/parity/ask.test.ts", "test/parity/golden/old-session.goes-on.json"]), ["ask", "old-session"]);
  for (const all of ["@earendil-works/", "src/agent/a-new-part.ts", "test/parity/transcript.ts", "test/parity/accepted.ts"])
    assert.deepEqual(parityAreas([all]), Object.keys(PARITY), all);
  assert.deepEqual(checksFor(["package.json", "@earendil-works/"]).local, ["verify", "e2e", "parity", "macos"]);
});
