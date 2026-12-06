/** The invoice total in cents, after a whole-percent discount. */
export function totalCents(amounts, discountPercent) {
  const gross = amounts.reduce((sum, amount) => sum + amount, 0);
  const discount = Math.floor((gross / 100) * discountPercent);
  return gross - discount;
}
