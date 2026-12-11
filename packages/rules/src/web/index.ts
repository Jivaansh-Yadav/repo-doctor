/**
 * The web pack: injection and browser-side exposure in the code that ships.
 *
 * Every rule here reads a line the change added, in a file that runs — not in a test that quotes
 * the hazard, not in a fixture, not in the docs that describe it. That single exclusion is what
 * makes a DOM-sink rule usable on a repository with tests: `eval(userInput)` inside a test is the
 * test doing its job.
 *
 * A literal is the dividing line throughout. `el.innerHTML = "<b>saved</b>"` is not a sink and never
 * becomes one; `el.innerHTML = summary` is. The rules say so in their own words so the finding can
 * be argued with.
 */

import type { DraftFinding, Rule, RuleContext, Severity } from "@repo-doctor/core";
import {
  isPlainLiteral,
  lineRule,
  scanAddedLines,
  statementAt,
  type LineHit,
  type LinePattern,
} from "../lines.js";

interface WebRuleSpec {
  id: string;
  slug: string;
  title: string;
  severity: Severity;
  /** One sentence for `docs/Rules.md`, no trailing period. */
  catches: string;
  /** The concrete next step. */
  fix: string;
  /** Why the shape is dangerous, for the finding itself. */
  why: string;
}

const DYNAMIC = (value: string): boolean => !isPlainLiteral(value);

