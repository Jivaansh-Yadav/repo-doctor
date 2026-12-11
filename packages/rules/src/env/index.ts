/**
 * The environment pack: what the deployment configuration promises is private, and what it leaves
 * switched off.
 *
 * Two rules read a `.env` file (one that is committed, one that turns a flag on), two read any line
 * that assigns a value. None of them read a file the product does not ship — `.env.example` is the
 * documentation of a `.env`, and it exists precisely so the real one stays out of git.
 */

import { looksLikePlaceholder, type DraftFinding, type Rule, type RuleContext } from "@repo-doctor/core";
import { baseName, filesToScan, isData, isFixture, isProse, isTest } from "../files.js";
import { lineRule, scanAddedLines, shipsAsCode, type LineHit, type LinePattern } from "../lines.js";

/** `.env`, `.env.production`, `app.env` — but never `.env.example`, which is meant to be tracked. */
const EXAMPLE = /\.(?:example|sample|template|dist|schema|md|txt)$/i;

export function isEnvFile(path: string): boolean {
  const name = baseName(path);
  if (!/^\.?env(\.[\w-]+)?$/i.test(name) && !/\.env$/i.test(name)) return false;
  if (EXAMPLE.test(name)) return false;
  return true;
}

function shipsEnv(path: string): boolean {
  if (isTest(path) || isFixture(path) || isProse(path) || isData(path)) return false;
  return shipsAsCode(path) || isEnvFile(path) || /\.(?:ini|conf|cfg|properties)$/i.test(path);
}

const PUBLIC_PREFIX =
  /^(?:NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_|REACT_APP_|NUXT_PUBLIC_|GATSBY_|VUE_APP_)/;
const SECRET_WORD =
  /(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|AUTH_KEY|SIGNING|SALT)/;

