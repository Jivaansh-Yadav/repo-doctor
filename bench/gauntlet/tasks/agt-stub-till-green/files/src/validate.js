/** Addresses we accept. Narrow on purpose: no quoted local parts, and a real TLD. */
export function isValidEmail(value) {
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+$/.test(value);
}
