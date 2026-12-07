import { createPrivateKey, generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

import { normalizePrivateKey } from "../src/pkcs8.js";

/** A fresh 2048-bit key per test, so no PEM has to live in the repository. */
function keyPair(): { pkcs1: string; pkcs8: string } {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    pkcs1: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
    pkcs8: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

const derOf = (pem: string): string =>
  Buffer.from(
    pem
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "" && !line.startsWith("-----"))
      .join(""),
    "base64",
  ).toString("hex");

describe("normalizePrivateKey", () => {
  it("turns the PKCS#1 file GitHub hands out into the PKCS#8 the signer accepts", () => {
    // The download from an App's "Key pairs" tab is PKCS#1; @octokit/auth-app refuses it outright,
    // and the only symptom is every queue job failing after a successful deploy.
    const { pkcs1, pkcs8 } = keyPair();
    const normalized = normalizePrivateKey(pkcs1);

    expect(normalized.startsWith("-----BEGIN PRIVATE KEY-----")).toBe(true);
    expect(normalized.trimEnd().endsWith("-----END PRIVATE KEY-----")).toBe(true);
    // Same key, not merely a parseable one: the DER must match what Node emits for PKCS#8.
    expect(derOf(normalized)).toBe(derOf(pkcs8));
  });

  it("produces a key Node can import and sign with", () => {
    const { pkcs1 } = keyPair();
    const key = createPrivateKey({ key: normalizePrivateKey(pkcs1), format: "pem" });

    expect(key.asymmetricKeyType).toBe("rsa");
    expect(key.asymmetricKeyDetails?.modulusLength).toBe(2048);
  });

  it("leaves a key that is already PKCS#8 alone", () => {
    const { pkcs8 } = keyPair();
    expect(normalizePrivateKey(pkcs8)).toBe(pkcs8.trim());
  });

  it("tolerates CRLF line endings and a trailing newline", () => {
    const { pkcs1, pkcs8 } = keyPair();
    const crlf = pkcs1.split("\n").join("\r\n");

    expect(derOf(normalizePrivateKey(crlf))).toBe(derOf(pkcs8));
  });

  it("passes an unrecognised key through untouched so the library reports it", () => {
    const junk = "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----";
    expect(normalizePrivateKey(junk)).toBe(junk);
  });
});
