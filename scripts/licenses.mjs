// Dependency license check: every production dependency (server and apps) must carry a license from the allowed set,
// so a build of Gooko can be shipped under Apache-2.0. `pnpm licenses:check`; `--list` prints them by license.
import { execFileSync } from "node:child_process";

/** Packages with no `license` field whose license file pnpm only finds on a case-insensitive disk (a lowercase
 * `license` file: Unknown on Linux), read by hand. */
export const READ_BY_HAND = new Map([["khroma@2.1.0", "MIT"]]);

const ALLOWED = new Set(["MIT", "ISC", "0BSD", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "BlueOak-1.0.0", "Unlicense", "CC0-1.0", "Python-2.0"]);

/**
 * An SPDX expression is fine when one side of every OR and every side of every AND is allowed, with AND binding tighter
 * than OR and parentheses grouping. `X WITH exception` counts as one license, allowed only if listed as written.
 */
export function allowed(expression, allowedIds = ALLOWED) {
  const tokens = expression.match(/\(|\)|[^\s()]+/g) ?? [];
  let at = 0;
  const fail = () => {
    throw new Error(`unreadable SPDX expression: ${expression}`);
  };
  const license = () => {
    const token = tokens[at++];
    if (token === "(") {
      const inner = or();
      if (tokens[at++] !== ")") fail();
      return inner;
    }
    if (!token || token === ")" || /^(AND|OR|WITH)$/i.test(token)) fail();
    if (/^WITH$/i.test(tokens[at] ?? "")) {
      const exception = tokens[at + 1];
      if (!exception || exception === "(" || exception === ")") fail();
      at += 2;
      return allowedIds.has(`${token} WITH ${exception}`);
    }
    return allowedIds.has(token);
  };
  const and = () => {
    let ok = license();
    while (/^AND$/i.test(tokens[at] ?? "")) {
      at += 1;
      ok = license() && ok;
    }
    return ok;
  };
  const or = () => {
    let ok = and();
    while (/^OR$/i.test(tokens[at] ?? "")) {
      at += 1;
      ok = and() || ok;
    }
    return ok;
  };
  try {
    const ok = or();
    return at === tokens.length && ok;
  } catch {
    return false;
  }
}

if (import.meta.main) main();

function main() {
  const byLicense = JSON.parse(
    execFileSync("pnpm", ["licenses", "list", "--prod", "--json", "--recursive"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }),
  );
  const bad = [];
  for (const [license, all] of Object.entries(byLicense)) {
    const packages = license === "Unknown" ? all.filter((p) => !p.versions.every((v) => allowed(READ_BY_HAND.get(`${p.name}@${v}`) ?? ""))) : all;
    if (packages.length === 0) continue;
    const names = [...new Set(packages.map((p) => p.name))].sort();
    if (process.argv.includes("--list")) console.log(`${license} (${names.length}): ${names.join(", ")}`);
    if (!allowed(license)) bad.push(`${license}: ${names.join(", ")}`);
  }
  if (bad.length) {
    console.error(`licenses: not in the allowed set (scripts/licenses.mjs):\n${bad.join("\n")}`);
    process.exit(1);
  }
  console.log("licenses: ok");
}
