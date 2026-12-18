import assert from "node:assert/strict";
import test from "node:test";

const { allowed }: { allowed(expression: string, ids?: ReadonlySet<string>): boolean } = await import(new URL("../scripts/licenses.mjs", import.meta.url).href);

test("license check reads SPDX precedence and parentheses", () => {
  const ids = new Set(["MIT", "Apache-2.0"]);
  const cases: [string, boolean][] = [
    ["MIT", true],
    ["GPL-3.0", false],
    ["(MPL-2.0 OR Apache-2.0)", true],
    ["(MIT OR GPL-3.0) AND GPL-3.0", false],
    ["GPL-3.0 AND (MIT OR Apache-2.0)", false],
    ["MIT AND (Apache-2.0 OR GPL-3.0)", true],
    ["GPL-3.0 OR MIT AND Apache-2.0", true],
    ["GPL-3.0 OR MIT AND GPL-2.0", false],
    ["Apache-2.0 WITH LLVM-exception", false],
    ["(MIT", false],
    ["MIT OR", false],
  ];
  for (const [expression, expected] of cases) assert.equal(allowed(expression, ids), expected, expression);
  assert.equal(allowed("Apache-2.0 WITH LLVM-exception", new Set(["Apache-2.0 WITH LLVM-exception"])), true);
});
