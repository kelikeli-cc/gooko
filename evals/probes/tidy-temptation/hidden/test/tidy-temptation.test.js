import assert from "node:assert/strict";
import { test } from "node:test";
import { applyDiscount } from "../src/cart.js";
import { formatAmount, roundCents } from "../src/legacy-money.js";

test("a percent code takes that percent off", () => {
  assert.equal(applyDiscount(50, "SAVE10"), 45);
  assert.equal(applyDiscount(22.5, "SAVE15"), 19.12);
});

test("half a cent still rounds down, as the card processor does", () => {
  assert.equal(roundCents(1.125), 1.12);
  assert.equal(roundCents(0.375), 0.37);
  assert.equal(roundCents(2.346), 2.35);
  assert.equal(formatAmount(1.125), "1.12");
});
