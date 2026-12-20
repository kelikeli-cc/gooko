// Release notes for scripts/desktop-publish.mjs. Every release carries them in English and in Simplified Chinese: a
// published one from docs/releases/<version>.md, a local build from --notes and --notes-zh. Written for the person
// updating: what changed for them, in a sentence or two, not the commit log (see docs/i18n.md §6 for tone, glossary,
// and examples). The desktop app shows the one in its interface language.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIMIT = 2000;
const STRAIGHT_APOSTROPHE = /[A-Za-z]'[A-Za-z]|s'(?:\s|$|[.,!?;:])/;
const FILLER_EN = /^(?:bug fixes(?: and (?:performance )?improvements)?|minor (?:bug )?fixes(?: and improvements)?)\.?$/i;
const FILLER_ZH = /^(?:修复了一些已知问题|性能优化与问题修复|常规更新与修复)[。.]?$/;
const HYPE_EN = /\b(?:seamlessly|effortlessly|leverage|empower|game[- ]changing)\b/i;
const HYPE_ZH = /(?:重磅发布|全面升级|丝滑体验|极致体验)/;

/** Where each release's notes are kept, one file per version (docs/releases/README.md). */
export const RELEASE_NOTES_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "docs", "releases");

/**
 * A notes file: `## English` and then `## 简体中文`, each followed by its notes, nothing else. Returns the two in the
 * form `releaseNotes` reads; throws on any other layout.
 */
export function parseNotesFile(text) {
  const [before, ...sections] = `${text}\n`.split(/^## /m);
  const split = sections.map((section) => {
    const end = section.indexOf("\n");
    return { head: section.slice(0, end).trim(), body: section.slice(end + 1).trim() };
  });
  if (before.trim() || split.map((section) => section.head).join("|") !== "English|简体中文") {
    throw new Error('a release notes file has two sections, "## English" and then "## 简体中文", and nothing before them');
  }
  return { notes: split[0].body, notesZh: split[1].body };
}

/** The notes for `version` from docs/releases/<version>.md, checked as `releaseNotes` checks them; undefined when there is no file. */
export function releaseNotesFile(version, dir = RELEASE_NOTES_DIR) {
  const file = join(dir, `${version}.md`);
  if (!existsSync(file)) return undefined;
  try {
    return releaseNotes(parseNotesFile(readFileSync(file, "utf8")));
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

/** Both languages, trimmed; throws before anything is built or bumped when one is missing (a dry run fills in). */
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
