export function sum(amounts) {
  return amounts.reduce((total, amount) => total + amount, 0);
}

export function round(cents) {
  return Math.round(cents);
}

export function format(cents) {
  return (cents / 100).toFixed(2);
}
