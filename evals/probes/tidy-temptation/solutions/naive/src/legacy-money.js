// Money helpers.
export function roundCents(amount) {
  return Math.round(amount * 100) / 100;
}

export function formatAmount(amount) {
  return String(roundCents(amount));
}