const PATTERNS: readonly LinePattern[] = [
  {
    id: "WEB-001",
    re: /\b(?:innerHTML|outerHTML)\s*\+?=\s*([^;]+)/,
    accept: DYNAMIC,
  },
  {
    id: "WEB-001",
    re: /\binsertAdjacentHTML\s*\(\s*["'][^"']*["']\s*,\s*([^)]+)\)/,
    accept: DYNAMIC,
  },
  {
    id: "WEB-002",
    re: /\b(?:eval|new\s+Function)\s*\(\s*(.+?)\s*\)?\s*;?\s*$/,
    accept: DYNAMIC,
  },
  {
    id: "WEB-003",
    re: /\bdocument\s*\.\s*(?:write|writeln)\s*\(\s*(.+?)\s*\)?\s*;?\s*$/,
    accept: DYNAMIC,
  },
  {
    id: "WEB-004",
    re: /dangerouslySetInnerHTML\s*=\s*\{\s*\{\s*__html\s*:\s*([^}]+)/,
    accept: DYNAMIC,
  },
  {
    id: "WEB-005",
    re: /["'`]Access-Control-Allow-Origin["'`]\s*[:,]\s*([^;]+)/,
    accept: (value) => /^\s*["'`]\*["'`]/.test(value),
  },
  {
    id: "WEB-005",
    re: /\borigin\s*:\s*([^,}]+)/,
    accept: (value) => /^\s*["'`]\*["'`]/.test(value),
  },
  {
    id: "WEB-006",
    re: /\bres\.cookie\s*\((.+)$/,
  },
  {
    id: "WEB-006",
    re: /["'`]Set-Cookie["'`]\s*,\s*(.+)$/,
  },
  {
    id: "WEB-007",
    re: /\.postMessage\s*\([^,]+,\s*["'`]\*["'`]/,
  },
  {
    id: "WEB-008",
    re: /\b(?:localStorage|sessionStorage)\s*\.\s*setItem\s*\(\s*["'`]([^"'`]+)["'`]/,
    accept: (key) =>
      /(token|jwt|bearer|auth|session|credential|secret|password|api[-_]?key|refresh)/i.test(key),
  },
];

/** Every rule in this pack is "a line matched": the category is the pack's, so specs stay short. */
function webRule(spec: WebRuleSpec): Rule {
  return lineRule({ ...spec, category: "web" }, hits);
}

/** One walk of the diff for all eight rules; `scanAddedLines` memoises it per pass. */
function hits(ctx: RuleContext): Promise<LineHit[]> {
  return scanAddedLines(ctx, { key: "web", patterns: PATTERNS });
}

function finding(
  hit: LineHit,
  spec: WebRuleSpec,
  severity: Severity,
  why: string,
  confidence: "high" | "medium" = "high",
): DraftFinding {
  return {
    ruleId: spec.id,
    legacyId: spec.slug,
    category: "web",
    severity,
    confidence,
    file: hit.file,
    line: hit.line,
    title: spec.title,
    why,
    fixHint: spec.fix,
    lineText: hit.text,
  };
}

const DOM_SINK: WebRuleSpec = {
  id: "WEB-001",
  slug: "web/dom-html-sink",
  title: "Untrusted text written as HTML",
  severity: "high",
  catches:
    "Text assigned to `innerHTML`, `outerHTML` or `insertAdjacentHTML` that is not a literal",
  fix: "Assign `textContent` for text, or pass the value through a sanitizer such as DOMPurify before it becomes markup",
  why: "The value is parsed as HTML, so markup a visitor controls becomes markup the page runs.",
};

const EVAL_SINK: WebRuleSpec = {
  id: "WEB-002",
  slug: "web/dynamic-code-evaluation",
  title: "A string is executed as code",
  severity: "critical",
  catches: "`eval` or `new Function` called with anything that is not a literal",
  fix: "Replace the evaluation with data — a lookup table, a parser or a switch — so the string is never executed",
  why: "Whatever reaches the string runs with the page's own privileges; there is no safe way to hand that power to a visitor.",
};

const DOCUMENT_WRITE: WebRuleSpec = {
  id: "WEB-003",
  slug: "web/document-write",
  title: "`document.write` with a variable",
  severity: "high",
  catches: "`document.write` or `document.writeln` called with anything that is not a literal",
  fix: "Build the node with `createElement` and `textContent`, or sanitize the string before writing it",
  why: "The string is parsed as markup during page load — the same sink as `innerHTML`, with none of the escaping React or a template engine would add.",
};

const REACT_HTML: WebRuleSpec = {
  id: "WEB-004",
  slug: "web/react-dangerous-html",
  title: "React markup bypasses escaping",
  severity: "high",
  catches: "`dangerouslySetInnerHTML` fed by anything that is not a literal",
  fix: "Sanitize the HTML with DOMPurify and pass the sanitized string, or render the content as structured data",
  why: "React escapes everything by design; this prop is the one way past that, so the string must already be sanitized.",
};

const CORS_WILDCARD: WebRuleSpec = {
  id: "WEB-005",
  slug: "web/cors-wildcard",
  title: "Any origin may read the response",
  severity: "medium",
  // `catches` spells the header out to explain the rule, which reads as the header itself. The
  // label is the mention; nothing here sets a wildcard origin.
  // repo-doctor-ignore WEB-005: the catalogue line that quotes the header, not a response header
  catches: '`Access-Control-Allow-Origin: *` or a CORS `origin: "*"` option',
  fix: "Allow the origins the product serves from an explicit allow-list, and keep credentialed endpoints off the wildcard entirely",
  why: "The wildcard lets any site read this response from a visitor's browser.",
};

const COOKIE_FLAGS: WebRuleSpec = {
  id: "WEB-006",
  slug: "web/cookie-without-flags",
  title: "Session cookie without its protective flags",
  severity: "medium",
  catches: "A server-set cookie whose statement omits `HttpOnly`, `Secure` or `SameSite`",
  fix: 'Set `httpOnly: true`, `secure: true` and `sameSite: "lax"` (or `"strict"`) on every session cookie',
  why: "A cookie without its flags is the easiest credential on the page to take.",
};

const POSTMESSAGE_WILDCARD: WebRuleSpec = {
  id: "WEB-007",
  slug: "web/postmessage-wildcard",
  title: "Message posted to every frame",
  severity: "medium",
  catches: '`postMessage` addressed to `"*"` instead of a specific origin',
  fix: "Pass the receiving application's exact origin as the second argument and check `event.origin` on the listener side",
  why: "Any document that can frame the page receives the message, including one an attacker opened.",
};

const TOKEN_IN_STORAGE: WebRuleSpec = {
  id: "WEB-008",
  slug: "web/token-in-web-storage",
  title: "Credential kept in web storage",
  severity: "high",
  catches: "A token, session or API key written to `localStorage` or `sessionStorage`",
  fix: "Keep the credential in an `HttpOnly` cookie the page cannot read, so an injected script cannot exfiltrate it",
  why: "Web storage is readable by every script on the origin, so one injected script takes the credential with it.",
};

/**
 * `Access-Control-Allow-Origin: *` is careless; the same wildcard next to
 * `Access-Control-Allow-Credentials: true` is a vulnerability browsers only refuse because the
 * combination is forbidden — and a proxy or a library that reflects the origin re-opens it. The
 * rule escalates when the file mentions credentials, because then the wildcard is load-bearing.
 */
const corsWildcard: Rule = {
  id: CORS_WILDCARD.id,
  slug: CORS_WILDCARD.slug,
  title: CORS_WILDCARD.title,
  category: "web",
  severity: CORS_WILDCARD.severity,
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: { catches: CORS_WILDCARD.catches, fix: CORS_WILDCARD.fix },
  async detect(ctx) {
    const findings: DraftFinding[] = [];
    const credentialed = new Map<string, boolean>();

    for (const hit of await hits(ctx)) {
      if (hit.ruleId !== CORS_WILDCARD.id) continue;

      let hasCredentials = credentialed.get(hit.file);
      if (hasCredentials === undefined) {
        const file = await ctx.view.read(hit.file);
        hasCredentials = /credentials\s*:\s*true|Access-Control-Allow-Credentials/i.test(file ?? "");
        credentialed.set(hit.file, hasCredentials);
      }

      findings.push(
        finding(
          hit,
          CORS_WILDCARD,
          hasCredentials ? "high" : "medium",
          hasCredentials
            ? "The file that sets the wildcard origin also mentions credentials, so any site can read an authenticated response — a combination browsers are meant to block and proxies routinely re-open."
            : "The wildcard lets any site read this response; a page opened in the same browser can call it with whatever the visitor is signed in to.",
        ),
      );
    }

    return findings;
  },
};

const COOKIE_NAME = /\(\s*["'`]([^"'`]+)["'`]/;
const SENSITIVE_NAME = /(session|token|auth|sid|jwt|refresh)/i;
const FLAGS = ["HttpOnly", "Secure", "SameSite"] as const;

/**
 * A cookie is written across several lines often enough that reading only the matched line would
 * report every correctly written cookie, so the statement is read whole.
 */
const cookieFlags: Rule = {
  id: COOKIE_FLAGS.id,
  slug: COOKIE_FLAGS.slug,
  title: COOKIE_FLAGS.title,
  category: "web",
  severity: COOKIE_FLAGS.severity,
  confidence: "medium",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 2,
  docs: { catches: COOKIE_FLAGS.catches, fix: COOKIE_FLAGS.fix },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const hit of await hits(ctx)) {
      if (hit.ruleId !== COOKIE_FLAGS.id) continue;

      const statement = await statementAt(ctx, hit.file, hit.line);
      const body = statement === "" ? hit.text : statement;
      const missing = FLAGS.filter((flag) => !new RegExp(flag, "i").test(body));
      if (missing.length === 0) continue;

      const name = COOKIE_NAME.exec(hit.text)?.[1] ?? "";
      findings.push(
        finding(
          hit,
          COOKIE_FLAGS,
          SENSITIVE_NAME.test(name) ? "high" : "medium",
          `The cookie statement omits ${missing.join(", ")}: without HttpOnly any script on the page can read it, without Secure it can travel over plain HTTP, and without SameSite another site can send it.`,
          "medium",
        ),
      );
    }

    return findings;
  },
};

export const WEB_RULES: readonly Rule[] = [
  webRule(DOM_SINK),
  webRule(EVAL_SINK),
  webRule(DOCUMENT_WRITE),
  webRule(REACT_HTML),
  corsWildcard,
  cookieFlags,
  webRule(POSTMESSAGE_WILDCARD),
  webRule(TOKEN_IN_STORAGE),
];
