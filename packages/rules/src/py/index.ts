/**
 * The Python pack.
 *
 * The four shapes here are the ones every Python security course opens with, and all four are still
 * shipped every week: `yaml.load` without a loader, a pickle from a request body, `shell=True` on a
 * command built from strings, and the framework's debug server left on. They are pattern rules on
 * purpose — no type inference, no scope analysis — because a hit is worth reading even when the
 * value it flags turns out to be trusted, and the fix is local.
 */

import type { DraftFinding, Rule, RuleContext, Severity } from "@repo-doctor/core";
import { baseName, extensionOf, isTest } from "../files.js";
import {
  isPlainLiteral,
  lineRule,
  scanAddedLines,
  statementAt,
  type LineHit,
  type LinePattern,
} from "../lines.js";

interface PyRuleSpec {
  id: string;
  slug: string;
  title: string;
  severity: Severity;
  catches: string;
  fix: string;
  why: string;
}

const DYNAMIC = (value: string): boolean => !isPlainLiteral(value);

/** `eval("1 + 1")` is a unit test; `exec(source)` is the product. A literal is not a hole. */
const PYTHON = (path: string): boolean => {
  const extension = extensionOf(path);
  if (extension !== ".py" && extension !== ".pyi") return false;
  if (isTest(path)) return false;
  if (/(^|\/)(fixtures?|testdata|examples?)\//.test(path)) return false;
  return baseName(path) !== "conftest.py";
};

const PATTERNS: readonly LinePattern[] = [
  {
    id: "PYT-001",
    re: /\byaml\s*\.\s*(?:load|load_all)\s*\(\s*([^;]+)$/,
    accept: (value) => !/(SafeLoader|CSafeLoader|Loader\s*=\s*(?:yaml\s*\.\s*)?(?:CSafe|Safe))/.test(value),
  },
  {
    id: "PYT-002",
    re: /\b(?:pickle|cPickle|dill)\s*\.\s*(?:load|loads)\s*\(/,
  },
  {
    id: "PYT-004",
    re: /\b(?:app|application|server)\s*\.\s*run\s*\([^)]*\bdebug\s*=\s*True/,
  },
  {
    id: "PYT-004",
    re: /^\s*(?:DEBUG|FLASK_DEBUG|DEV_MODE)\s*=\s*True\b/,
  },
  {
    id: "PYT-005",
    re: /\bos\s*\.\s*(?:system|popen)\s*\(\s*([^;]+)$/,
    accept: DYNAMIC,
  },
  {
    id: "PYT-005",
    re: /\b(?:eval|exec)\s*\(\s*([^;]+)$/,
    accept: DYNAMIC,
  },
  {
    id: "PYT-003",
    re: /\bsubprocess\s*\.\s*(?:run|call|check_call|check_output|Popen|getoutput|getstatusoutput)\s*\(/,
  },
];

function pyRule(spec: PyRuleSpec): Rule {
  return lineRule({ ...spec, category: "python" }, hits);
}

function hits(ctx: RuleContext): Promise<LineHit[]> {
  return scanAddedLines(ctx, { key: "python", patterns: PATTERNS, keep: PYTHON });
}

function finding(hit: LineHit, spec: PyRuleSpec, why: string): DraftFinding {
  return {
    ruleId: spec.id,
    legacyId: spec.slug,
    category: "python",
    severity: spec.severity,
    confidence: "high",
    file: hit.file,
    line: hit.line,
    title: spec.title,
    why,
    fixHint: spec.fix,
    lineText: hit.text,
  };
}

const YAML_LOAD: PyRuleSpec = {
  id: "PYT-001",
  slug: "python/unsafe-yaml-load",
  title: "YAML parsed into arbitrary objects",
  severity: "high",
  catches: "`yaml.load` without `SafeLoader`",
  fix: "Use `yaml.safe_load(data)`, or pass `Loader=yaml.SafeLoader` when the extra arguments are needed",
  why: "The default loader builds Python objects from the document, so a `!!python/object` tag in the input runs code in the parser.",
};

const PICKLE_LOAD: PyRuleSpec = {
  id: "PYT-002",
  slug: "python/unsafe-pickle-load",
  title: "Pickle deserialized from a stream",
  severity: "high",
  catches: "`pickle.load` or `pickle.loads` on data the process did not write itself",
  fix: "Send JSON instead, or sign the payload and verify the signature before unpickling it",
  why: "Unpickling is code execution by design; a payload controls which constructors the interpreter runs.",
};

const SHELL_TRUE: PyRuleSpec = {
  id: "PYT-003",
  slug: "python/subprocess-shell-true",
  title: "Command built as a string and run through a shell",
  severity: "critical",
  catches: "`subprocess` called with `shell=True` and a command it builds from values",
  fix: "Pass an argument list without `shell=True`, so the values are arguments rather than shell syntax",
  why: "With `shell=True` the command line is parsed by `/bin/sh`, so a semicolon or a `$(…)` in an interpolated value is a second command.",
};

const DEBUG_ON: PyRuleSpec = {
  id: "PYT-004",
  slug: "python/debug-server",
  title: "Framework debug mode left on",
  severity: "medium",
  catches: "`debug=True` on the development server or `DEBUG = True` in settings",
  fix: "Take debug mode from the environment and default it to false in the deployed configuration",
  why: "Debug mode answers with a traceback and an interactive console to whoever can reach the port — Werkzeug's console runs code, and Django lists every setting it knows.",
};

const SHELL_FROM_VALUE: PyRuleSpec = {
  id: "PYT-005",
  slug: "python/shell-from-value",
  title: "Value executed as a shell command",
  severity: "critical",
  catches: "`os.system`, `os.popen`, `eval` or `exec` called with a variable",
  fix: "Call the program directly with an argument list, and parse the value the code needs instead of evaluating it",
  why: "The string is handed to the shell or the interpreter, so whatever the value contains is executed with the process's permissions.",
};

/**
 * `shell=True` on its own is a style question; `shell=True` on a command with a hole in it is the
 * bug. The statement is read whole because the flag usually sits after the command on a later line.
 */
const shellTrue: Rule = {
  id: SHELL_TRUE.id,
  slug: SHELL_TRUE.slug,
  title: SHELL_TRUE.title,
  category: "python",
  severity: SHELL_TRUE.severity,
  confidence: "high",
  passes: ["commit", "pr", "scheduled", "manual", "local"],
  scope: "added-lines",
  cost: "fast",
  needs: [],
  tier: 1,
  docs: { catches: SHELL_TRUE.catches, fix: SHELL_TRUE.fix },
  async detect(ctx) {
    const findings: DraftFinding[] = [];

    for (const hit of await hits(ctx)) {
      if (hit.ruleId !== SHELL_TRUE.id) continue;

      const statement = await statementAt(ctx, hit.file, hit.line);
      const body = statement === "" ? hit.text : statement;
      if (!/\bshell\s*=\s*True\b/.test(body)) continue;
      if (!/\bf["']|\$\{|\bformat\s*\(|["']\s*\+|\+\s*[A-Za-z_]|%\s*[A-Za-z_(]/.test(body)) continue;

      findings.push(finding(hit, SHELL_TRUE, SHELL_TRUE.why));
    }

    return findings;
  },
};

export const PY_RULES: readonly Rule[] = [
  pyRule(YAML_LOAD),
  pyRule(PICKLE_LOAD),
  shellTrue,
  pyRule(DEBUG_ON),
  pyRule(SHELL_FROM_VALUE),
];
