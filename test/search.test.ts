import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildFtsQuery, buildSnippet, extractSearchArtifacts, foldWidth } from "../src/search.ts";
import { TEST_MAIN, TEST_USER, testStore } from "./helpers.ts";

function makeMessage(id: string, role: "user" | "assistant", text: string, ts = "2026-11-28T08:00:00.000Z") {
  return {
    id,
    type: "message",
    timestamp: ts,
    message: { role, content: [{ type: "text", text }] },
  };
}

describe("SearchIndex (FTS5 + structured entities + conversations.history.getAround)", () => {
  it("extracts links (with Markdown anchor text), PRs, JIRA/Linear tickets, and attachments while filtering noisy tech IDs", () => {
    const entry = makeMessage(
      "e1",
      "assistant",
      [
        "推荐 [季度路线图](https://acme.feishu.cn/wiki/AbCdEf123) 和 [Figma 稿](https://www.figma.com/design/abc/Spec)。",
        "关联 PR: https://github.com/acme/webapp/pull/42 和单号 ENG-1234，不要误抓 UTF-8 / SHA-256 / HTTP-2 / IOS-26。",
        "Jira 链接: [修复登录](https://acme.atlassian.net/browse/OPS-99)",
      ].join("\n"),
    );
    const { docs, entities } = extractSearchArtifacts(entry);
    assert.equal(docs.length, 1);
    assert.equal(docs[0]!.docKind, "assistant");

    const feishu = entities.find((e) => e.kind === "link" && e.iconKind === "feishu");
    assert.ok(feishu);
    assert.equal(feishu.title, "季度路线图");
    assert.equal(feishu.subtitle, "acme.feishu.cn");

    const pr = entities.find((e) => e.kind === "pr");
    assert.ok(pr);
    assert.equal(pr.key, "acme/webapp#42");
    assert.equal(pr.meta?.prNumber, 42);

    const eng = entities.find((e) => e.kind === "ticket" && e.key === "ENG-1234");
    assert.ok(eng);
    const ops = entities.find((e) => e.kind === "ticket" && e.key === "OPS-99");
    assert.ok(ops);
    assert.equal(ops.url, "https://acme.atlassian.net/browse/OPS-99");

    assert.equal(
      entities.some((e) => e.kind === "ticket" && /^(UTF|SHA|HTTP|IOS)-/.test(e.key)),
      false,
    );
  });

  it("indexes 1/2/3+ char Chinese, English prefixes, PRs, JIRA, archived sessions, and skips background runs", () => {
    const store = testStore(":memory:");
    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: "/tmp/main", title: "Gooko" });
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: "sess-1",
      kind: "session",
      cwd: "/tmp/repo",
      title: "修复登录态",
      project: "alpha",
      branch: "fix/auth-eng-1234",
    });
    store.upsertConversation({
      userId: TEST_USER,
      ownerConversation: TEST_MAIN,
      id: "sess-arch",
      kind: "session",
      cwd: "/tmp/repo",
      title: "历史归档重构",
      project: "alpha",
      branch: "refactor/old",
    });
    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "run-1", kind: "run", cwd: "/tmp/main", title: "后台定时检查" });

    store.appendEntries("main", [
      makeMessage("m1", "user", "帮我在飞书上找一下季度规划", "2026-11-28T07:00:00.000Z"),
      makeMessage("m2", "assistant", "整理好了 [季度路线图](https://acme.feishu.cn/wiki/AbCdEf123)，版本 8.8。", "2026-11-28T07:01:00.000Z"),
    ]);
    store.appendEntries("sess-1", [
      makeMessage("s1", "user", "跟进 ENG-1234，把 PR https://github.com/acme/app/pull/42 合并一下", "2026-11-28T07:10:00.000Z"),
      {
        id: "s2",
        type: "message",
        timestamp: "2026-11-28T07:11:00.000Z",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "c1", name: "edit", arguments: { path: "/tmp/repo/src/auth.ts" } },
            { type: "text", text: "已修改认证逻辑并推送分支。" },
          ],
        },
      } as { id: string },
      {
        id: "s3",
        type: "message",
        timestamp: "2026-11-28T07:12:00.000Z",
        message: {
          role: "toolResult",
          toolCallId: "c1",
          content: [{ type: "text", text: "NOISY_STDOUT_TOKEN_SHOULD_NOT_BE_INDEXED" }],
        },
      } as { id: string },
    ]);
    store.appendEntries("sess-arch", [makeMessage("a1", "user", "归档会话里的特殊暗号：蓝鲸计划", "2026-11-20T07:00:00.000Z")]);
    store.archiveConversation("sess-arch");
    store.appendEntries("run-1", [makeMessage("r1", "assistant", "定时任务里的飞书日志不应出现在搜索结果里")]);

    // 2-char Chinese query
    const res2 = store.search({ query: "飞书" });
    assert.ok(res2.messages.some((m) => m.conversationId === "main" && m.seq === 1));
    assert.equal(
      res2.messages.some((m) => m.conversationId === "run-1"),
      false,
    );
    assert.ok(res2.entities.some((e) => e.kind === "link" && e.iconKind === "feishu"));

    // 1-char Chinese query
    const res1 = store.search({ query: "飞" });
    assert.ok(res1.messages.some((m) => m.conversationId === "main"));

    // 5-char Chinese phrase with highlights
    const resPhrase = store.search({ query: "季度路线图" });
    assert.equal(resPhrase.messages.length, 1);
    assert.ok(resPhrase.messages[0]!.highlights.length >= 1);
    const [hStart, hEnd] = resPhrase.messages[0]!.highlights[0]!;
    assert.equal(resPhrase.messages[0]!.snippet.slice(hStart, hEnd), "季度路线图");

    // JIRA ticket search
    const resJira = store.search({ query: "ENG-1234" });
    assert.ok(resJira.entities.some((e) => e.kind === "ticket" && e.key === "ENG-1234"));
    assert.ok(resJira.conversations.some((c) => c.id === "sess-1"));

    // PR search (both pasted URL and session PR fact)
    store.upsertConversationPrEntity("sess-1", {
      number: 88,
      url: "https://github.com/acme/app/pull/88",
      title: "Fix OAuth refresh",
      state: "OPEN",
      draft: false,
    });
    const resPr = store.search({ query: "#88" });
    assert.ok(resPr.entities.some((e) => e.kind === "pr" && e.prNumber === 88 && e.title.includes("Fix OAuth refresh")));

    // The hit shows what the session's row shows: its checks failed since the title was stored.
    const live = { number: 88, url: "https://github.com/acme/app/pull/88", state: "OPEN", draft: false, checks: "fail", tone: "failed" } as const;
    const tones = (found: typeof resPr) => found.entities.filter((e) => e.prNumber === 88).map((e) => e.prTone);
    assert.deepEqual(tones(resPr), ["open"]);
    assert.deepEqual(tones(store.search({ query: "#88" }, (id) => (id === "sess-1" ? live : undefined))), ["failed"]);

    // Tool file path indexed via tool_meta, while noisy toolResult stdout is excluded
    const resFile = store.search({ query: "auth.ts" });
    assert.ok(resFile.entities.some((e) => e.kind === "file" && e.title === "auth.ts"));
    // A term inside a word is found beside words it starts: "app" begins a word of #88's URL and sits inside "webapp".
    store.upsertConversationPrEntity("sess-1", {
      number: 89,
      url: "https://github.com/acme/site/pull/89",
      title: "Refactor the webapp shell",
      state: "OPEN",
      draft: false,
    });
    const resInside = store.search({ query: "app", kinds: ["pr"] });
    assert.ok(resInside.entities.some((e) => e.prNumber === 88));
    assert.ok(resInside.entities.some((e) => e.prNumber === 89));
    const resNoise = store.search({ query: "NOISY_STDOUT_TOKEN_SHOULD_NOT_BE_INDEXED" });
    assert.equal(resNoise.messages.length, 0);

    // Archived session included by default with archived flag
    const resArchived = store.search({ query: "蓝鲸计划" });
    assert.equal(resArchived.messages.length, 1);
    assert.equal(resArchived.messages[0]!.archived, true);
    const resNoArchived = store.search({ query: "蓝鲸计划", includeArchived: false });
    assert.equal(resNoArchived.messages.length, 0);

    // Empty query browse mode for links / PRs
    const browseLinks = store.search({ query: "", kinds: ["link", "pr"] });
    assert.ok(browseLinks.entities.length >= 2);
  });

  it("supports conversation-scoped search with totalMessages and entriesAround anchor windows", () => {
    const store = testStore(":memory:");
    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: "/tmp/main", title: "Gooko" });
    const entries = Array.from({ length: 60 }, (_, i) =>
      makeMessage(`e${i + 1}`, i % 2 === 0 ? "user" : "assistant", i % 10 === 0 ? `第 ${i + 1} 条包含关键词 火星计划` : `普通历史消息第 ${i + 1} 条`),
    );
    store.appendEntries("main", entries);

    const inConv = store.search({ query: "火星计划", scope: "conversation", conversationId: "main", limit: 20 });
    assert.equal(inConv.totalMessages, 6);
    assert.deepEqual(
      inConv.messages.map((m) => m.seq),
      [51, 41, 31, 21, 11, 1],
    );

    const around = store.entriesAround("main", 21, 5, 5);
    assert.equal(around.hasOlder, true);
    assert.equal(around.hasNewer, true);
    assert.equal(around.entries[0]!.seq, 16);
    assert.equal(around.entries[around.entries.length - 1]!.seq, 26);
    assert.equal(around.entries.length, 11);
  });

  it("builds merged highlight spans centered around the first match", () => {
    const longText = `${"这是一段很长的前置铺垫内容，".repeat(8)}重点在这里：季度路线图已经更新${"后面的补充说明文字，".repeat(8)}`;
    const { snippet, highlights } = buildSnippet(longText, ["季度路线图"], 60);
    assert.ok(snippet.startsWith("…"));
    assert.ok(snippet.endsWith("…"));
    assert.equal(highlights.length, 1);
    const [s, e] = highlights[0]!;
    assert.equal(snippet.slice(s, e), "季度路线图");
  });

  it("handles CJK-adjacent ASCII/numbers, emoji, Markdown cleaning, surrogate-safe snippets, and İ case-folding", () => {
    const store = testStore(":memory:");
    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: "/tmp/main", title: "Gooko" });
    store.appendEntries("main", [
      makeMessage(
        "cjk1",
        "assistant",
        [
          "### 总结",
          "| 项目 | 状态 |",
          "| --- | --- |",
          "| 帮我修复OAuth登录问题 | **完成** |",
          "参考 [文档标题](https://docs.google.com/spreadsheets/d/123) 和 `ERR-500` 代码常量：",
          "```ts",
          "const CODE = 'COL-12';",
          "```",
          "🎉 庆功 café",
        ].join("\n"),
      ),
    ]);

    // CJK directly adjacent to ASCII without spaces
    const oauth = store.search({ query: "OAuth" });
    assert.equal(oauth.messages.length, 1);
    // Clean Markdown snippet: no raw URL, no table separator, no bold asterisks
    assert.equal(oauth.messages[0]!.snippet.includes("https://docs.google.com"), false);
    assert.equal(oauth.messages[0]!.snippet.includes("**"), false);
    assert.equal(oauth.messages[0]!.snippet.includes("| --- |"), false);

    // Space-separated 1-char CJK and mixed ASCII + 1-char CJK
    assert.equal(store.search({ query: "修 复" }).messages.length, 1);
    assert.equal(store.search({ query: "OAuth 登" }).messages.length, 1);

    // Diacritic-insensitive ASCII query & emoji query
    assert.equal(store.search({ query: "cafe" }).messages.length, 1);
    assert.equal(store.search({ query: "🎉" }).messages.length, 1);

    // Chinese alias for Google Sheets -> spreadsheet icon_kind
    const sheets = store.search({ query: "表格", kinds: ["link"] });
    assert.ok(sheets.entities.some((e) => e.iconKind === "spreadsheet"));

    // Inline code and fenced code constants must not create bogus JIRA tickets
    const tickets = store.search({ query: "", kinds: ["ticket"] });
    assert.equal(
      tickets.entities.some((e) => e.key === "ERR-500" || e.key === "COL-12"),
      false,
    );

    // UTF-16 surrogate pair safety + İ case-folding offset accuracy
    const emojiText = `${"🎉".repeat(40)}关键目标${"🚀".repeat(40)}`;
    const { snippet: emojiSnippet } = buildSnippet(emojiText, ["关键目标"], 31);
    assert.equal(emojiSnippet.isWellFormed(), true);

    // Paragraphs run together without a gap after Chinese punctuation, and the marks still sit on the words.
    const lines = buildSnippet("改好了。\n\n下一步 deploy。\n（周六）", ["deploy"]);
    assert.equal(lines.snippet, "改好了。下一步 deploy。（周六）");
    assert.deepEqual(
      lines.highlights.map(([from, to]) => lines.snippet.slice(from, to)),
      ["deploy"],
    );
    const dotted = buildSnippet("İSTANBUL hello world", ["hello"], 80);
    assert.equal(dotted.highlights.length, 1);
    const [ds, de] = dotted.highlights[0]!;
    assert.equal(dotted.snippet.slice(ds, de), "hello");
  });

  it("checks CJK words piece by piece, folds full-width letters and digits, and keeps punctuation-only searches literal", () => {
    assert.deepEqual(buildFtsQuery("修复OAuth登录").verifyTerms, ["修复", "oauth", "登录"]);
    assert.deepEqual(buildFtsQuery("证书，续费").verifyTerms, ["证书", "续费"]);
    assert.deepEqual(buildFtsQuery("证书/续费 配额:50 「评分」8.8").verifyTerms, ["证书", "续费", "配额", "50", "评分", "8.8"]);
    assert.deepEqual(buildFtsQuery("c++ ，").verifyTerms, ["c++", "，"], "words without CJK as typed");
    assert.deepEqual(buildFtsQuery("ＡＰＩ ２０２７").clauses, ['"API"*', '"2027"*']);
    assert.equal(foldWidth("ＡＰＩ，２０２７"), "API，2027");

    const store = testStore(":memory:");
    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "main", kind: "main", cwd: "/tmp/main", title: "Gooko" });
    store.appendEntries("main", [
      makeMessage("w1", "assistant", "已经修复 OAuth 登录，证书和续费都办好了"),
      makeMessage("w2", "assistant", "ＡＰＩ 额度到 ２０２７ 年"),
      makeMessage("w3", "assistant", "单独一个「引号」"),
    ]);
    assert.equal(store.search({ query: "修复OAuth登录" }).messages.length, 1);
    assert.equal(store.search({ query: "证书，续费" }).messages.length, 1);
    const api = store.search({ query: "api 2027" }).messages;
    assert.equal(api.length, 1);
    const [hs, he] = api[0]!.highlights[0]!;
    assert.equal(api[0]!.snippet.slice(hs, he), "ＡＰＩ", "highlighted where the full-width word is");
    assert.equal(store.search({ query: "ＡＰＩ" }).messages.length, 1);
    assert.equal(store.search({ query: "「" }).messages.length, 1, "a punctuation mark alone, found as written");
    assert.equal(store.search({ query: "，" }).messages.length, 1);
  });

  it("rebuilds contentless FTS5 cleanly on schema version upgrade while preserving session-pr entities", async () => {
    const store = testStore(":memory:");
    store.upsertConversation({ userId: TEST_USER, ownerConversation: TEST_MAIN, id: "sess-1", kind: "session", cwd: "/tmp/repo", title: "Auth" });
    store.appendEntries("sess-1", [makeMessage("e1", "user", "修复OAuth登录问题")]);
    store.upsertConversationPrEntity("sess-1", {
      number: 77,
      url: "https://github.com/acme/app/pull/77",
      title: "OAuth PR",
      state: "OPEN",
      draft: false,
    });
    // Simulate an older schema version stored in kv before restart.
    store.kvSet("search_index_version", "1");
    store.startSearchBackfill();
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(store.search({ query: "OAuth" }).messages.length, 1);
    assert.ok(store.search({ query: "#77", kinds: ["pr"] }).entities.some((e) => e.prNumber === 77));
  });
});
