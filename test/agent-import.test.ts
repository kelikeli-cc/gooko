// Conversations of before pi-durable (src/agent/import.ts): every file Pi opened goes on, whatever happened to it.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { storeOf } from "../src/agent/import.ts";
import { AgentProcess } from "../src/agent/process.ts";
import { readSession } from "../src/agent/read.ts";
import { scratch } from "./temp.ts";

const dir = scratch("import");
const at = (n: number) => new Date(1_700_000_000_000 + n * 1000).toISOString();
const text = (words: string) => [{ type: "text", text: words }];
const HEAD = { type: "session", version: 3, id: "old", timestamp: at(0), cwd: "/tmp" };

const said = (n: number, parentId: string | null, message: object) => ({
  type: "message",
  id: String(n),
  parentId,
  timestamp: at(n),
  message: { timestamp: 1_700_000_000_000 + n * 1000, ...message },
});
const user = (n: number, parentId: string | null, words = `user ${n}`) => said(n, parentId, { role: "user", content: text(words) });
const answer = (n: number, parentId: string, content: unknown = text(`answer ${n}`)) =>
  said(n, parentId, {
    role: "assistant",
    content,
    api: "x",
    provider: "p",
    model: "m",
    stopReason: "stop",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  });
const compaction = (n: number, parentId: string | null, firstKeptEntryId: string) => ({
  type: "compaction",
  id: String(n),
  parentId,
  timestamp: at(n),
  summary: "what was said",
  firstKeptEntryId,
  tokensBefore: 5,
});

function write(name: string, lines: readonly (object | string)[], end = "\n"): string {
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + end);
  return file;
}

const CASES: Readonly<Record<string, readonly (object | string)[]>> = {
  "a compaction": [HEAD, user(1, null), answer(2, "1"), compaction(3, "2", "1"), user(4, "3")],
  "a damaged line before what a compaction kept": [
    HEAD,
    user(1, null),
    '{"type":"message","id":"2","par',
    answer(3, "2"),
    compaction(4, "3", "1"),
    user(5, "4"),
  ],
  "a compaction that keeps from another branch": [HEAD, user(1, null), answer(2, "1"), user(3, "1"), compaction(4, "2", "3"), user(5, "4")],
  "a compaction first": [HEAD, compaction(1, null, "0"), user(2, "1")],
  "an answer without content": [HEAD, user(1, null), answer(2, "1", null), user(3, "2")],
  "a line cut off by the end": [HEAD, user(1, null), answer(2, "1"), '{"type":"mess'],
};

for (const [name, lines] of Object.entries(CASES)) {
  test(`${name}: every entry Pi reads comes along, and the file stays`, async () => {
    const file = write(name.replaceAll(" ", "-"), lines);
    const before = readFileSync(file, "utf8");
    const ids = SessionManager.open(file)
      .getBranch()
      .map((entry) => entry.id);
    const entries = readSession(await storeOf(file));
    assert.deepEqual(
      entries.map((entry) => entry.id),
      ids,
    );
    assert.ok(entries.every((entry) => entry.type !== "message" || !("content" in entry.message) || entry.message.content !== null));
    assert.equal(readFileSync(file, "utf8"), before);
  });
}

test("a file that went on after a roll-back is copied again, and the earlier copy stays", async () => {
  const lines = [HEAD, user(1, null), answer(2, "1")];
  const first = await storeOf(write("rolled-back", lines));
  const second = await storeOf(write("rolled-back", [...lines, user(3, "2", "said to the version before")]));
  assert.equal(readSession(second).length, 3);
  assert.ok(existsSync(first));
  assert.equal(readSession(first).length, 2);
});

test("a copy keeps a message once", async () => {
  const words = "a long message ".repeat(40_000);
  const file = write("large", [HEAD, user(1, null, words)]);
  assert.ok(statSync(await storeOf(file)).size < 1.5 * statSync(file).size);
});

test("a start that fails for want of a sign-in leaves no copy behind", async () => {
  const sessionDir = join(dir, "signed-out");
  mkdirSync(sessionDir);
  const sessionFile = join(sessionDir, "old.jsonl");
  writeFileSync(sessionFile, readFileSync(write("signed-out", [HEAD, user(1, null), answer(2, "1")])));
  const env = { PATH: process.env.PATH!, HOME: sessionDir, PI_CODING_AGENT_DIR: join(dir, "no-pi") };
  const agent = new AgentProcess({ agent: { sessionDir, sessionFile, mcp: false }, cwd: dir, env });
  await assert.rejects(agent.start(), /No models available/);
  assert.deepEqual(
    readdirSync(sessionDir).filter((name) => name.startsWith("old")),
    ["old.jsonl"],
  );
});
