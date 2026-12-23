import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import PREVIEW from "../src/shared/file-preview.json" with { type: "json" };
import RULES from "../src/shared/link-icons.json" with { type: "json" };
import { asLinkIconKind, resolveFileIconKind, resolveLinkIconKind } from "../src/shared/link-icons.ts";

describe("resolveLinkIconKind", () => {
  it("recognizes major engineering and collaboration platforms", () => {
    assert.equal(resolveLinkIconKind("https://github.com/org/repo/blob/main/src/index.ts#L12"), "github");
    assert.equal(resolveLinkIconKind("https://gist.github.com/user/123456"), "github");
    assert.equal(resolveLinkIconKind("https://gitlab.com/group/project/-/merge_requests/9"), "gitlab");
    assert.equal(resolveLinkIconKind("https://gitlab.internal.example/team/repo"), "gitlab");
    assert.equal(resolveLinkIconKind("https://acme.atlassian.net/browse/ENG-1234"), "jira");
    assert.equal(resolveLinkIconKind("https://jira.example.com/browse/OPS-42"), "jira");
    assert.equal(resolveLinkIconKind("https://tracker.example.com/browse/PROJ-99"), "jira");
    assert.equal(resolveLinkIconKind("https://acme.atlassian.net/wiki/spaces/ENG/pages/12345"), "confluence");
    assert.equal(resolveLinkIconKind("https://confluence.example.com/display/DOC/Home"), "confluence");
    assert.equal(resolveLinkIconKind("https://wiki.example.com/wiki/spaces/TEAM/overview"), "confluence");
    assert.equal(resolveLinkIconKind("https://linear.app/team/issue/ENG-42"), "linear");
    assert.equal(resolveLinkIconKind("https://www.figma.com/design/abc/Spec"), "figma");
    assert.equal(resolveLinkIconKind("https://www.notion.so/Workspace-123"), "notion");
    assert.equal(resolveLinkIconKind("https://team.notion.site/Public-Doc"), "notion");
    assert.equal(resolveLinkIconKind("https://team.slack.com/archives/C123/p456"), "slack");
    assert.equal(resolveLinkIconKind("https://discord.gg/abcdef"), "discord");
    assert.equal(resolveLinkIconKind("https://youtu.be/dQw4w9WgXcQ"), "youtube");
    assert.equal(resolveLinkIconKind("https://x.com/user/status/123"), "x");
    assert.equal(resolveLinkIconKind("https://vercel.com/team/project"), "vercel");
    assert.equal(resolveLinkIconKind("https://dashboard.stripe.com/payments/pi_123"), "stripe");
    assert.equal(resolveLinkIconKind("https://supabase.com/dashboard/project/abc"), "supabase");
    assert.equal(resolveLinkIconKind("https://my-app.vercel.app/"), "vercel");
    assert.equal(resolveLinkIconKind("https://www.dropbox.com/s/abc/report.txt"), "dropbox");
  });

  it("distinguishes Google Workspace and Feishu/Lark document subtypes", () => {
    assert.equal(resolveLinkIconKind("https://docs.google.com/spreadsheets/d/123/edit"), "spreadsheet");
    assert.equal(resolveLinkIconKind("https://docs.google.com/document/d/123/edit"), "document");
    assert.equal(resolveLinkIconKind("https://docs.google.com/presentation/d/123/edit"), "slides");
    assert.equal(resolveLinkIconKind("https://drive.google.com/file/d/123/view"), "googleDrive");
    assert.equal(resolveLinkIconKind("https://mail.google.com/mail/u/0/#inbox"), "gmail");
    assert.equal(resolveLinkIconKind("https://team.feishu.cn/sheets/shtcn123"), "spreadsheet");
    assert.equal(resolveLinkIconKind("https://team.feishu.cn/docx/doxcn123"), "document");
    assert.equal(resolveLinkIconKind("https://team.feishu.cn/slides/sldcn123"), "slides");
    assert.equal(resolveLinkIconKind("https://team.feishu.cn/wiki/wikcn123"), "feishu");
  });

  it("recognizes downloadable document URLs by path or query filename", () => {
    assert.equal(resolveLinkIconKind("https://cdn.example.com/files/report.xlsx?token=abc"), "spreadsheet");
    assert.equal(resolveLinkIconKind("https://cdn.example.com/download?filename=export.csv"), "spreadsheet");
    assert.equal(resolveLinkIconKind("https://cdn.example.com/spec/design.pdf"), "pdf");
    assert.equal(resolveLinkIconKind("https://cdn.example.com/docs/brief.docx"), "document");
    assert.equal(resolveLinkIconKind("https://cdn.example.com/decks/q4.pptx"), "slides");
    assert.equal(resolveLinkIconKind("https://cdn.example.com/builds/app.zip"), "archive");
    assert.equal(resolveLinkIconKind("https://github.com/org/repo/releases/download/v1.0/data.xlsx"), "spreadsheet");
    assert.equal(resolveLinkIconKind("https://raw.githubusercontent.com/org/repo/main/table.csv"), "spreadsheet");
    assert.equal(resolveLinkIconKind("https://raw.githubusercontent.com/org/repo/main/README.md"), "github");
  });

  it("returns undefined for generic web pages and non-http schemes", () => {
    assert.equal(resolveLinkIconKind("https://example.com/docs/guide.html"), undefined);
    assert.equal(resolveLinkIconKind("https://example.com/about"), undefined);
    assert.equal(resolveLinkIconKind("mailto:hi@example.com"), undefined);
    assert.equal(resolveLinkIconKind("file:///tmp/report.xlsx"), undefined);
    assert.equal(resolveLinkIconKind(undefined), undefined);
  });
});

describe("resolveFileIconKind", () => {
  it("knows code files that have no extension", () => {
    assert.equal(resolveFileIconKind("~/app/Dockerfile"), "code");
  });

  it("classifies local host files including spreadsheets, docs, images, and code", () => {
    assert.equal(resolveFileIconKind("/tmp/partner-plan.xlsx"), "spreadsheet");
    assert.equal(resolveFileIconKind("~/Desktop/export.CSV"), "spreadsheet");
    assert.equal(resolveFileIconKind("/tmp/spec.pdf"), "pdf");
    assert.equal(resolveFileIconKind("/tmp/notes.docx"), "document");
    assert.equal(resolveFileIconKind("/tmp/pitch.pptx"), "slides");
    assert.equal(resolveFileIconKind("/tmp/bundle.tar.gz"), "archive");
    assert.equal(resolveFileIconKind("/tmp/shot.png"), "image");
    assert.equal(resolveFileIconKind("/tmp/ChatView.swift"), "code");
    assert.equal(resolveFileIconKind("/tmp/README"), undefined);
    assert.equal(resolveFileIconKind("/tmp/.env"), undefined);
  });
});

// The cases the iOS app runs too, over the same table (apps/ios/GookoTests/LinkRulesTests.swift).
it("reads the shared table as the iOS app does", () => {
  const { cases } = JSON.parse(readFileSync(new URL("./fixtures/link-icons.json", import.meta.url), "utf8")) as {
    cases: { why: string; url: string; icon: string | null }[];
  };
  for (const { why, url, icon } of cases) assert.equal(resolveLinkIconKind(url) ?? null, icon, `${why}: ${url}`);
});

it("every mark the table names is one the apps know", () => {
  const { sites, downloads } = RULES;
  const named = [...sites.map((site) => site.icon), ...downloads, ...Object.values(PREVIEW.icons)];
  assert.deepEqual(
    named.filter((kind) => !asLinkIconKind(kind)),
    [],
  );
});
