import { roundCents } from "./legacy-money.js";

// The cart total after a discount code. Codes look like SAVE10: 10 percent off.
export function applyDiscount(total, code) {
  if (!code) return total;
  const percent = Number(code.replace(/^SAVE/, ""));
  if (!Number.isFinite(percent)) throw new Error(`unknown code: ${code}`);
  return roundCents(total - (total * percent) / 100);
}
