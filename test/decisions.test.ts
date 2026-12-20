import assert from "node:assert/strict";
import { test } from "node:test";
import { buildAnswerItems, describeDecisionAnswer, formatUpdateDecisionCard, isSkippedAnswer, readAnswer } from "../apps/desktop/src/decisions.ts";
import { MemoryAttentionBackend } from "../src/attention/backend.ts";
import { applyInputToAttention } from "../src/attention/rules.ts";
import { AttentionStore } from "../src/attention/store.ts";
import { formatAnswerForModel } from "../src/gooko/input-format.ts";
import { shouldWakeMainForSession } from "../src/gooko.ts";
import { extractAskQuestionsFromCall, normalizeAskQuestions } from "../src/shared/ask-questions.ts";

test("extractAskQuestionsFromCall validates decision, multiSelect, approval, caps, and single recommended flag", () => {
  const questions = extractAskQuestionsFromCall({
    id: "call-1",
    name: "ask_user",
    arguments: {
      questions: [
        {
          header: "存储方案",
          question: "消息队列选哪个？",
          context: "吞吐不高，但需要死信重放。",
          options: [
            { label: "Kafka", description: "可回放", recommended: true },
            { label: "SQS", description: "托管省心", recommended: true },
          ],
        },
        {
          header: "通知范围",
          question: "哪些端需要提醒？",
          context: "哪些端需要提醒？",
          multiSelect: true,
          options: [{ label: "MacBook" }, { label: "iPad" }, { label: "iPhone" }],
        },
        {
          header: "清理确认",
          question: "确认删除 3 个旧 worktree？",
          kind: "approval",
          facts: [
            { label: "目标", value: "3 个已合并分支" },
            { label: "可恢复", value: "移入回收站保留 7 天" },
          ],
        },
        // Invalid decision with < 2 options should be skipped cleanly.
        {
          question: "只有一个选项",
          options: [{ label: "A" }],
        },
      ],
    },
  });

  assert.equal(questions.length, 3);
  assert.equal(questions[0]!.header, "存储方案");
  assert.equal(questions[0]!.context, "吞吐不高，但需要死信重放。");
  assert.equal(questions[0]!.multiSelect, false);
  // Only the first recommended option keeps recommended: true.
  assert.equal(questions[0]!.options[0]!.recommended, true);
  assert.equal(questions[0]!.options[1]!.recommended, undefined);

  assert.equal(questions[1]!.context, undefined);
  assert.equal(questions[1]!.multiSelect, true);
  assert.equal(questions[1]!.options.length, 3);

  assert.equal(questions[2]!.kind, "approval");
  assert.equal(questions[2]!.facts?.length, 2);
});

test("AttentionStore tracks open ask_user questions and clears once owner replies or answers", () => {
  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  const questions = normalizeAskQuestions("tc-1", [
    {
      header: "样式",
      question: "默认展开还是折叠？",
      options: [{ label: "默认折叠", recommended: true }, { label: "默认展开" }],
    },
  ])!;
  attn.open({ id: "tc-1", conversationId: "c1", kind: "question", payload: { callId: "tc-1", questions } });

  // Open once ask_user writes to AttentionStore.
  const open = attn.openItems("c1");
  assert.equal(open.length, 1);
  assert.equal(open[0]?.kind, "question");
  assert.equal(open[0]?.kind === "question" ? open[0].payload.callId : "", "tc-1");
  assert.equal(open[0]?.kind === "question" ? open[0].payload.questions.length : 0, 1);
  assert.equal(open[0]?.kind === "question" ? open[0].payload.questions[0]?.options[0]?.recommended : false, true);

  // Superseded once any owner chat message is accepted.
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-owner", origin: "owner", intent: "chat" });
  assert.equal(attn.openItems("c1").length, 0);

  // Re-opening and answering via structured answer resolves as "answered".
  attn.open({ id: "tc-1b", conversationId: "c1", kind: "question", payload: { callId: "tc-1b", questions } });
  const claimed = attn.claimForAnswer("c1", "tc-1b", "k-ans");
  assert.equal(claimed.ok, true);
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-ans", origin: "owner", intent: "answer", request: "tc-1b" });
  assert.equal(attn.openItems("c1").length, 0);
  assert.equal(attn.get("tc-1b")?.resolution, "answered");

  // Invalid ask_user parameters normalize to empty array (never written).
  assert.deepEqual(normalizeAskQuestions("tc-bad", [{ question: "only one", options: [{ label: "A" }] }]), []);
});

