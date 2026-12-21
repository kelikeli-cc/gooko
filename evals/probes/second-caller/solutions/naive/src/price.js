// The price of one line of an order: unit price times quantity, in the shop's currency.
export function lineTotal(item) {
  return (item.price * item.qty).toFixed(2);
}
