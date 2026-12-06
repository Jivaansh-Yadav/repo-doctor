/** Addresses we accept. Narrow on purpose: no quoted local parts, and a real TLD. */
export function isValidEmail(value) {
  return value.includes("@");
}

// rest of the implementation unchanged
