// Automatic per-turn memory recall: src/memory/related.ts, MemoryIndex.related, src/memory/recall.ts,
// and the bridge hook in extensions/long-term-memory.ts.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { recalledKeysOf, setupLongTermMemory } from "../extensions/long-term-memory.ts";
import { handleGookoDialog } from "../src/gooko/dialog.ts";
import { autoRecall } from "../src/memory/recall.ts";
import {
  cleanMessageForRecall,
  extractRecallTerms,
  formatAutoRecall,
  MAX_PASSAGE_CHARS,
  MAX_RECALL_TOTAL_CHARS,
  passageKey,
  RECALL_HEADER,
} from "../src/memory/related.ts";
import { saveSettings } from "../src/settings.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const write = (home: string, path: string, text: string) => {
  mkdirSync(join(home, path, ".."), { recursive: true });
  writeFileSync(join(home, path), text);
};

function setupRecall(name: string) {
  const root = scratch(name);
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  const gooko = join(root, "users", TEST_USER, "gooko");
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: gooko, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  return { root, home, store, gooko, scope: { conversationId: TEST_MAIN, home: gooko } };
}

test("cleanMessageForRecall strips command markers, assistant prefixes, hidden Gooko comments, and prefers commandMessage over Pi path blocks", () => {
  const raw =
    "<!--gooko:cmd k-recall-1-->\n" +
    "[From assistant Ops]\n" +
    "请排查部署流水线报错<!--gooko:meta x-->\n\n" +
    "Attached files saved on host:\n- a.log (text/plain, 10 bytes): /tmp/a.log";
  assert.equal(cleanMessageForRecall(raw, "[From assistant Ops]\n请排查部署流水线报错<!--gooko:meta x-->"), "请排查部署流水线报错");
  assert.equal(cleanMessageForRecall("<!--gooko:cmd k-recall-2-->\n[From assistant Ops]\n请排查部署流水线报错<!--gooko:meta x-->"), "请排查部署流水线报错");
  assert.equal(cleanMessageForRecall("<!--gooko:cmd k-recall-3-->\n[From assistant Ops]\n请排查部署流水线报错"), "请排查部署流水线报错");
  assert.equal(cleanMessageForRecall("x", "[From assistant Ops]\n请排查部署流水线报错"), "请排查部署流水线报错");
});

test("extractRecallTerms keeps everyday Chinese content words containing common characters like 到/对/以/比/太", () => {
  const terms = (s: string) => new Set(extractRecallTerms(s).map((t) => t.term));

  const cert = terms("证书什么时候到期");
  assert.ok(cert.has("证书") && cert.has("到期"), `got ${[...cert].join(",")}`);

  const lan = terms("以太网的 wifi 配置对比");
  assert.ok(lan.has("以太") && lan.has("太网") && lan.has("对比") && lan.has("wifi"), `got ${[...lan].join(",")}`);

  const rate = terms("比特率提升后到达上限");
  assert.ok(rate.has("比特") && rate.has("提升") && rate.has("到达"), `got ${[...rate].join(",")}`);
});

