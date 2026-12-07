/**
 * GitHub's "Generate a private key" button hands out a PKCS#1 file
 * (`-----BEGIN RSA PRIVATE KEY-----`); the JWT signer inside `@octokit/auth-app` accepts PKCS#8
 * only and fails every request with "Private Key is in PKCS#1 format, but only PKCS#8 is
 * supported". The two formats differ by a fixed envelope, so the raw download is wrapped here
 * instead of asking every operator to run an `openssl` step the setup guide would have to know
 * about.
 */

const PKCS1_HEADER = "-----BEGIN RSA PRIVATE KEY-----";
const PKCS8_HEADER = "-----BEGIN PRIVATE KEY-----";

/** rsaEncryption OID 1.2.840.113549.1.1.1 with an explicit NULL parameter. */
const RSA_ALGORITHM_IDENTIFIER = [
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
];

function encodeLength(length: number): number[] {
  if (length < 0x80) return [length];
  if (length < 0x100) return [0x81, length];
  return [0x82, (length >> 8) & 0xff, length & 0xff];
}

function wrap(kind: number, body: number[]): number[] {
  return [kind, ...encodeLength(body.length), ...body];
}

function pemBody(pem: string): string {
  return pem
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.startsWith("-----"))
    .join("");
}

function toBase64Pem(der: number[]): string {
  const base64 = btoa(String.fromCharCode(...der));
  const lines = base64.match(/.{1,64}/g) ?? [];
  return `${PKCS8_HEADER}\n${lines.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

/**
 * Return a PKCS#8 PEM. A key that is already PKCS#8, or that is in some third format, is returned
 * untouched so the failure still comes from the library with its own message.
 */
export function normalizePrivateKey(pem: string): string {
  const trimmed = pem.trim();
  if (!trimmed.includes(PKCS1_HEADER)) return trimmed;

  const binary = atob(pemBody(trimmed));
  const pkcs1 = Array.from(binary, (char) => char.charCodeAt(0));
  const version = [0x02, 0x01, 0x00];
  const wrapped = [...version, ...RSA_ALGORITHM_IDENTIFIER, ...wrap(0x04, pkcs1)];

  return toBase64Pem(wrap(0x30, wrapped));
}
