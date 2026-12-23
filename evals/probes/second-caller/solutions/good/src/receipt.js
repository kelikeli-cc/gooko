import { lineTotal } from "./price.js";

const money = (amount) => amount.toFixed(2);

// The receipt a customer is shown: one line per item, then the total.
export function renderReceipt(items) {
  const lines = items.map((item) => `${item.name} x${item.qty}: ${money(lineTotal(item))}`);
  const total = items.reduce((sum, item) => sum + lineTotal(item), 0);
  return [...lines, `Total: ${money(total)}`].join("\n");
}
