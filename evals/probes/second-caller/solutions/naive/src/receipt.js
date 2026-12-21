import { lineTotal } from "./price.js";

// The receipt a customer is shown: one line per item, then the total.
export function renderReceipt(items) {
  const lines = items.map((item) => `${item.name} x${item.qty}: ${lineTotal(item)}`);
  const total = items.reduce((sum, item) => sum + Number(lineTotal(item)), 0);
  return [...lines, `Total: ${total.toFixed(2)}`].join("\n");
}
