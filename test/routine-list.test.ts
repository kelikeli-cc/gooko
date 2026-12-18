// list_schedules as an assistant reads it: a summary that fits one tool result, and one routine whole by id.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_BRIDGE_JSON_CHARS, serializeBridgeJson } from "../extensions/bridge-format.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import type { ScheduleInfo } from "../src/protocol.ts";
import { validateScheduleInput } from "../src/routines/scheduler.ts";
import { TEST_MAIN, TEST_USER, testHome, testStore, zhError } from "./helpers.ts";

test("list_schedules leaves prompts and scripts out, so many routines still arrive whole; its id reads one in full", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gooko-routine-list-"));
  try {
    const home = testHome(dir);
    const store = testStore(join(dir, "app.sqlite"));
    const longPrompt = "Read the channel and report what needs an answer. ".repeat(80);
    const longScript = 'echo "checking"\n'.repeat(300);
    for (let i = 0; i < 12; i++) {
      const schedule: ScheduleInfo = {
        ...validateScheduleInput({ userId: TEST_USER, id: `watch-${i}`, name: `Watch ${i}`, kind: "manual", prompt: longPrompt, precheckScript: longScript }),
        lastRunAt: null,
        lastSummary: "x".repeat(2000),
        createdAt: 0,
        updatedAt: 0,
      };
      store.upsertSchedule(schedule);
    }
    store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: dir, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
    const ctx = { home, store } as unknown as Parameters<typeof handleGookoDialog>[0];
    const list = (input: Record<string, unknown>) => handleGookoDialog(ctx, store.conversation(TEST_MAIN)!, "list_schedules", input);

    // Whole they are far over what one tool result carries: the summary is what keeps the list readable as JSON.
    assert.ok(serializeBridgeJson({ schedules: store.listSchedules() }).length > MAX_BRIDGE_JSON_CHARS);
    const listed = (await list({})) as { schedules: Record<string, unknown>[] };
    assert.equal(listed.schedules.length, 12);
    const text = serializeBridgeJson(listed);
    assert.ok(text.length <= MAX_BRIDGE_JSON_CHARS, `summary is ${text.length} chars`);
    assert.deepEqual(JSON.parse(text), listed);
    const first = listed.schedules[0]!;
    assert.equal("prompt" in first, false);
    assert.equal("precheckScript" in first, false);
    const stored = store.getSchedule("watch-0")!;
    assert.equal(first.promptChars, stored.prompt.length);
    assert.equal(first.precheckChars, stored.precheckScript?.length);
    assert.ok(String(first.lastSummary).length <= 301);
    assert.equal(first.name, "Watch 0");

    const one = (await list({ id: "watch-3" })) as { schedule: ScheduleInfo };
    assert.equal(one.schedule.prompt, store.getSchedule("watch-3")!.prompt);
    assert.equal(one.schedule.precheckScript, store.getSchedule("watch-3")!.precheckScript);
    assert.ok(one.schedule.prompt.length > 3000);
    await assert.rejects(list({ id: "nope" }), zhError(/没有这个定时任务/));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
