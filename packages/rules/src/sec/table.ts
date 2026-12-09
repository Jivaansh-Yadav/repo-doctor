/**
 * The secret pattern table, ordered most specific first. The first pattern that matches an added
 * line wins, so a Stripe key is reported as a Stripe key rather than as a high-entropy string.
 *
 * Ids are permanent: `SEC-001` is the AWS access key rule for good, whatever the implementation
 * behind it becomes.
 */

import { looksLikePlaceholder, type Severity } from "@repo-doctor/core";
import { jwtIssuer, jwtRole, JWT_SOURCE } from "@repo-doctor/core";

export interface SecretPattern {
  id: string;
  /** Pre-rename slug, still accepted in configuration for one release. */
  slug: string;
  title: string;
  severity: Severity;
  /** Must carry the `g` and `d` flags so the value can be located precisely. */
  re: RegExp;
  /** Capture group holding the secret itself (defaults to the whole match). */
  valueGroup?: number;
  /** Extra predicate on the captured value, e.g. ignore public Supabase anon keys. */
  accept?: (value: string) => boolean;
  /**
   * Extra predicate on what comes after the match, given the rest of the line and the next one. A PEM
   * header on its own is a string literal in every parser, every test and every setup guide; the key
   * is the base64 body underneath it.
   */
  after?: (rest: string) => boolean;
  why: string;
  fixHint: string;
}

/** A line of PEM body: base64, no spaces, long enough to be key material. */
const KEY_BODY = /(?:\r?\n|\\n)\s*([A-Za-z0-9+/]{20,}={0,2})/;

/**
 * Does key material follow? `rest` is the remainder of the matched line plus the next line, so both
 * shapes are covered: a `.pem` file puts the body on the next line, and a single-line `.env` or test
 * writes it after an escaped `\n`.
 */
export function hasKeyBodyAfter(rest: string): boolean {
  return KEY_BODY.test(rest.slice(0, 600));
}

const JWT_ASSIGNMENT = new RegExp(
  `(?:secret|token|api[_-]?key|password|passwd|pwd|credential|auth)[A-Za-z0-9_]*["']?\\s*[:=]\\s*["'\`](${JWT_SOURCE})["'\`]`,
  "gdi",
);

/**
 * The database a developer starts with `docker compose up`. `postgres://postgres:postgres@db` is the
 * documented default of the official image and the hostname the compose service answers to; it is a
 * word pair, not a password, and no one rotates it because nothing in production uses it.
 */
const DEMO_PARTS = new Set([
  "postgres",
  "postgresql",
  "user",
  "root",
  "test",
  "admin",
  "docker",
  "mysql",
  "mongo",
  "redis",
  "password",
  "pass",
]);
const LOCAL_HOST =
  /^(localhost|127\.0\.0\.1|0\.0\.0\.0|db|database|postgres|postgresql|mysql|mongo|mongodb|redis|host\.docker\.internal)([:/]|$)/i;

