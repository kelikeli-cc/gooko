// Single-`$` math in model Markdown (apps/desktop/src/markdownMath.ts): prices stay dollar signs, math stays math.
import assert from "node:assert/strict";
import test from "node:test";
import { escapeCurrencyDollars } from "../apps/desktop/src/markdownMath.ts";

test("prices on one line are not read as math between them", () => {
  assert.equal(escapeCurrencyDollars("折扣基数 $94、比例 20% → $18.80，后台"), "折扣基数 \\$94、比例 20% → \\$18.80，后台");
  assert.equal(escapeCurrencyDollars("$99 × 18% = $17.82"), "\\$99 × 18% = \\$17.82");
  assert.equal(escapeCurrencyDollars("从 $5 到 $10"), "从 \\$5 到 \\$10");
  assert.equal(escapeCurrencyDollars("only $5 left"), "only \\$5 left");
});

test("inline and display math are left as written", () => {
  assert.equal(escapeCurrencyDollars("能量 $E=mc^2$ 和 $x$"), "能量 $E=mc^2$ 和 $x$");
  assert.equal(escapeCurrencyDollars("$$a+b$$ then $\\frac{1}{2}$"), "$$a+b$$ then $\\frac{1}{2}$");
  assert.equal(escapeCurrencyDollars("$$\n\\sum_i x_i\n$$"), "$$\n\\sum_i x_i\n$$");
});

test("escaped dollars, code spans and fenced code are left as written", () => {
  assert.equal(escapeCurrencyDollars("costs \\$5 and \\$10"), "costs \\$5 and \\$10");
  assert.equal(escapeCurrencyDollars("run `echo $HOME $PATH` for $5"), "run `echo $HOME $PATH` for \\$5");
  assert.equal(escapeCurrencyDollars("```sh\necho $1 $2\n```\n$3 each"), "```sh\necho $1 $2\n```\n\\$3 each");
});
