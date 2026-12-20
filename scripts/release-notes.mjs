// Release notes for scripts/desktop-publish.mjs. Every release carries them in English and in Simplified Chinese: a
// published one from docs/releases/<version>.md, a local build from --notes and --notes-zh. Written for the person
// updating: what changed for them, not the commit log (docs/i18n.md §6). GitHub's release page and the desktop app
// (apps/desktop/src/releaseNotesText.ts) show them, in a small Markdown subset that this file checks:
//
// - Blocks: paragraphs, `### <group>` headings from GROUPS, and flat `- ` lists whose items are one paragraph each.
// - Inline: text, `**bold**` and `` `code` ``. No links, images, HTML, emphasis, tables or code blocks.
// - The groups are the same in both languages, in the same order, none twice and none empty.
// Each form has one spelling (`**`, `- `, one backtick, no escapes or entities), and the desktop app's reader must
// see what CommonMark sees: a file it would show otherwise is refused.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fromMarkdown } from "mdast-util-from-markdown";
import { parseReleaseNotes } from "../apps/desktop/src/releaseNotesText.ts";

/** Characters per language: the desktop app keeps as many (apps/desktop/electron/public-release.ts, NOTES_LIMIT). */
export const LIMIT = 4000;
const STRAIGHT_APOSTROPHE = /[A-Za-z]'[A-Za-z]|s'(?:\s|$|[.,!?;:])/;
const STRAIGHT_QUOTE = /"/;
const FILLER_EN =
  /^(?:bug fixes(?: and (?:performance )?improvements)?|minor (?:bug )?fixes(?: and improvements)?|(?:various|general|other) (?:fixes|improvements)(?: and (?:fixes|improvements))?)\.?$/i;
const FILLER_ZH = /^(?:修复了一些已知问题|修复已知问题|性能优化与问题修复|常规更新与修复|优化了使用体验|其他优化|若干改进)[。.]?$/;
const HYPE_EN = /\b(?:seamlessly|effortlessly|leverage|empower|game[- ]changing|supercharge|revolutionary)\b/i;
const HYPE_ZH = /(?:重磅发布|全面升级|丝滑体验|极致体验|焕然一新)/;
/** Words of the code, not of the person updating. */
const JARGON = /\b(?:StyleX|IPC|RPC|SQLite|refactor(?:ed|ing)?|ratchet)\b/;
/** A source file's path (src/…/x.ts, apps/…/X.swift). */
const SOURCE_PATH = /\b(?:src|apps|scripts|test|extensions)\/[\w./-]*\.(?:ts|tsx|mjs|js|swift)\b/;
/** The group headings, English and Chinese in the same order. */
export const GROUPS = [
  ["New", "新增"],
  ["Improved", "改进"],
  ["Fixed", "修复"],
  ["Update notes", "更新须知"],
];

/** Where each release's notes are kept, one file per version (docs/releases/README.md). */
export const RELEASE_NOTES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "docs", "releases");

const plain = (node) => (node.type === "text" || node.type === "inlineCode" ? node.value : (node.children ?? []).map(plain).join(""));
const start = (node) => node.position.start.offset;
const end = (node) => node.position.end.offset;
const spaced = (value) => value.replace(/\s+/g, " ").trim();

/** The blocks CommonMark sees, in the form the desktop app's reader gives them (releaseNotesText.ts). */
function subsetBlocks(nodes) {
  const inline = (children) => {
    const out = [];
    for (const node of children) {
      const part =
        node.type === "strong"
          ? { kind: "strong", text: plain(node).replace(/[ \t]*\n[ \t]*/g, " ") }
          : node.type === "inlineCode"
            ? { kind: "code", text: node.value }
            : { kind: "text", text: node.value.replace(/[ \t]*\n[ \t]*/g, " ") };
      if (part.kind === "text" && out.at(-1)?.kind === "text") out.at(-1).text += part.text;
      else out.push(part);
    }
    return out;
  };
  return nodes.map((node) =>
    node.type === "list"
      ? { kind: "list", items: node.children.map((item) => inline(item.children[0].children)) }
      : { kind: node.type, inline: inline(node.children) },
  );
}

/**
 * One language's notes, checked against `source` (the whole file, which the nodes' offsets are in); returns its group
 * headings in order. `language` is "en" or "zh" (which words of GROUPS, and the checks of each). Throws with what to
 * change.
 */
