/**
 * The bugs pack: the shape of the bug, not the name of the sink.
 *
 * A query is unsafe because a value was pasted into it, not because it went through `pg` rather
 * than `mysql2`. So these rules look for the paste: a statement string with a hole in it, a command
 * whose first argument is built from parts, a path that is assembled from a request, an environment
 * variable handed to a shell. Each one fires on the line that has the hole, which is the line a
 * reviewer needs to see.
 *
 * Two shapes are deliberately narrower than they look. `SELECT` alone is not a query — `select=*` in
 * a PostgREST URL and `for select` in a regular expression both contain the word — so the pattern
 * asks for the grammar that follows the keyword. And an interpolation is only a hole when it is in
 * the *command*, not in one of the arguments: `execFileSync("git", ["diff", \`\${base}...HEAD\`])` builds
 * a string that becomes a single argument, which is the safe way to do it.
 */

import type { Rule, RuleContext, Severity } from "@repo-doctor/core";
import { isInterpolated, lineRule, scanAddedLines, type LineHit, type LinePattern } from "../lines.js";

interface BugRuleSpec {
  id: string;
  slug: string;
  title: string;
  severity: Severity;
  catches: string;
  fix: string;
  why: string;
}

/** Where a value a visitor controls arrives. Narrow on purpose: `request.root` is not a request,
 * and neither is `file.path` on a parsed diff. */
const REQUEST_INPUT = String.raw`(?:\breq\.(?:params|query|body|url|headers|files)|\brequest\.(?:args|form|json|files|params|query|body|values|GET|POST|url)|\bctx\.(?:params|req|query)|\bsearchParams\b|\bparams\s*\[|\bfile\.(?:name|originalname)\b)`;

/** A call whose own arguments reach into request data. */
function callWithRequestInput(callee: string): RegExp {
  return new RegExp(`^(.{0,300}${callee}\\s*\\(\\s*[^)]*?${REQUEST_INPUT}.*)$`);
}

/** The first argument of the call on this line, ignoring commas inside strings and brackets. */
function firstArgument(line: string): string {
  const open = line.indexOf("(");
  if (open === -1) return line;

  let depth = 0;
  let quote = "";
  for (let index = open + 1; index < line.length; index += 1) {
    const character = line[index] ?? "";
    if (quote !== "") {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = "";
      continue;
    }
    if (character === '"' || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === "(" || character === "[" || character === "{") {
      depth += 1;
      continue;
    }
    if (character === ")" || character === "]" || character === "}") {
      if (depth === 0) return line.slice(open + 1, index);
      depth -= 1;
      continue;
    }
    if (character === "," && depth === 0) return line.slice(open + 1, index);
  }
  return line.slice(open + 1);
}

/** Does the command itself have a hole in it, rather than one of the arguments? */
function buildsCommand(line: string): boolean {
  return isInterpolated(firstArgument(line));
}

const PATTERNS: readonly LinePattern[] = [
  {
    id: "BUG-001",
    re: /^(.{0,300}(?:SELECT\s+[*\w"(]|INSERT\s+INTO\s+[\w]|UPDATE\s+[\w".]+\s+SET\b|DELETE\s+FROM\s+[\w]|MERGE\s+INTO\s+[\w]|TRUNCATE\s+TABLE\s+[\w]).*)$/i,
    accept: (line) => isInterpolated(line),
  },
  {
    id: "BUG-002",
    re: /^(.{0,300}(?<![.\w$])\b(?:exec|execSync|execFile|execFileSync|spawn|spawnSync)\s*\(.*)$/,
    accept: (line) =>
      buildsCommand(line) &&
      (!/\bspawn(Sync)?\s*\(/.test(line) || /shell\s*:\s*true/.test(line)),
  },
  {
    id: "BUG-002",
    re: /^(.{0,300}\b(?:child_process|childProcess|cp)\s*\.\s*(?:exec|execSync|execFile|spawn|spawnSync)\s*\(.*)$/,
    accept: (line) =>
      buildsCommand(line) && (!/\.\s*spawn(Sync)?\s*\(/.test(line) || /shell\s*:\s*true/.test(line)),
  },
  { id: "BUG-003", re: callWithRequestInput(String.raw`\bpath\s*\.\s*(?:join|resolve)`) },
  { id: "BUG-003", re: callWithRequestInput(String.raw`(?<![.\w$])(?:join|resolve)`) },
  {
    id: "BUG-003",
    re: callWithRequestInput(
      String.raw`\b(?:readFile|readFileSync|createReadStream|sendFile|writeFile|writeFileSync|open)`,
    ),
  },
  {
    id: "BUG-004",
    re: /^(.{0,300}(?:\b(?:exec|execSync|spawn|spawnSync|execFile)\s*\(|os\s*\.\s*(?:system|popen)\s*\()[^)]*(?:process\.env\.|os\.environ\[|os\.getenv\s*\()).*$/,
  },
];

function hits(ctx: RuleContext): Promise<LineHit[]> {
  return scanAddedLines(ctx, { key: "bugs", patterns: PATTERNS });
}

function bugRule(spec: BugRuleSpec): Rule {
  return lineRule({ ...spec, category: "bugs" }, hits);
}

const SQL_FROM_STRINGS: BugRuleSpec = {
  id: "BUG-001",
  slug: "bugs/sql-built-by-interpolation",
  title: "Query assembled from strings",
  severity: "critical",
  catches: "A SQL statement in a string that interpolates a value into it",
  fix: "Pass the value as a bound parameter (`$1`, `?`, or the query builder's argument) instead of putting it in the statement",
  why: "The database cannot tell the value from the statement once they are one string, so a quote in the value ends the value and starts SQL.",
};

const SHELL_FROM_STRINGS: BugRuleSpec = {
  id: "BUG-002",
  slug: "bugs/shell-built-by-interpolation",
  title: "Shell command assembled from strings",
  severity: "critical",
  catches: "`exec`, `spawn` or a `child_process` call whose command is built with an interpolation",
  fix: "Use `execFile`/`spawn` with an argument array, and validate any value that has to reach the command line",
  why: "The command line is parsed by a shell, so `;`, `&&` or `$(…)` in an interpolated value is a second command with the process's permissions.",
};

const PATH_FROM_REQUEST: BugRuleSpec = {
  id: "BUG-003",
  slug: "bugs/path-from-request",
  title: "File path built from request input",
  severity: "high",
  catches: "A filesystem path assembled from request data without a containment check",
  fix: "Resolve the path against a fixed root and reject the request unless the resolved path is still inside that root",
  why: "`..` in the value walks out of the directory the code meant to read, which turns a file read into a read of `/etc/passwd` or the app's own `.env`.",
};

const ENV_AS_COMMAND: BugRuleSpec = {
  id: "BUG-004",
  slug: "bugs/environment-as-command",
  title: "Environment variable executed",
  severity: "high",
  catches: "A shell call whose command or arguments come straight from an environment variable",
  fix: "Keep the command a constant in the code and let the environment supply values, not programs",
  why: "Whoever can set that variable — a CI variable, a `.env` file, a compromised parent process — chooses what runs.",
};

export const BUG_RULES: readonly Rule[] = [
  bugRule(SQL_FROM_STRINGS),
  bugRule(SHELL_FROM_STRINGS),
  bugRule(PATH_FROM_REQUEST),
  bugRule(ENV_AS_COMMAND),
];