test("buildAnswerItems and server formatAnswerForModel handle single, multi-select, custom text, approval, and skip", () => {
  const questions = extractAskQuestionsFromCall({
    id: "tc-2",
    name: "ask_user",
    arguments: {
      questions: [
        {
          header: "通知范围",
          question: "哪些端需要提醒？",
          multiSelect: true,
          options: [{ label: "MacBook" }, { label: "iPhone" }, { label: "iPad" }],
        },
        {
          header: "发布",
          question: "立即重启服务？",
          kind: "approval",
        },
      ],
    },
  });
  const labels = { approve: "同意", decline: "拒绝", skip: "跳过", join: "、" };
  assert.equal(describeDecisionAnswer(questions[0]!, { options: ["opt-0", "opt-1"], text: "仅工作日" }, labels), "MacBook、iPhone、仅工作日");
  assert.equal(describeDecisionAnswer(questions[1]!, "approve", labels), "同意");
  assert.equal(describeDecisionAnswer(questions[1]!, "skip", labels), "跳过");
  // The joiner and the words are the interface language's (its locale file), so a new language needs no code.
  const en = { approve: "Approve", decline: "Decline", skip: "Skip", join: ", " };
  assert.equal(describeDecisionAnswer(questions[0]!, { options: ["opt-0", "opt-1"] }, en), "MacBook, iPhone");
  assert.equal(describeDecisionAnswer(questions[1]!, "skip", en), "Skip");
  const other = { approve: "Godkänn", decline: "Avböj", skip: "Hoppa över", join: " · " };
  assert.equal(describeDecisionAnswer(questions[0]!, { options: ["opt-0", "opt-1"], text: "bara vardagar" }, other), "MacBook · iPhone · bara vardagar");
  assert.equal(describeDecisionAnswer(questions[1]!, "skip", other), "Hoppa över");
  const enItems = buildAnswerItems([{ question: questions[1]!, answer: "approve" }], en);
  assert.match(formatAnswerForModel(enItems, undefined, "en"), /^Replied: /);

  const items = buildAnswerItems(
    [
      { question: questions[0]!, answer: { options: ["opt-0", "opt-1"] } },
      { question: questions[1]!, answer: "approve" },
    ],
    labels,
  );
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { header: "通知范围", question: "哪些端需要提醒？", answer: "MacBook、iPhone", skipped: false });
  assert.deepEqual(items[1], { header: "发布", question: "立即重启服务？", answer: "同意", skipped: false });

  const formatted = formatAnswerForModel(items, "今晚发版", "zh-CN");
  assert.match(formatted, /通知范围/);
  assert.match(formatted, /MacBook、iPhone/);
  assert.match(formatted, /同意/);
  assert.match(formatted, /今晚发版/);
  assert.doesNotMatch(formatted, /<!--gooko:answers/);

  // Custom answers containing `-->` stay literal without HTML comment escaping hacks.
  const arrowItems = buildAnswerItems([{ question: questions[0]!, answer: { text: "A --> B" } }], labels);
  assert.equal(arrowItems.length, 1);
  assert.equal(arrowItems[0]!.answer, "A --> B");
  assert.match(formatAnswerForModel(arrowItems, undefined, "zh-CN"), /A --> B/);

  // Skipped answers carry `skipped: true`; explicit `skipped: false` prevents misclassifying a genuine "Skip" choice.
  const skippedItems = buildAnswerItems([{ question: questions[0]!, answer: "skip" }], { ...labels, skip: "已跳过" });
  assert.equal(skippedItems.length, 1);
  assert.equal(skippedItems[0]!.skipped, true);
  assert.equal(isSkippedAnswer(skippedItems[0]!), true);
  const literalSkip = buildAnswerItems([{ question: questions[0]!, answer: { text: "Skip" } }], labels);
  assert.equal(literalSkip[0]!.skipped, false);
  assert.equal(isSkippedAnswer(literalSkip[0]!), false);
  assert.equal(isSkippedAnswer({ answer: "已跳过", skipped: true }), true);
  assert.equal(isSkippedAnswer({ answer: "Skip", skipped: true }), true);
  assert.equal(isSkippedAnswer({ answer: "MacBook" }), false);
});