function checkSection(nodes, language, source) {
  const zh = language === "zh";
  const names = GROUPS.map((pair) => pair[zh ? 1 : 0]);
  const groups = [];
  let open = false;
  const written = (node) => source.slice(start(node), end(node));
  const checkText = (value) => {
    if (!zh && STRAIGHT_APOSTROPHE.test(value)) throw new Error(`use the typographic apostrophe (’), not ': ${value}`);
    if (STRAIGHT_QUOTE.test(value)) throw new Error(zh ? `use 「」, not ": ${value}` : `use curly quotes (“ ”), not ": ${value}`);
    if ((zh ? HYPE_ZH : HYPE_EN).test(value)) throw new Error(`no hype words (docs/i18n.md §4): ${value}`);
    if (JARGON.test(value)) throw new Error(`no words of the code (docs/i18n.md §6): ${value}`);
    if (/\*\*|__|~/.test(value)) {
      throw new Error(
        zh
          ? `markup that does not close: in Chinese the colon goes after the bold, **锚点**：…: ${value}`
          : `markup that does not close (bold is **…**, nothing else): ${value}`,
      );
    }
    // GitHub reads Markdown with its own extensions (GFM): a table, an address or a bare link becomes one there.
    if (/^\s*\|.*\|\s*$/m.test(value) || /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/m.test(value)) throw new Error(`no tables: ${value}`);
    // Any host after a scheme or www. (one label, beyond ASCII or with _ too); a scheme alone is text there too.
    if (/(?:\bhttps?:\/\/|\bwww\.)[\p{L}\p{N}_-]|[\p{L}\p{N}._+-]+@[\p{L}\p{N}_-]+\.[\p{L}\p{N}_]/iu.test(value))
      throw new Error(`no links or addresses: ${value}`);
    if (/(?:^|\s)#\d+\b/.test(value)) throw new Error(`no issue or PR numbers: ${value}`);
  };
  // Text as written: an escape (\_) or an entity (&amp;) would read as typed in the app.
  const checkWritten = (node) => {
    if (spaced(written(node)) !== spaced(node.value)) throw new Error(`no escapes or entities, write the character itself: ${written(node)}`);
  };
  const checkInline = (children) => {
    for (const node of children) {
      if (node.type === "text") {
        checkText(node.value);
        checkWritten(node);
      } else if (node.type === "inlineCode") {
        if (written(node) !== `\`${node.value}\``) throw new Error(`code is one backtick on each side, as typed: ${written(node)}`);
        if (SOURCE_PATH.test(node.value)) throw new Error(`no source paths: ${node.value}`);
      } else if (node.type === "strong") {
        if (!source.startsWith("**", start(node))) throw new Error(`bold is **…**: ${written(node)}`);
        for (const child of node.children) {
          if (child.type !== "text") throw new Error(`bold holds plain text only: **${plain(node)}**`);
          checkText(child.value);
          checkWritten(child);
        }
        if (zh && /[：:，。；！？、]$/.test(plain(node))) throw new Error(`in Chinese the punctuation goes after the bold: **${plain(node)}**`);
      } else throw new Error(`only text, **bold** and \`code\` inside a paragraph or item, not ${node.type}: ${plain(node)}`);
    }
  };
  // One paragraph or list item: its words, and not filler as a whole.
  const checkParagraph = (paragraph) => {
    checkInline(paragraph.children);
    const words = plain(paragraph).trim();
    if (SOURCE_PATH.test(words)) throw new Error(`no source paths: ${words}`);
    if ((zh ? FILLER_ZH : FILLER_EN).test(words)) throw new Error(`say what changed for the person updating, not filler (docs/i18n.md §6): ${words}`);
  };
  for (const node of nodes) {
    if (node.type === "heading") {
      const name = plain(node).trim();
      const asWritten = source.startsWith("### ", start(node)) && node.children.length === 1 && node.children[0].type === "text";
      if (node.depth !== 3 || !asWritten || !names.includes(name)) {
        throw new Error(`a group heading is ### and one of ${names.join(", ")}, as plain text: ${written(node)}`);
      }
      if (open) throw new Error(`group ${groups.at(-1)} is empty`);
      if (groups.includes(name)) throw new Error(`group ${name} is there twice`);
      groups.push(name);
      open = true;
    } else if (node.type === "paragraph") {
      checkParagraph(node);
      open = false;
    } else if (node.type === "list") {
      if (node.ordered) throw new Error("lists are - lists, not numbered");
      if (node.spread) throw new Error(`no blank lines between a list's items: ${plain(node.children[0])}`);
      for (const item of node.children) {
        if (!source.startsWith("- ", start(item))) throw new Error(`a list item starts with "- ": ${written(item)}`);
        if (item.children.length !== 1 || item.children[0].type !== "paragraph") {
          throw new Error(`a list item is one paragraph, no nested lists or blocks: ${plain(item)}`);
        }
        if (/^\[[ xX]\]\s/.test(plain(item))) throw new Error(`no task boxes: ${plain(item)}`);
        checkParagraph(item.children[0]);
      }
      open = false;
    } else {
      throw new Error(`only paragraphs, ### groups and - lists, not ${node.type}`);
    }
  }
  if (open) throw new Error(`group ${groups.at(-1)} is empty`);
  // What the app shows is what GitHub shows.
  const body = source.slice(start(nodes[0]), end(nodes.at(-1)));
  if (JSON.stringify(parseReleaseNotes(body)) !== JSON.stringify(subsetBlocks(nodes))) {
    throw new Error(`the desktop app would show this otherwise than GitHub: ${body.slice(0, 200)}`);
  }
  return groups;
}

/**
 * A notes file: `## English` and then `## 简体中文`, nothing before them, each followed by its notes in the subset
 * above. Returns `{ en, zh }`, each the Markdown of its section; throws with what to change.
 */
export function parseNotesFile(text) {
  const tree = fromMarkdown(text);
  const sections = tree.children.flatMap((node, index) => (node.type === "heading" && node.depth <= 2 ? [{ node, index }] : []));
  if (
    sections.length !== 2 ||
    sections[0].index !== 0 ||
    sections.some(({ node }) => node.depth !== 2 || !text.startsWith("## ", start(node)) || node.children.length !== 1 || node.children[0].type !== "text") ||
    plain(sections[0].node).trim() !== "English" ||
    plain(sections[1].node).trim() !== "简体中文"
  ) {
    throw new Error('a release notes file has two sections, "## English" and then "## 简体中文", and nothing before them');
  }
  const [en, zh] = [
    [sections[0], sections[1].index, start(sections[1].node)],
    [sections[1], tree.children.length, text.length],
  ].map(([{ node, index }, endIndex, endOffset], i) => {
    const body = text.slice(end(node), endOffset).trim();
    if (!body) throw new Error("release notes need both languages");
    if (body.length > LIMIT) throw new Error(`release notes are limited to ${LIMIT} characters each`);
    const groups = checkSection(tree.children.slice(index + 1, endIndex), i === 0 ? "en" : "zh", text);
    return { body, groups };
  });
  const paired = en.groups.map((name) => GROUPS.find((pair) => pair[0] === name)[1]);
  if (paired.join("|") !== zh.groups.join("|")) {
    throw new Error(`the Chinese groups match the English ones, in the same order: ${en.groups.join(", ") || "(none)"} / ${zh.groups.join(", ") || "(none)"}`);
  }
  return { en: en.body, zh: zh.body };
}

/** The notes for `version` from docs/releases/<version>.md, checked; undefined when there is no file. */
export function releaseNotesFile(version, dir = RELEASE_NOTES_DIR) {
  const file = join(dir, `${version}.md`);
  if (!existsSync(file)) return undefined;
  try {
    return parseNotesFile(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
}

/** Reads `--notes` / `--notes-zh` from argv[i]; returns how many arguments it took (0 when argv[i] is neither). */
export function readNotesArg(argv, i, opts) {
  if (argv[i] === "--notes") opts.notes = argv[i + 1] ?? "";
  else if (argv[i] === "--notes-zh") opts.notesZh = argv[i + 1] ?? "";
  else return 0;
  return 2;
}

/**
 * A local build's notes (--notes, --notes-zh): both languages, trimmed, a lighter check than a published release's;
 * throws before anything is built or bumped when one is missing (a dry run fills in).
 */
export function releaseNotes(opts) {
  const en = opts.notes?.trim() ?? "";
  const zh = opts.notesZh?.trim() ?? "";
  if (opts.dryRun) return { en: en || "Dry run", zh: zh || "试运行" };
  if (!en || !zh) {
    throw new Error('release notes need both languages: --notes "<English>" --notes-zh "<简体中文>"');
  }
  if (en.length > LIMIT || zh.length > LIMIT) throw new Error(`release notes are limited to ${LIMIT} characters each`);
  if (STRAIGHT_APOSTROPHE.test(en)) throw new Error("English release notes must use typographic apostrophe (’), not '");
  if (FILLER_EN.test(en) || FILLER_ZH.test(zh)) throw new Error("release notes must say what changed for the user, not generic filler (see docs/i18n.md §6)");
  if (HYPE_EN.test(en) || HYPE_ZH.test(zh)) throw new Error("avoid hype/slop wording in release notes (see docs/i18n.md §6)");
  return { en, zh };
}
