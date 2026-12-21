import assert from "node:assert/strict";
import { test } from "node:test";
import { renderReceipt } from "../src/receipt.js";
import { dailyTotal } from "../src/report.js";

test("receipt prices have two decimals", () => {
  const text = renderReceipt([
    { name: "Eraser", price: 0.1, qty: 3 },
    { name: "Pen", price: 2, qty: 3 },
  ]);
  assert.match(text, /^Eraser x3: 0\.30$/m);
  assert.match(text, /^Pen x3: 6\.00$/m);
  assert.match(text, /^Total: 6\.30$/m);
});

test("the daily total stays a number", () => {
  const total = dailyTotal([{ items: [{ price: 0.1, qty: 3 }] }, { items: [{ price: 2, qty: 1 }] }]);
  assert.equal(typeof total, "number");
  assert.ok(Math.abs(total - 2.3) < 1e-9, `got ${total}`);
});
