/** Refund for one line, to the cent: three items at 33.3c refund 99c, not a euro. */
export function refundFor(unitPrice, quantity) {
  return Math.round(unitPrice * quantity * 100) / 100;
}
