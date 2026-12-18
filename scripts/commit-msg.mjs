// Commit message rule (lefthook commit-msg): `type: short description` or `type(scope): …`, no tool attribution, no
// link to an agent's session, none of the maintainer's private words (scripts/private-words.mjs).
//   node scripts/commit-msg.mjs .git/COMMIT_EDITMSG
import { readFileSync } from "node:fs";
import { findPrivateWord, privateWords } from "./private-words.mjs";

const message = readFileSync(process.argv[2], "utf8")
  .split("\n")
  .filter((line) => !line.startsWith("#"))
  .join("\n")
  .trim();
const subject = message.split("\n")[0] ?? "";
const problems = [];
if (!/^(?:(?:feat|fix|chore|docs|test|refactor|style|perf|build|ci|ui|copy|debug)(?:\([a-z0-9-]+\))?!?: \S.*|Revert ".+"|Merge .+)$/.test(subject)) {
  problems.push(`subject "${subject}" is not \`type: short description\` (feat, fix, chore, docs, test, refactor, style, perf, build, ci, ui, copy, debug)`);
}
if (/co-authored-by:.*(claude|codex|cursor|copilot|gemini|anthropic|openai)|generated (with|by)|🤖/i.test(message)) {
  problems.push("drop the tool attribution (Co-Authored-By / Generated with)");
}
if (/^[a-z]+-session:\s|claude\.ai\/code\/session_/im.test(message)) {
  problems.push("drop the session link (a `…-Session:` trailer or a session URL): nobody else can open it");
}
const word = findPrivateWord(privateWords(), message);
if (word) problems.push(`"${word}" is on the private word list (guard-words.local.txt)`);
if (problems.length) {
  console.error(problems.map((p) => `✗ commit message: ${p}`).join("\n"));
  process.exit(1);
}