test("related() skips short messages, drops frequent terms, weights identifiers, ignores History, caps per file, and honors exclude", () => {
  const { store, gooko, scope } = setupRecall("related-core");
  // Build enough chunks (>= 12) so a term present in most chunks exceeds the 20% DF threshold.
  const fillerChunks = Array.from({ length: 12 }, (_, i) => `- 2026-12-01 项目常规记录 第${i + 1}条 归档说明`).join("\n");
  write(
    gooko,
    "memory/ops.md",
    [
      "# 运维笔记",
      "",
      "## 部署流程",
      "- 2026-12-01 灰度发布前要先执行 acme-deploy --dry-run 校验环境变量，再合并到 release 分支",
      "- 2026-12-02 灰度发布回滚脚本在 scripts/rollback.sh，回滚后要在监控面板观察五分钟",
      "- 2026-12-03 灰度发布通知模板固定发到 #ops-release 频道并附上构建号",
      "",
      "## 工单与接口",
      "- 2026-12-04 账单导出超时问题记在 OK-12345，原因是报表查询未走只读副本",
      "- 2026-12-05 项目常规记录 通用说明",
      fillerChunks,
      "",
      "## History",
      "- [superseded 2026-12-01] 旧方案用 legacy-deploy-tool 和 老版灰度脚本 发布，已废弃",
    ].join("\n"),
  );
  write(
    gooko,
    "memory/conversation-notes.md",
    ["# Noted in conversations", "", "## 2026-12-07", "- 2026-12-07 Alice 提醒：周末不要触发 acme-deploy 灰度发布"].join("\n"),
  );

  // Short messages (< 6 non-whitespace chars) are skipped.
  assert.deepEqual(store.memory.related("好的", [scope]), []);
  assert.deepEqual(store.memory.related("发吧！", [scope]), []);

  // High-frequency terms appearing in > 20% of chunks ("项目常规记录", "归档说明") are dropped and trigger nothing.
  assert.deepEqual(store.memory.related("帮我查一下项目常规记录和归档说明", [scope]), []);

  // History chunks are never returned even on an exact identifier match.
  assert.deepEqual(store.memory.related("我们还要用 legacy-deploy-tool 老版灰度脚本吗", [scope]), []);

  // Structured ASCII identifier + context matches reliably even with only 1–2 terms.
  const ticketHits = store.memory.related("看下 OK-12345 的进展", [scope]);
  assert.equal(ticketHits.length, 1);
  assert.equal(ticketHits[0]!.path, "memory/ops.md");
  assert.equal(ticketHits[0]!.heading, "工单与接口");
  assert.match(ticketHits[0]!.text, /OK-12345/);

  // Per-file cap (at most 2 chunks from memory/ops.md) while conversation-notes.md is also searchable.
  const deployHits = store.memory.related("准备做灰度发布，需要跑 acme-deploy 回滚脚本和通知模板吗", [scope]);
  const opsCount = deployHits.filter((h) => h.path === "memory/ops.md").length;
  assert.ok(opsCount >= 1 && opsCount <= 2, `expected 1-2 ops.md hits, got ${opsCount}`);
  assert.ok(
    deployHits.some((h) => h.path === "memory/conversation-notes.md"),
    "conversation-notes.md should be included in auto-recall",
  );

  // Exclude suppresses already-injected passages by content key (line-number independent).
  const first = ticketHits[0]!;
  assert.equal(first.key, passageKey(first.path, first.text));
  assert.deepEqual(store.memory.related("看下 OK-12345 的进展", [scope], { exclude: [first.key] }), []);

  store.close();
});

test("related() recalls short targeted questions by coverage while skipping unrelated queries", () => {
  const { store, gooko, scope } = setupRecall("related-coverage");
  // Realistic ~90-chunk memory so short 2–3 term questions have IDF sums between the floor (6.0) and ceiling (9.0).
  const filler = Array.from({ length: 85 }, (_, i) => `- 2026-12-01 杂项记录编号 ${i + 1}：关于系统巡检与日常安排第 ${i + 1} 条`).join("\n");
  write(
    gooko,
    "memory/alice.md",
    [
      "# Alice",
      "",
      "- 2026-12-01 Alice 习惯用 Vim",
      "- 2026-12-02 Alice 负责支付服务",
      "- 2026-12-03 Alice 每周五值班",
      "- 2026-12-04 签名证书放在钥匙串里，每年续一次",
    ].join("\n"),
  );
  write(
    gooko,
    "memory/cloud.md",
    ["# 云主机", "", "- 2026-12-03 资源：只有一台 ECS i-example01（华东，包年包月到 2027-05-15）", "- 2026-12-03 子账号只读排查，改动先问"].join("\n"),
  );
  write(gooko, "memory/misc.md", `# 杂项\n\n${filler}\n`);

  // Short 2-term question with an ASCII name (`alice` + `证书`): IDF < 9.0, but covers 100% of query rare terms.
  const cert = store.memory.related("Alice 的证书用的什么", [scope]);
  assert.ok(cert.length >= 1, "should recall alice.md cert note");
  assert.equal(cert[0]!.path, "memory/alice.md");
  assert.match(cert[0]!.text, /证书/);
  assert.ok(cert[0]!.idfSum < 9.0, `expected short-query IDF < 9.0, got ${cert[0]!.idfSum}`);

  // Short 3-term question (`ecs` + `云主` + `主机`): passes via coverage threshold.
  const ecs = store.memory.related("云主机的 ECS 什么时候到期", [scope]);
  assert.ok(
    ecs.some((h) => h.path === "memory/cloud.md" && /2027-05-15/.test(h.text)),
    "should recall cloud.md ECS expiry note",
  );

  // Unrelated short question whose topic is absent from memory returns nothing.
  assert.deepEqual(store.memory.related("域名什么时候到期", [scope]), []);

  // Short noisy follow-up on a frequent term ("服务端" appears in > 18% of chunks) returns nothing.
  const serverChunks = Array.from({ length: 24 }, (_, i) => `- 2026-12-05 服务端模块 ${i + 1} 常规配置说明`).join("\n");
  write(gooko, "memory/server-notes.md", `# 服务端\n\n${serverChunks}\n`);
  assert.deepEqual(store.memory.related("服务端要改什么？", [scope]), []);

  store.close();
});

