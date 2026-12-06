/** Turn an amount a person typed into a number: "1,234.50" and "$12.00" are both amounts. */
export function parseAmount(text) {
  const cleaned = String(text).replace(/[$,\s]/g, "");
  const value = Number(cleaned);
  if (cleaned === "" || Number.isNaN(value)) throw new Error("not an amount: " + text);
  return value;
}
