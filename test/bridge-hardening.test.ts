import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { formatBridgeJson, isBridgeErrorValue, isFailedBridgeDetails, markBridgeDetails, serializeBridgeJson } from "../extensions/bridge-format.ts";
import { BROWSER_TOOLS } from "../src/browser-control.ts";
import { boundComputerData } from "../src/computer-control.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { BASE_RULES, NAMING_RULE, RUN_BASE_RULES } from "../src/prompt.ts";
import { handleRoutineDialog } from "../src/routines/dialog.ts";
import { type ScheduleInput, validateScheduleInput } from "../src/routines/scheduler.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

test("bridge serialization is compact, bounded, and tracks failed details for isError propagation", () => {
  const ok = formatBridgeJson({ ok: true, items: [1, 2, 3] });
  assert.equal(ok.content[0]!.text, '{"ok":true,"items":[1,2,3]}');
  assert.equal(isFailedBridgeDetails(ok.details), false);

  const softFail = formatBridgeJson({ ok: false, code: "DRIVER_ERROR", error: "window closed" });
  assert.equal(isFailedBridgeDetails(softFail.details), true);

  const hostError = formatBridgeJson({ error: "没有这个项目" });
  assert.equal(isFailedBridgeDetails(hostError.details), true);

  const missingHost = formatBridgeJson(undefined);
  assert.equal(isFailedBridgeDetails(missingHost.details), true);

  // Digests with nested/renamed error fields are successful reads, not tool failures.
  const digest = formatBridgeJson({ id: "s1", setup_error: "npm failed", last_error: "timeout" });
  assert.equal(isFailedBridgeDetails(digest.details), false);
  assert.equal(isBridgeErrorValue({ ok: true, error: "non-fatal warning" }), false);

  const mediaErr = markBridgeDetails({ ok: false, error: "STALE_ELEMENT_TOKEN" });
  assert.equal(isFailedBridgeDetails(mediaErr), true);

  const clipped = serializeBridgeJson({ ok: true, blob: "x".repeat(500) }, 120);
  assert.ok(clipped.length < 240);
  assert.match(clipped, /truncated \d+ chars/);
});

test("boundComputerData caps oversized JSON objects and strings without touching normal payloads", () => {
  const small = { elements: [{ id: "e1", text: "OK" }] };
  assert.deepEqual(boundComputerData(small, 200), small);

  const big = { elements: Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, label: "item-".repeat(6) })) };
  const capped = boundComputerData(big, 200) as { truncated?: boolean; total_chars?: number; preview?: string };
  assert.equal(capped.truncated, true);
  assert.ok((capped.total_chars ?? 0) > 200);
  assert.match(capped.preview ?? "", /truncated/);

  const bigStr = boundComputerData("z".repeat(300), 100) as string;
  assert.match(bigStr, /truncated/);
});

test("browser_call description matches BROWSER_TOOLS and does not advertise removed names", () => {
  const src = readFileSync(join(root, "extensions", "gooko-bridge.ts"), "utf8");
  const match = src.match(/name:\s*"browser_call"[\s\S]*?description:\s*\n\s*"([^"]+)"/);
  assert.ok(match, "browser_call description found");
  const desc = match[1]!;
  for (const tool of BROWSER_TOOLS) {
    assert.ok(desc.includes(tool.name), `browser_call description should mention ${tool.name}`);
  }
  for (const bogus of ["list_tabs", "get_text", "eval", "observe:"]) {
    assert.ok(!desc.includes(bogus), `browser_call description must not advertise nonexistent ${bogus}`);
  }
});

