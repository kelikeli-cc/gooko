// The maintainer's own word list (names of people, machines, employers, home networks): never in git. Each line of
// the file is a case-insensitive regular expression; `#` starts a comment. Used by guard.mjs on tracked files and by
// commit-msg.mjs on commit messages; without the file both skip this check (forks and CI have none).
//   GOOKO_GUARD_WORDS=<path>, else guard-words.local.txt at the repository root (gitignored)
import { existsSync, readFileSync } from "node:fs";

export function privateWords(root = ".") {
  const path = process.env.GOOKO_GUARD_WORDS || `${root}/guard-words.local.txt`;
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "").trim())
    .filter(Boolean)
    .map((source) => ({ source, re: new RegExp(source, "iu") }));
}

/** The first private word in `text`, if any. */
export function findPrivateWord(words, text) {
  for (const word of words) {
    const hit = text.match(word.re);
    if (hit) return hit[0];
  }
  return undefined;
}