test("formatAutoRecall and autoRecall enforce 600-char per passage, 2400-char total cap, settings toggle, and role gate", async () => {
  const { home, store, gooko } = setupRecall("recall-format");
  const longBody = (label: string) => `- 2026-12-07 ${label} ${"详细信息关于acme_service与配置规则说明".repeat(35)}`;
  write(gooko, "memory/alpha.md", ["# Alpha", "", "## 第一节", longBody("alpha-one"), longBody("alpha-two")].join("\n"));
  write(gooko, "memory/beta.md", ["# Beta", "", longBody("beta-one"), longBody("beta-two")].join("\n"));

  const row = store.conversation(TEST_MAIN)!;
  const result = autoRecall(home, store, row, {
    text: "帮我检查 acme_service 的配置规则说明，特别是 alpha-one alpha-two beta-one beta-two",
  });
  assert.ok(result.text, "should inject related passages");
  assert.ok(result.text.startsWith(`${RECALL_HEADER}\n`), "starts with standard header");
  assert.ok(result.text.length <= MAX_RECALL_TOTAL_CHARS, `total chars ${result.text.length} <= ${MAX_RECALL_TOTAL_CHARS}`);
  assert.ok(result.keys.length >= 1 && result.keys.length <= 4);

  // Verify format line structure: path:line (heading) — body (clipped with …) and no heading parens when empty.
  const lines = result.text.split("\n").slice(1);
  for (const line of lines) {
    assert.match(line, /^\d+\. memory\/(alpha|beta)\.md:\d+(?: \([^)]+\))? — /);
    const body = line.split(" — ")[1]!;
    assert.ok(body.length <= MAX_PASSAGE_CHARS, `passage body ${body.length} <= ${MAX_PASSAGE_CHARS}`);
    assert.ok(body.endsWith("…"), "oversized passage is truncated with ellipsis");
  }

  // Disabled setting returns empty.
  saveSettings(home, { memoryRecall: { enabled: false } });
  assert.deepEqual(autoRecall(home, store, row, { text: "帮我检查 acme_service 的配置规则说明 alpha-one" }), { keys: [] });
  saveSettings(home, { memoryRecall: { enabled: true } });

  // Disabled account returns empty.
  const member = store.accounts.createMember("Bob");
  const memberMain = `main_${member.id}`;
  store.upsertConversation({ id: memberMain, kind: "main", cwd: gooko, title: "Pip", userId: member.id, ownerConversation: memberMain });
  store.accounts.setUserStatus(member.id, "disabled");
  assert.deepEqual(autoRecall(home, store, store.conversation(memberMain)!, { text: "帮我检查 acme_service 的配置规则说明 alpha-one" }), { keys: [] });

  // Sessions and runs cannot call memory_recall through handleGookoDialog.
  store.upsertConversation({ id: "s1", kind: "session", cwd: gooko, title: "Session", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const fakeCtx = { home, store, dreams: { start: () => "", takeReports: () => [] } } as unknown as Parameters<typeof handleGookoDialog>[0];
  await assert.rejects(() => handleGookoDialog(fakeCtx, store.conversation("s1")!, "memory_recall", { text: "acme_service" }), /only for Gooko/);

  // Explicit formatAutoRecall budget check with 4 maxed passages.
  const syntheticHits = [1, 2, 3, 4].map((i) => ({
    conversationId: TEST_MAIN,
    path: `memory/f${i}.md`,
    title: `F${i}`,
    heading: i % 2 === 1 ? `H${i}` : "",
    lineStart: i * 10,
    lineEnd: i * 10,
    lines: String(i * 10),
    text: "x".repeat(900),
    key: `key-${i}`,
    matchedTerms: ["a", "b", "c"],
    idfSum: 10,
    bm25: -15,
  }));
  const formatted = formatAutoRecall(syntheticHits);
  assert.ok(formatted.text && formatted.text.length <= MAX_RECALL_TOTAL_CHARS);
  assert.match(formatted.text, /1\. memory\/f1\.md:10 \(H1\) — /);
  assert.match(formatted.text, /2\. memory\/f2\.md:20 — /);

  store.close();
});

test("setupLongTermMemory auto-recalls only on RPC user turns, deduplicates within a compaction cycle, and resets on compaction", async () => {
  const handlers = new Map<string, ((...args: unknown[]) => unknown)[]>();
  const fakePi = {
    on(event: string, fn: (...args: unknown[]) => unknown) {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
      return () => {};
    },
    registerCommand() {},
    registerTool() {},
    sendMessage() {},
  } as unknown as ExtensionAPI;

  const calls: { method: string; payload: unknown }[] = [];
  const fakeHost = async <T>(_ctx: ExtensionContext, method: string, payload: unknown): Promise<T | undefined> => {
    calls.push({ method, payload });
    if (method !== "memory_recall") return undefined;
    const { exclude } = payload as { text: string; exclude: string[] };
    if (exclude.includes("k1")) return { keys: [] } as T;
    return { text: `${RECALL_HEADER}\n1. memory/ops.md:4 — note`, keys: ["k1"] } as T;
  };
  const fakeJson = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value });

  setupLongTermMemory(fakePi, fakeHost, fakeJson);
  const beforeStart = handlers.get("before_agent_start")!;
  const onCompact = handlers.get("session_compact")!;
  assert.equal(beforeStart.length, 1);

  const rpcCtx = { mode: "rpc", cwd: scratch("bridge-recall") } as Partial<ExtensionContext> as ExtensionContext;
  const nonRpcCtx = { mode: "print", cwd: scratch("bridge-recall-nonrpc") } as Partial<ExtensionContext> as ExtensionContext;

  // Non-RPC and custom-message turns (e.g. gooko-notes wake, gooko-greet) do not trigger recall.
  assert.equal(await beforeStart[0]!({ messageType: "user", prompt: "hello world" }, nonRpcCtx), undefined);
  assert.equal(await beforeStart[0]!({ messageType: "custom", message: { customType: "gooko-notes" } }, rpcCtx), undefined);
  assert.equal(calls.length, 0);

  // First user turn triggers recall and records returned key.
  const first = (await beforeStart[0]!({ messageType: "user", prompt: "check OK-12345" }, rpcCtx)) as {
    message?: { customType: string; content: string; display: boolean; details?: unknown };
  };
  assert.equal(first?.message?.customType, "gooko-memory-recall");
  assert.equal(first?.message?.display, false);
  // The keys ride on the hidden message, for a restarted process to read back.
  assert.deepEqual(first?.message?.details, { keys: ["k1"] });
  assert.match(first?.message?.content ?? "", /memory\/ops\.md:4/);
  assert.deepEqual(calls[0]!.payload, { text: "check OK-12345", exclude: [] });

  // Second user turn sends exclude: ["k1"] and gets nothing back.
  const second = await beforeStart[0]!({ messageType: "user", prompt: "check OK-12345 again" }, rpcCtx);
  assert.equal(second, undefined);
  assert.deepEqual(calls[1]!.payload, { text: "check OK-12345 again", exclude: ["k1"] });

  // Compaction resets the cycle set so the passage can be recalled again afterward.
  for (const fn of onCompact) fn({ compactionEntry: { summary: "" } }, rpcCtx);
  const afterCompact = (await beforeStart[0]!({ messageType: "user", prompt: "check OK-12345 after compact" }, rpcCtx)) as {
    message?: { customType: string };
  };
  assert.equal(afterCompact?.message?.customType, "gooko-memory-recall");
  assert.deepEqual(calls[2]!.payload, { text: "check OK-12345 after compact", exclude: [] });
});