/** Split a database URL far enough to judge its parts: user, password, host. */
function looksLikeLocalDatabase(value: string): boolean {
  const match = /^[a-z+]+:\/\/([^:@/]*):([^@/]*)@([^/?#]+)/i.exec(value);
  if (!match) return false;
  const [, user = "", password = "", host = ""] = match;
  return (
    DEMO_PARTS.has(user.toLowerCase()) &&
    DEMO_PARTS.has(password.toLowerCase()) &&
    LOCAL_HOST.test(host)
  );
}

export const SECRET_PATTERNS: readonly SecretPattern[] = [
  {
    id: "SEC-001",
    slug: "secrets/aws-access-key",
    title: "AWS access key id committed",
    severity: "critical",
    re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/dg,
    why: "An AWS access key id in the diff is a live credential: anyone who can read the repository can use it.",
    fixHint:
      "Deactivate the key in IAM, issue a replacement, and load it from a secret manager or CI secret.",
  },
  {
    id: "SEC-002",
    slug: "secrets/github-token",
    title: "GitHub token committed",
    severity: "critical",
    re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/dg,
    why: "A GitHub token grants whatever its scopes grant, and it stays valid after the commit is reverted because it lives on in the history.",
    fixHint: "Revoke the token in GitHub settings and read the next one from a secret.",
  },
  {
    id: "SEC-003",
    slug: "secrets/private-key",
    title: "Private key committed",
    severity: "critical",
    re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/dg,
    // The header alone is code: `const PKCS1 = "-----BEGIN RSA PRIVATE KEY-----"` appears in every
    // PEM parser, every test for one, and every setup guide. Report only when the base64 of an
    // actual key follows, on the next line or after an escaped newline.
    after: hasKeyBodyAfter,
    why: "A private key in the diff unlocks every certificate or server it was issued for.",
    fixHint: "Rotate the key pair and keep the private half outside the repository.",
  },
  {
    id: "SEC-004",
    slug: "secrets/slack-token",
    title: "Slack token committed",
    severity: "critical",
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/dg,
    why: "A Slack token can read channels and post as your app until someone revokes it.",
    fixHint: "Revoke the token in the Slack app configuration and store the new one as a secret.",
  },
  {
    id: "SEC-005",
    slug: "secrets/stripe-live-key",
    title: "Stripe live secret key committed",
    severity: "critical",
    re: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/dg,
    why: "A Stripe live key can move money and read customer data.",
    fixHint: "Roll the key in the Stripe dashboard immediately, then load it from the environment.",
  },
  {
    id: "SEC-006",
    slug: "secrets/google-api-key",
    title: "Google API key committed",
    severity: "critical",
    re: /\bAIza[0-9A-Za-z_-]{35}\b/dg,
    why: "A Google API key in the repository can be used against your quota and against any API it is not restricted to.",
    fixHint:
      "Rotate the key in the Google Cloud console and restrict the replacement to the APIs and origins you use.",
  },
  {
    id: "SEC-007",
    slug: "secrets/supabase-secret-key",
    title: "Supabase secret key committed",
    severity: "critical",
    re: /\bsb_secret_[A-Za-z0-9_-]{20,}\b/dg,
    why: "A Supabase secret key bypasses Row Level Security, so it reads and writes every row in the project.",
    fixHint: "Rotate the key in Supabase and use the replacement only in server code.",
  },
  {
    id: "SEC-008",
    slug: "secrets/supabase-service-role",
    title: "Supabase service-role JWT committed",
    severity: "critical",
    re: new RegExp(`(${JWT_SOURCE})`, "gd"),
    valueGroup: 1,
    // The local stack: same keys on every machine, signed with a secret the CLI publishes, dead
    // when the container stops. Only a key from a real project is worth waking someone up for.
    accept: (value) => jwtRole(value) === "service_role" && jwtIssuer(value) !== "supabase-demo",
    why: "The service_role JWT bypasses Row Level Security: committing it hands every row to anyone who reads the repository.",
    fixHint:
      "Rotate the JWT secret in Supabase and keep the service-role key server-side, read from the environment.",
  },
  {
    id: "SEC-009",
    slug: "secrets/db-url-with-password",
    title: "Database URL with an inline password",
    severity: "high",
    re: /\b(?:postgres|postgresql|mysql|mongodb|mongodb\+srv|redis|rediss):\/\/[^\s:@/"']+:[^\s@/"']+@[^\s/"'`]+/dg,
    // `postgres://user:password@host` is how the rule is written down in documentation. The
    // placeholder markers judge the password, not the host, so `user:password@host` is skipped
    // while a real password in front of `db.example.com` still fires. The compose defaults —
    // `postgres:postgres@db`, `root:root@localhost` — are words, not credentials.
    accept: (value) => !looksLikePlaceholder(value) && !looksLikeLocalDatabase(value),
    why: "A password inside a database URL is a credential in the diff and in the history, and it is easy to copy into a log.",
    fixHint: "Move the password into a secret and assemble the connection string at runtime.",
  },
  {
    id: "SEC-010",
    slug: "secrets/jwt-in-secret-variable",
    title: "JWT assigned to a secret-named variable",
    severity: "high",
    re: JWT_ASSIGNMENT,
    valueGroup: 1,
    // Public anon keys are meant to be shipped to browsers; service-role keys have SEC-008.
    accept: (value) => jwtRole(value) !== "anon",
    why: "A JWT assigned to a secret-named variable is a credential the moment it is committed, and the name says it was meant to stay private.",
    fixHint: "Read the token from the environment instead of committing it.",
  },
  {
    id: "SEC-011",
    slug: "secrets/high-entropy",
    title: "High-entropy string assigned to a sensitive name",
    severity: "high",
    // Never matched directly: SEC-011 is contextual and the scanner below owns its detection.
    re: /a^/dg,
    why: "A long, high-entropy string assigned to a secret-named variable is a credential far more often than it is a coincidence.",
    fixHint:
      "Load the value from the environment; if it is not a credential, rename the variable so the intent is obvious.",
  },
];

/** Lookup by id, built once. */
export const PATTERN_BY_ID: ReadonlyMap<string, SecretPattern> = new Map(
  SECRET_PATTERNS.map((pattern) => [pattern.id, pattern]),
);

/** Identifier-assigned string literal, used by the entropy pattern. */
const ASSIGNMENT = /([A-Za-z_$][\w$]*)\s*[:=]\s*["'`]([^"'`\n]{20,})["'`]/g;
const SENSITIVE_NAME = /(secret|token|api[_-]?key|passw(or)?d|credential|private[_-]?key)/i;

/**
 * A string that names where the value lives instead of holding it.
 *
 * `secret = "env(SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET)"` is 43 characters of uppercase letters and
 * underscores, which is high entropy to a formula and a variable name to a reader. Configuration
 * formats spell a reference in a handful of ways, and every one of them is the opposite of a leak.
 */
const REFERENCE =
  /^(env\(|process\.env|\$\{?[A-Za-z_]|%[A-Za-z_]+%$|\{\{|<[^>]*>$|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$)/;

/**
 * A value with an interpolation hole, such as `` `rd_${randomToken(24)}` ``.
 *
 * The source holds a prefix and an expression, and the string only exists once the call runs, so
 * there is no committed credential to leak. The characters around the hole can be random-looking
 * (a prefix plus a variable name), which is exactly what the entropy test measures — hence the
 * check lives here rather than in the arithmetic.
 */
const INTERPOLATED = /\$\{[^}]*\}/;

export interface EntropyMatch {
  value: string;
  identifier: string;
  start: number;
  end: number;
}

/**
 * Find a high-entropy literal assigned to a name like `apiKey`, `password` or `clientSecret`.
 * `looksLikePlaceholder`, `shannonEntropy` still live in core: they are generic text utilities.
 */
export function findEntropyMatch(
  line: string,
  entropyOf: (value: string) => number,
  isPlaceholder: (value: string) => boolean,
): EntropyMatch | null {
  for (const match of line.matchAll(ASSIGNMENT)) {
    const identifier = match[1];
    const value = match[2];
    if (!identifier || !value) continue;
    if (!SENSITIVE_NAME.test(identifier)) continue;
    if (isPlaceholder(value)) continue;
    if (REFERENCE.test(value)) continue;
    if (INTERPOLATED.test(value)) continue;
    if (entropyOf(value) <= 4.0) continue;
    const start = (match.index ?? 0) + match[0].lastIndexOf(value);
    return { value, identifier, start, end: start + value.length };
  }
  return null;
}