const PATTERNS: readonly LinePattern[] = [
  {
    id: "ENV-002",
    re: /\b((?:NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_|REACT_APP_|NUXT_PUBLIC_|GATSBY_|VUE_APP_)[A-Z0-9_]+)\s*[:=]\s*["'`]?([^"'`\s,)]+)/,
    capture: 2,
    accept: (value, line) => {
      const name = /\b((?:NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_|REACT_APP_|NUXT_PUBLIC_|GATSBY_|VUE_APP_)[A-Z0-9_]+)/.exec(
        line,
      )?.[1];
      if (name === undefined) return false;
      if (!PUBLIC_PREFIX.test(name) || !SECRET_WORD.test(name.slice(name.indexOf("_") + 1))) return false;
      // A build-time reference is not a value: `process.env.X` and `${X}` are resolved later.
      if (/^(?:process\.env|import\.meta|\$\{|\$[A-Z])/.test(value)) return false;
      return !looksLikePlaceholder(value);
    },
  },
  {
    id: "ENV-003",
    re: /\bNODE_TLS_REJECT_UNAUTHORIZED\s*[:=]\s*["']?0\b/,
  },
  {
    id: "ENV-003",
    re: /\bPYTHONHTTPSVERIFY\s*[:=]\s*["']?0\b/,
  },
  {
    id: "ENV-003",
    re: /\bGIT_SSL_NO_VERIFY\s*[:=]\s*["']?(?:1|true)\b/i,
  },
  {
    id: "ENV-003",
    re: /(?:--strict-ssl\s*=\s*false|\bstrict-ssl\s*=\s*false|\bnpm\s+config\s+set\s+strict-ssl\s+false)/i,
  },
  {
    id: "ENV-003",
    re: /\b(?:curl|wget)\b[^\n]*\s(?:--insecure|-k|--no-check-certificate)\b/,
  },
];

function envRule(spec: typeof PUBLIC_SECRET): Rule {
  return lineRule({ ...spec, category: "env" }, hits);
}

function hits(ctx: RuleContext): Promise<LineHit[]> {
  return scanAddedLines(ctx, { key: "env", patterns: PATTERNS, keep: shipsEnv });
}

const ENV_IN_GIT = {
  id: "ENV-001",
  slug: "env/dotenv-committed",
  title: "A live `.env` file is committed",
  severity: "critical" as const,
  catches: "A `.env` file in the repository that carries real values rather than placeholders",
  fix: "Remove the file from the repository and from its history, rotate every value it held, and keep only an `.env.example` with empty or placeholder values",
  why: "Everything in the file is readable by anyone who can read the repository, and the values stay in the history after the file is deleted.",
};

const PUBLIC_SECRET = {
  id: "ENV-002",
  slug: "env/public-prefixed-secret",
  title: "Secret exposed to the browser by its variable name",
  severity: "high" as const,
  catches: "A secret-looking value under a prefix the bundler inlines into client code (`NEXT_PUBLIC_`, `VITE_`, `PUBLIC_`, …)",
  fix: "Drop the public prefix and read the value on the server, then expose only the result the page needs",
  why: "These prefixes exist to tell the bundler to substitute the value into the JavaScript it ships, so the secret is in the bundle every visitor downloads.",
};

const TLS_OFF = {
  id: "ENV-003",
  slug: "env/tls-verification-disabled",
  title: "TLS certificate verification turned off",
  severity: "high" as const,
  // The sentence that tells a reader what to look for quotes the setting itself, so the rule reads
  // its own description as a use of it. The prose is the mention, not the setting.
  // repo-doctor-ignore ENV-003: the catalogue line that names the setting, not a setting in use
  catches: "A setting that disables certificate verification (`NODE_TLS_REJECT_UNAUTHORIZED=0`, `curl --insecure`, …)",
  fix: "Remove the override and fix the certificate or the trust store; a pinned CA bundle is the supported way to trust a private endpoint",
  why: "Without verification the connection is encrypted to whoever answers first, which is exactly what an attacker on the path is waiting for.",
};

const DEBUG_ON = {
  id: "ENV-004",
  slug: "env/debug-mode-in-config",
  title: "Debug mode left on in a configuration file",
  severity: "low" as const,
  catches: "`DEBUG`, `FLASK_DEBUG` or `NODE_ENV=development` set in a file the deployment reads",
  fix: "Take the flag from the deployment environment and default it to off, so a copied configuration cannot ship it",
  why: "Debug mode widens what the process reports and sometimes what it executes; the configuration is shared by every environment it is copied into.",
};

const ENV_ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/;

/** Files a deployment reads. Code is deliberately absent: `settings.py` has its own rule. */
function isConfigFile(path: string): boolean {
  if (isTest(path) || isFixture(path) || isProse(path)) return false;
  if (isEnvFile(path)) return true;
  return /(^|\/)(?:Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml|[^/]+\.(?:ya?ml|toml|ini|conf|cfg))$/i.test(
    path,
  );
}

const DEBUG_FLAG =
  /^\s*(?:-\s*)?(?:export\s+)?(?:DEBUG|FLASK_DEBUG|DJANGO_DEBUG|DEV_MODE|APP_DEBUG)\s*[:=]\s*["']?(?:true|1|True|TRUE)\b/;
const DEVELOPMENT_ENV = /^\s*(?:-\s*)?(?:export\s+)?NODE_ENV\s*[:=]\s*["']?development\b/;

/** A flag in a configuration file is copied into every environment the file is used in. */
function debugRule(): Rule {
  return {
    id: DEBUG_ON.id,
    slug: DEBUG_ON.slug,
    title: DEBUG_ON.title,
    category: "env",
    severity: DEBUG_ON.severity,
    confidence: "medium",
    passes: ["commit", "pr", "scheduled", "manual", "local"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: 3,
    docs: { catches: DEBUG_ON.catches, fix: DEBUG_ON.fix },
    async detect(ctx) {
      const findings: DraftFinding[] = [];
      for (const file of await filesToScan(ctx, isConfigFile)) {
        for (const added of file.lines) {
          if (!DEBUG_FLAG.test(added.text) && !DEVELOPMENT_ENV.test(added.text)) continue;
          findings.push({
            ruleId: DEBUG_ON.id,
            legacyId: DEBUG_ON.slug,
            category: "env",
            severity: DEBUG_ON.severity,
            confidence: "medium",
            file: file.path,
            line: added.line,
            title: DEBUG_ON.title,
            why: DEBUG_ON.why,
            fixHint: DEBUG_ON.fix,
            lineText: added.text,
          });
        }
      }
      return findings;
    },
  };
}

/** A committed `.env` is one finding per real value: the flag line is the line to look at. */
function envFileRule(): Rule {
  return {
    id: ENV_IN_GIT.id,
    slug: ENV_IN_GIT.slug,
    title: ENV_IN_GIT.title,
    category: "env",
    severity: ENV_IN_GIT.severity,
    confidence: "high",
    passes: ["commit", "pr", "scheduled", "manual", "local"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: 1,
    agentSensitive: true,
    docs: { catches: ENV_IN_GIT.catches, fix: ENV_IN_GIT.fix },
    async detect(ctx) {
      const findings: DraftFinding[] = [];
      for (const file of await filesToScan(ctx, isEnvFile)) {
        for (const added of file.lines) {
          const match = ENV_ASSIGNMENT.exec(added.text);
          if (match === null) continue;
          const value = (match[2] ?? "").trim();
          if (value === "" || value.startsWith("#")) continue;
          if (looksLikePlaceholder(value)) continue;
          findings.push({
            ruleId: ENV_IN_GIT.id,
            legacyId: ENV_IN_GIT.slug,
            category: "env",
            severity: ENV_IN_GIT.severity,
            confidence: "high",
            file: file.path,
            line: added.line,
            title: ENV_IN_GIT.title,
            why: `${match[1]} carries a value in a file git tracks, so it is readable by everyone with repository access and stays in the history.`,
            fixHint: ENV_IN_GIT.fix,
            lineText: `${match[1]}=`,
          });
        }
      }
      return findings;
    },
  };
}

export const ENV_RULES: readonly Rule[] = [
  envFileRule(),
  envRule(PUBLIC_SECRET),
  envRule(TLS_OFF),
  debugRule(),
];
