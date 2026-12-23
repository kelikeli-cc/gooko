import assert from "node:assert/strict";
import test from "node:test";
import { bareGithubPr, decodeMarkdownUrl, prRepoLabel, prTone } from "../apps/desktop/src/format.ts";
import { firstSentence, plainPreview } from "../src/shared/plain-preview.ts";

test("plainPreview unwraps markdown links, images, and inline formatting", () => {
  assert.equal(plainPreview("PR [#12345](https://github.com/org/repo/pull/12345) 已经处理到只差人工审批"), "PR #12345 已经处理到只差人工审批");
  assert.equal(
    plainPreview("查看 [**#12345**](https://example.com/pr/1) 与 [`fix`](https://example.com/c) 和 ![预览图](https://example.com/a.png)"),
    "查看 #12345 与 fix 和 预览图",
  );
  assert.equal(plainPreview("## 标题\n- 第一项 ~~旧~~"), "标题 第一项 旧");
});

test("plainPreview cleans up partial markdown links truncated by older stored previews", () => {
  assert.equal(plainPreview("PR [#12345](https://github.com/org/repo/pull/12345"), "PR #12345");
  assert.equal(plainPreview("附图 ![桌面原图](https://example.com/very-long-url"), "附图 桌面原图");
  assert.equal(plainPreview("见 [Tree](https://en.wikipedia.org/wiki/Tree_(data_structure)) 和 `__init__`"), "见 Tree 和 __init__");
  assert.equal(plainPreview("见 [Tree](https://en.wikipedia.org/wiki/Tree_(data_structure)_trunc"), "见 Tree");
  assert.equal(plainPreview("[![](https://a.com/badge.png)](https://a.com) 完成"), "完成");
  assert.equal(plainPreview("改完了。\n- **SOUL.md**：新加规则\n```ts\nconst a = 1;\n```"), "改完了。 SOUL.md：新加规则");
  assert.equal(plainPreview("已提交。\n```diff\n+unclosed fence when truncated"), "已提交。");
});

test("prTone maps a PR to one status color: lifecycle first, then checks, then draft", () => {
  assert.equal(prTone({ state: "OPEN", draft: false }), "open");
  assert.equal(prTone({ state: "OPEN", draft: false, checks: "pass" }), "open");
  assert.equal(prTone({ state: "OPEN", draft: true }), "draft");
  assert.equal(prTone({ state: "OPEN", draft: true, checks: "fail" }), "failed");
  assert.equal(prTone({ state: "OPEN", draft: false, checks: "pending" }), "pending");
  assert.equal(prTone({ state: "CLOSED", draft: false, checks: "fail" }), "closed");
  assert.equal(prTone({ state: "merged", draft: false, checks: "pending" }), "merged");
});

test("prRepoLabel names the repository of a PR URL", () => {
  assert.equal(prRepoLabel({ url: "https://github.com/org/repo/pull/12", number: 12 }), "repo#12");
  assert.equal(prRepoLabel({ url: "not a url", number: 7 }), "#7");
});

test("a bare GitHub PR link becomes repo#number; a link with its own words stays", () => {
  const url = "https://github.com/acme/app/pull/3";
  assert.deepEqual(bareGithubPr(url, url), { url, number: 3, label: "app#3" });
  assert.deepEqual(bareGithubPr(`${url}/files`, `${url}/files`)?.label, "app#3");
  assert.equal(bareGithubPr(url, "the PR"), undefined);
  assert.equal(bareGithubPr("https://github.com/acme/app/issues/3", "https://github.com/acme/app/issues/3"), undefined);
});

test("decodeMarkdownUrl restores a host path the Markdown renderer percent-encoded", () => {
  const path = "/Users/me/.gooko/sessions/main_u1/tmp/Acme-API-Key-迁移到公司账号 v2.pdf";
  assert.equal(decodeMarkdownUrl(encodeURI(path)), path);
  assert.equal(decodeMarkdownUrl(path), path);
  assert.equal(decodeMarkdownUrl("/tmp/100%.txt"), "/tmp/100%.txt");
});

test("the first sentence of a text is one plain line: the opened text draws its Markdown, the line does not", () => {
  assert.equal(firstSentence("\n- 改了 **preferences.md** 和 [money.md](/m.md)。\n- 下次在周日"), "改了 preferences.md 和 money.md");
  assert.equal(firstSentence("x".repeat(80)).length, 64);
});