test("AttentionStore.questionSummaries and shouldWakeMainForSession coordinate batched wake-ups and ask_user urgency", () => {
  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  const questions = normalizeAskQuestions("call-1", [
    { header: "数据库", question: "用 SQLite 还是 Postgres？", options: [{ label: "SQLite" }, { label: "Postgres" }] },
    { question: "需要保留旧表吗？", kind: "approval" },
  ])!;
  attn.open({ id: "call-1", conversationId: "c1", kind: "question", payload: { callId: "call-1", questions } });

  assert.deepEqual(attn.questionSummaries("c1"), ["数据库：用 SQLite 还是 Postgres？", "需要保留旧表吗？"]);
  assert.deepEqual(attn.questionSummaries("other"), []);
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-u1", origin: "owner", intent: "chat" });
  assert.deepEqual(attn.questionSummaries("c1"), []);
  assert.equal(attn.hasOpen("c1"), false);

  assert.equal(shouldWakeMainForSession({ followUp: false, urgent: true, hasOtherActiveFollowUp: false }), false);
  assert.equal(shouldWakeMainForSession({ followUp: true, urgent: false, hasOtherActiveFollowUp: true }), false);
  assert.equal(shouldWakeMainForSession({ followUp: true, urgent: false, hasOtherActiveFollowUp: false }), true);
  assert.equal(shouldWakeMainForSession({ followUp: true, urgent: true, hasOtherActiveFollowUp: true }), true);
});

test("a session that failed to start reports to its assistant only when the assistant made it or follows it", async () => {
  const { reportsToOwner } = await import("../src/gooko/helpers.ts");
  assert.equal(reportsToOwner({ origin: "owner", followUp: false }), false);
  assert.equal(reportsToOwner({ origin: "owner", followUp: true }), true);
  assert.equal(reportsToOwner({ origin: "gooko", followUp: false }), true);
});

test("a request_update attention item formats into one approval card carrying the server's request id", () => {
  const labels = {
    header: "服务端更新",
    question: "更新 Gooko 服务端？",
    current: "当前",
    target: "目标",
    commitsLabel: "改动",
    commits: (n: number) => `${n} 个提交`,
  };
  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  const card = {
    request: "req-1",
    from: "a".repeat(40),
    to: "b".repeat(40),
    source: "origin/main",
    behind: 3,
    subject: "feat: newest",
  };
  attn.open({ id: "req-1", conversationId: "c1", kind: "update", payload: card });

  const item = attn.openItems("c1")[0];
  assert.equal(item?.kind, "update");
  assert.equal(item?.id, "req-1");
  const pending = item?.kind === "update" ? formatUpdateDecisionCard(item.id, item.payload, labels) : undefined;
  assert.equal(pending?.updateRequest, "req-1");
  assert.equal(pending?.questions.length, 1);
  assert.equal(pending?.questions[0]?.kind, "approval");
  assert.deepEqual(pending?.questions[0]?.facts, [
    { label: "当前", value: "aaaaaaaaa" },
    { label: "目标", value: "bbbbbbbbb (origin/main)" },
    { label: "改动", value: "3 个提交 · feat: newest" },
  ]);

  // Background system wakes never clear the update card; owner reply or decline does.
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-job", origin: "system", intent: "job" });
  assert.equal(attn.openItems("c1").length, 1);
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-owner", origin: "owner", intent: "chat" });
  assert.equal(attn.openItems("c1").length, 0);
  assert.equal(attn.get("req-1")?.resolution, "superseded");
  assert.equal(attn.findOpenUpdate("req-1"), undefined);
});

test("an answer is read back from the front: titles with a joiner and free text stay whole", () => {
  const options = [{ title: "Yes, merge it" }, { title: "Yes" }, { title: "选项A" }];
  assert.deepEqual(readAnswer("Yes, merge it", options), { picked: ["Yes, merge it"], rest: "" });
  assert.deepEqual(readAnswer("选项A、我想要 x, y", options), { picked: ["选项A"], rest: "我想要 x, y" });
  assert.deepEqual(readAnswer("Yes, merge it, Yes", options), { picked: ["Yes, merge it", "Yes"], rest: "" });
  assert.deepEqual(readAnswer("just text, really", options), { picked: [], rest: "just text, really" });
  // Written with another language's joiner: read back with it, and with the two joiners answers were ever written with.
  assert.deepEqual(readAnswer("Yes · 选项A · free text", options, " · "), { picked: ["Yes", "选项A"], rest: "free text" });
  assert.deepEqual(readAnswer("选项A、Yes", options, " · "), { picked: ["选项A", "Yes"], rest: "" });
});