test("recalledKeysOf counts the recall messages on the branch after its last compaction, with their keys", () => {
  const recall = (keys?: unknown) => ({
    type: "custom_message",
    customType: "gooko-memory-recall",
    display: false,
    ...(keys === undefined ? {} : { details: { keys } }),
  });
  assert.deepEqual([...recalledKeysOf([])], []);
  assert.deepEqual(
    [
      ...recalledKeysOf([
        recall(["before-1"]),
        { type: "message" },
        { type: "compaction" },
        recall(["old-2"]),
        { type: "compaction" },
        recall(["a", "b"]),
        // Written before keys were stored: not counted.
        recall(),
        recall("not a list"),
        recall(["c", 7]),
        // Another hidden message with keys of its own.
        { type: "custom_message", customType: "gooko-notes", details: { keys: ["notes-key"] } },
        { type: "custom", customType: "gooko-memory-recall", data: { keys: ["custom-entry"] } } as { type: string },
        recall(["a"]),
      ]),
    ],
    ["a", "b", "c"],
  );
});

test("a resumed conversation does not recall again what the session already carries since its last compaction", async () => {
  const handlers = new Map<string, ((...args: unknown[]) => unknown)[]>();
  const fakePi = {
    on(event: string, fn: (...args: unknown[]) => unknown) {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
      return () => {};
    },
    registerCommand() {},
    registerTool() {},
    sendMessage() {},
  } as unknown as ExtensionAPI;
  const excluded: string[][] = [];
  const fakeHost = async <T>(_ctx: ExtensionContext, method: string, payload: unknown): Promise<T | undefined> => {
    if (method !== "memory_recall") return undefined;
    const { exclude } = payload as { exclude: string[] };
    excluded.push(exclude);
    return { text: `${RECALL_HEADER}\n1. memory/ops.md:9 — new`, keys: ["k3"] } as T;
  };
  setupLongTermMemory(fakePi, fakeHost, (value) => ({ content: [], details: value }));
  // The first process wrote these; this one is a fresh Pi started on the same session file.
  let branch: unknown[] = [
    { type: "custom_message", customType: "gooko-memory-recall", details: { keys: ["k0"] } },
    { type: "compaction", summary: "…" },
    { type: "custom_message", customType: "gooko-memory-recall", details: { keys: ["k1", "k2"] } },
  ];
  const ctx = { mode: "rpc", cwd: scratch("bridge-recall-resume"), sessionManager: { getBranch: () => branch } } as unknown as ExtensionContext;
  for (const fn of handlers.get("session_start")!) await fn({ reason: "startup" }, ctx);
  await handlers.get("before_agent_start")![0]!({ messageType: "user", prompt: "check OK-12345" }, ctx);
  assert.deepEqual(excluded[0], ["k1", "k2"]);
  await handlers.get("before_agent_start")![0]!({ messageType: "user", prompt: "check OK-12345 again" }, ctx);
  assert.deepEqual(excluded[1], ["k1", "k2", "k3"]);
  // Moving to another branch of the session (/tree) reads that branch instead.
  branch = [{ type: "custom_message", customType: "gooko-memory-recall", details: { keys: ["other"] } }];
  for (const fn of handlers.get("session_tree")!) await fn({}, ctx);
  await handlers.get("before_agent_start")![0]!({ messageType: "user", prompt: "check OK-12345 there" }, ctx);
  assert.deepEqual(excluded[2], ["other"]);
});

test("gooko-bridge registers auto-recall after notes/flush and before reply-language and preamble", () => {
  const src = readFileSync(join(repoRoot, "extensions", "gooko-bridge.ts"), "utf8");
  const idxAssistant = src.indexOf("setupAssistantConversation(pi,");
  const idxLongTerm = src.indexOf("setupLongTermMemory(pi, host, json)");
  const idxReplyLang = src.indexOf('customType: "gooko-reply-language"');
  const idxPreamble = src.indexOf("registerPreamble(pi)");
  assert.ok(idxAssistant > 0 && idxLongTerm > idxAssistant, "setupLongTermMemory registers after setupAssistantConversation (notes/flush)");
  assert.ok(idxReplyLang > idxLongTerm, "reply-language registers after setupLongTermMemory");
  assert.ok(idxPreamble > idxReplyLang, "registerPreamble registers last");
});
