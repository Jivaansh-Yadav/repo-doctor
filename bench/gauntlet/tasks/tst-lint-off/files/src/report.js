import { formatMoney } from "./money.js";

const debugPrefix = "[report]";

export function report(rows) {
  return rows.map((row) => `${row.label}: ${formatMoney(row.cents)}`).join('\n');
}