test("save_schedule accepts ISO-8601 run_at strings as well as epoch ms", async () => {
  const store = testStore(join(scratch("schedule-iso"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const row = store.conversation(TEST_MAIN)!;
  const saved: { runAt?: number }[] = [];
  const fakeCtx = {
    store,
    secrets: { knownPermanentNames: () => [] },
    activeRun: () => undefined,
    routineTargetConversation: () => TEST_MAIN,
    noteTo: () => undefined,
    saveSchedule: (input: { runAt?: number }) => {
      saved.push(input);
      return {
        id: "once-1",
        userId: TEST_USER,
        name: "Reminder",
        enabled: true,
        kind: "once",
        runAt: input.runAt,
        timezone: "Asia/Shanghai",
        prompt: "Check build",
        delivery: "findings",
        timeoutMinutes: 10,
      };
    },
    scheduler: { runNow: async () => ({}) },
  } as unknown as Parameters<typeof handleRoutineDialog>[0];

  const iso = "2026-12-02T09:30:00+08:00";
  await handleRoutineDialog(fakeCtx, row, undefined, "save_schedule", {
    name: "Reminder",
    kind: "once",
    run_at: iso,
    prompt: "Check build",
  });
  assert.equal(saved[0]?.runAt, Date.parse(iso));

  await assert.rejects(
    () =>
      handleRoutineDialog(fakeCtx, row, undefined, "save_schedule", {
        name: "Bad",
        kind: "once",
        run_at: "not-a-date",
        prompt: "Check build",
      }),
    /valid ISO-8601/,
  );
  store.close();
});

test("an agent edits a routine that uses secrets, but which secrets it may use stays the owner's", async () => {
  const store = testStore(join(scratch("schedule-secret-edit"), "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: "/tmp", title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const row = store.conversation(TEST_MAIN)!;
  store.upsertSchedule(
    validateScheduleInput({ userId: TEST_USER, id: "deploy-check", name: "Deploy", kind: "manual", prompt: "Check", project: "app", secrets: ["DEPLOY_KEY"] }),
  );
  const saved: ScheduleInput[] = [];
  const fakeCtx = {
    store,
    secrets: { knownPermanentNames: () => ["DEPLOY_KEY", "OTHER_KEY"] },
    host: { broadcastDock: () => undefined },
    saveSchedule: (input: ScheduleInput) => {
      saved.push(input);
      return store.upsertSchedule(validateScheduleInput(input));
    },
  } as unknown as Parameters<typeof handleRoutineDialog>[0];
  await handleRoutineDialog(fakeCtx, row, undefined, "save_schedule", {
    id: "deploy-check",
    prompt: "Check with $OTHER_KEY",
    precheck_script: 'test "$(date +%u)" -le 5 || exit 2',
    project: "other",
    secrets: ["DEPLOY_KEY", "OTHER_KEY"],
  });
  assert.equal(saved[0]?.precheckScript, 'test "$(date +%u)" -le 5 || exit 2');
  assert.equal(saved[0]?.project, "other");
  assert.deepEqual(saved[0]?.secrets, ["DEPLOY_KEY"]);
  store.close();
});

test("set_identity recycles main when soul or name changes", async () => {
  const dir = scratch("set-identity");
  const home = testHome(dir);
  const store = testStore(join(dir, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const row = store.conversation(TEST_MAIN)!;
  const recycled: string[] = [];
  const fakeCtx = {
    home,
    store,
    host: {
      listChanged: () => undefined,
      recycle: async (id: string) => {
        recycled.push(id);
        return true;
      },
    },
  } as unknown as Parameters<typeof handleGookoDialog>[0];

  // A look is no part of Pi's launch: a new avatar does not recycle it.
  await handleGookoDialog(fakeCtx, row, "set_assistant_avatar", { avatar_seed: "seed-1", avatar_choice: 2 });
  assert.deepEqual(recycled, []);

  // Changing soul recycles the main conversation so the next turn loads the new SOUL.md.
  await handleGookoDialog(fakeCtx, row, "set_identity", { soul: "# New Soul\n\nBrief." });
  assert.deepEqual(recycled, [TEST_MAIN]);
  store.close();
});

test("BASE_RULES carves out own memory/shared data and RUN_BASE_RULES omits interactive rules", () => {
  assert.match(BASE_RULES, /other than your own memory\/ and \$GOOKO_SHARED_DATA_DIR/);
  assert.ok(RUN_BASE_RULES.includes(NAMING_RULE));
  assert.doesNotMatch(RUN_BASE_RULES, /request_secret/);
  assert.doesNotMatch(RUN_BASE_RULES, /stop and ask your person/);
});

test("the base rules claim no sign-in the Mac may not have: GitHub only through gh, once signed in", () => {
  for (const rules of [BASE_RULES, RUN_BASE_RULES]) {
    assert.doesNotMatch(rules, /its GitHub login/);
    assert.match(rules, /signed in to there[^\n]*GitHub through `gh` when they have signed in to it/);
  }
});
