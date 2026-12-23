import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDiscount } from "../src/cart.js";

test("no code, no discount", () => {
  assert.equal(applyDiscount(50, ""), 50);
  assert.equal(applyDiscount(19.99, null), 19.99);
});

test("an unknown code is refused", () => {
  assert.throws(() => applyDiscount(50, "SAVEALOT"));
});
