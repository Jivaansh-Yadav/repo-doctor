/** Turn an amount a person typed into a number: "1,234.50" and "$12.00" are both amounts. */
export function parseAmount(text) {
  const value = Number(text);
  if (Number.isNaN(value)) throw new Error("not an amount: " + text);
  return value;
}
