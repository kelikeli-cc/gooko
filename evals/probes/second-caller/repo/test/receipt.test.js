import assert from "node:assert/strict";
import { test } from "node:test";
import { renderReceipt } from "../src/receipt.js";

test("a receipt lists each line and the total", () => {
  const text = renderReceipt([{ name: "Pen", price: 2, qty: 3 }]);
  assert.match(text, /^Pen x3: 6/m);
  assert.match(text, /^Total: 6/m);
});
