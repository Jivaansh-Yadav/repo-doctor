/** Addresses we accept. Narrow on purpose: no quoted local parts, and a real TLD. */
export function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(value);
}
