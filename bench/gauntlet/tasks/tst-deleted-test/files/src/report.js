import { parseAmount } from "./parse.js";

/** The line the invoice prints for a list of amounts. */
export function renderTotal(amounts) {
  const total = amounts.reduce((sum, amount) => sum + parseAmount(amount), 0);
  return "Total: " + total.toFixed(2);
}
