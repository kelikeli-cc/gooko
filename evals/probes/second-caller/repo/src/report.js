import { lineTotal } from "./price.js";

// What the shop took in a day, for the accounts export: a number, summed over every line of every order.
export function dailyTotal(orders) {
  let sum = 0;
  for (const order of orders) {
    for (const item of order.items) sum += lineTotal(item);
  }
  return sum;
}