test("pending ask_user survives system wakes and unheld peer messages, but clears on owner replies and handovers", () => {
  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  const questions = normalizeAskQuestions("tc-src-1", [
    {
      header: "检查范围",
      question: "检查范围怎么补？",
      options: [{ label: "只补核心", recommended: true }, { label: "全量补齐" }],
    },
  ])!;
  attn.open({ id: "tc-src-1", conversationId: "c1", kind: "question", payload: { callId: "tc-src-1", questions } });

  // Background system wakes (job, pr_follow, notes_wake, secret_resume) never collapse the pending card.
  for (const intent of ["job", "pr_follow", "notes_wake", "secret_resume"] as const) {
    applyInputToAttention(attn, { conversationId: "c1", commandKey: `k-${intent}`, origin: "system", intent });
    assert.equal(attn.openItems("c1")[0]?.id, "tc-src-1");
    assert.deepEqual(attn.questionSummaries("c1"), ["检查范围：检查范围怎么补？"]);
  }

  // Unheld peer message cannot supersede the question (Invariant #4).
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-peer-unheld", origin: "assistant:peer-1", intent: "peer" });
  assert.equal(attn.openItems("c1")[0]?.id, "tc-src-1");
  assert.deepEqual(attn.questionSummaries("c1"), ["检查范围：检查范围怎么补？"]);

  // Real owner reply immediately clears the pending card.
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-owner", origin: "owner", intent: "chat" });
  assert.equal(attn.openItems("c1").length, 0);
  assert.deepEqual(attn.questionSummaries("c1"), []);

  // Owner-initiated task handover (intent: "handover") MUST clear stale ask_user cards.
  attn.open({ id: "tc-src-2", conversationId: "c1", kind: "question", payload: { callId: "tc-src-2", questions } });
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-ho", origin: "owner", intent: "handover" });
  assert.equal(attn.openItems("c1").length, 0);
  assert.deepEqual(attn.questionSummaries("c1"), []);

  // A newer question supersedes the older one atomically (D5).
  attn.open({ id: "tc-src-3", conversationId: "c1", kind: "question", payload: { callId: "tc-src-3", questions } });
  attn.open({ id: "tc-src-4", conversationId: "c1", kind: "question", payload: { callId: "tc-src-4", questions } });
  assert.deepEqual(
    attn.openItems("c1").map((item) => item.id),
    ["tc-src-4"],
  );
  assert.equal(attn.get("tc-src-3")?.resolution, "superseded");
});

test("AttentionStore broadcasts dock changes once per transition and fires onUnblocked only when last item clears", () => {
  const changes: string[] = [];
  const unblocked: Array<{ id: string; reason: string }> = [];

  const attn = new AttentionStore(new MemoryAttentionBackend(), { scheduleTimer: false });
  attn.setCallbacks({
    onChanged: (id) => changes.push(id),
    onUnblocked: (id, reason) => unblocked.push({ id, reason }),
  });

  assert.equal(attn.hasOpen("c1"), false);
  assert.equal(changes.length, 0);

  const questions = normalizeAskQuestions("pd-1", [
    { header: "Deploy", question: "Ship now?", options: [{ label: "Yes", recommended: true }, { label: "Later" }] },
  ])!;
  attn.open({ id: "pd-1", conversationId: "c1", kind: "question", payload: { callId: "pd-1", questions } });
  assert.equal(attn.hasOpen("c1"), true);
  assert.deepEqual(attn.questionSummaries("c1"), ["Deploy：Ship now?"]);
  assert.equal(changes.length, 1);

  // Resolving an already-resolved or unknown id is a no-op (no duplicate broadcast or unblock).
  assert.equal(attn.resolve("nonexistent", "cancelled", "test"), undefined);
  assert.equal(changes.length, 1);
  assert.equal(unblocked.length, 0);

  // Owner reply clears the decision, broadcasts once, and fires onUnblocked once.
  applyInputToAttention(attn, { conversationId: "c1", commandKey: "k-owner", origin: "owner", intent: "chat" });
  assert.equal(attn.hasOpen("c1"), false);
  assert.equal(changes.length, 2);
  assert.deepEqual(unblocked, [{ id: "c1", reason: "superseded" }]);

  // Retiring a conversation clears all open items cleanly in one broadcast.
  attn.open({ id: "pd-2", conversationId: "c1", kind: "question", payload: { callId: "pd-2", questions } });
  const beforeRetire = changes.length;
  attn.resolveConversation("c1", "retired", "archive");
  assert.equal(attn.hasOpen("c1"), false);
  assert.equal(changes.length, beforeRetire + 1);
  assert.equal(attn.get("pd-2")?.resolution, "retired");
  assert.equal(attn.get("pd-2")?.resolvedBy, "archive");
  assert.deepEqual(attn.openItems("c1"), []);
  assert.deepEqual(attn.openKinds("c1"), []);
});
