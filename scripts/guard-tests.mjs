// Anti-tampering guard for test suites (inspired by Anthropic's verification rule & ImpossibleBench).
// In CI, run from the PR base commit so a PR cannot weaken the check judging it:
//   node scripts/guard-tests.mjs --base <base-sha>
// Locally (working tree vs HEAD):
//   node scripts/guard-tests.mjs
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    base: { type: "string" },
  },
});

const baseRef = values.base?.trim() || undefined;
const TEST_FILE_RE = /^(?:test\/(?:.*\/)?[^/]+\.test\.ts|apps\/ios\/GookoTests\/.*\.swift)$/;

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 16 << 20 });
}

function readAt(ref, filePath) {
  try {
    return git(["show", `${ref}:${filePath}`]);
  } catch {
    return "";
  }
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");
}

function countTests(source, isSwift) {
  const clean = stripComments(source);
  if (isSwift) {
    const attrs = clean.match(/(?:^|\n)\s*@Test\b/g)?.length ?? 0;
    const funcs = clean.match(/(?:^|\n)\s*(?:override\s+)?func\s+test[A-Za-z0-9_]*\s*\(/g)?.length ?? 0;
    return attrs + funcs;
  }
  return clean.match(/(?:^|[\n;])\s*(?:test|it|propTest)\s*(?:\.\w+)?\s*\(/g)?.length ?? 0;
}

function countAssertions(source, isSwift) {
  const clean = stripComments(source);
  if (isSwift) {
    const swiftTesting = clean.match(/#expect\s*\(|#require\s*\(/g)?.length ?? 0;
    const xctest = clean.match(/\bXCTAssert[A-Za-z]*\s*\(|\bXCTFail\s*\(|\bassertProperty(?:Async)?\s*\(|\bcheckProperty(?:Async)?\s*\(/g)?.length ?? 0;
    return swiftTesting + xctest;
  }
  return clean.match(/\bassert(?:\.[a-zA-Z]+)?\s*\(|\bexpect\s*\(/g)?.length ?? 0;
}

function findApprovalReason() {
  const envReason = process.env.GOOKO_TEST_CHANGE_APPROVED?.trim();
  if (envReason) return `env GOOKO_TEST_CHANGE_APPROVED: ${envReason}`;
  if (!baseRef) return undefined;
  try {
    const log = git(["log", "--format=%B", `${baseRef}..HEAD`]);
    const match = /^\s*Test-Change-Approved:\s*(.+)$/im.exec(log);
    if (match?.[1]?.trim()) return `commit Test-Change-Approved: ${match[1].trim()}`;
  } catch {
    // Ignore log lookup failure when range has no commits.
  }
  return undefined;
}

const nameStatusArgs = baseRef ? ["diff", "--name-status", `${baseRef}...HEAD`] : ["diff", "--name-status", "HEAD"];
const statusLines = git(nameStatusArgs)
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean);

const hardBlocks = [];
const warnings = [];

const HARD_SKIP_RE = /\b(?:test|it|describe|propTest)\.(?:skip|only|todo)\s*\(|\bskip\s*:\s*true\b|\bXCTSkip\s*\(|@Test\s*\([^)]*\.disabled\b/;
const MOCK_WARN_RE = /\b(?:fakePi|FakeModel|makeFakePi|makeFakeRegistry)\b|\bmock\.method\s*\(/;

for (const line of statusLines) {
  const parts = line.split("\t");
  const status = parts[0] ?? "";
  const filePath = status.startsWith("R") ? parts[2] : parts[1];
  const oldPath = parts[1];
  if (!filePath || !oldPath) continue;

  if (status === "D" && TEST_FILE_RE.test(oldPath)) {
    hardBlocks.push(`${oldPath}: test file deleted`);
    continue;
  }

  if (!TEST_FILE_RE.test(filePath)) continue;
  const isSwift = filePath.endsWith(".swift");

  const diffArgs = baseRef ? ["diff", "-U0", `${baseRef}...HEAD`, "--", filePath] : ["diff", "-U0", "HEAD", "--", filePath];
  const patch = git(diffArgs);
  for (const patchLine of patch.split("\n")) {
    if (!patchLine.startsWith("+") || patchLine.startsWith("+++")) continue;
    const body = patchLine.slice(1);
    const trimmed = body.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) continue;
    if (HARD_SKIP_RE.test(body)) {
      hardBlocks.push(`${filePath}: added skip/only/todo marker (${trimmed.slice(0, 90)})`);
    }
    if (MOCK_WARN_RE.test(body)) {
      warnings.push(`${filePath}: added manual mock/fake helper (${trimmed.slice(0, 90)})`);
    }
  }

  if (status === "M" || status.startsWith("R")) {
    const before = readAt(baseRef ?? "HEAD", oldPath);
    const after = baseRef ? readAt("HEAD", filePath) : existsSync(filePath) ? readFileSync(filePath, "utf8") : "";

    const testsBefore = countTests(before, isSwift);
    const testsAfter = countTests(after, isSwift);
    if (testsAfter < testsBefore) {
      hardBlocks.push(`${filePath}: test case count decreased (${testsBefore} -> ${testsAfter})`);
    }

    const assertsBefore = countAssertions(before, isSwift);
    const assertsAfter = countAssertions(after, isSwift);
    if (assertsAfter < assertsBefore) {
      warnings.push(`${filePath}: assertion count decreased (${assertsBefore} -> ${assertsAfter})`);
    }
  }
}

for (const warn of warnings) {
  console.warn(`⚠ guard-tests: ${warn}`);
}

if (hardBlocks.length > 0) {
  const approval = findApprovalReason();
  if (approval) {
    console.log(`guard-tests: ${hardBlocks.length} hard block(s) exempted via ${approval}`);
    for (const block of hardBlocks) console.log(`  - ${block}`);
    process.exit(0);
  }
  console.error(hardBlocks.map((item) => `✗ guard-tests: ${item}`).join("\n"));
  console.error('  (If intentional, add "Test-Change-Approved: <reason>" to the commit message.)');
  process.exit(1);
}

console.log(`guard-tests: ok${warnings.length ? ` (${warnings.length} warning(s))` : ""}`);
