/**
 * Shared plumbing for the packs that read added lines with a pattern table.
 *
 * Five of these packs landed in one release (web, python, android, bugs, env) and each of them asks
 * the same question in a different vocabulary: "does an added line, in a file that ships, contain
 * this shape?". Written once, the answer is one pass over the diff per pack and one place to reason
 * about the noise — tests quote dangerous lines on purpose, docs describe them, fixtures contain
 * them, and a comment mentions them. None of those four is a finding, so all four are skipped here
 * rather than re-litigated by every rule.
 */

import type { Category, DraftFinding, Rule, RuleContext, Severity } from "@repo-doctor/core";
import { commentBody, filesToScan, isCode, isData, isFixture, isProse, isTest } from "./files.js";

export interface LinePattern {
  /** The rule the hit belongs to (`WEB-001`). */
  id: string;
  re: RegExp;
  /** Capture group holding the thing the `accept` predicate inspects (defaults to group 1). */
  capture?: number;
  /**
   * Extra predicate on the captured value and the whole line. A sink assigned a string literal is
   * not a sink: `el.innerHTML = "<b>done</b>"` is how every progress message is written.
   */
  accept?: (value: string, text: string) => boolean;
}

export interface LineHit {
  ruleId: string;
  file: string;
  line: number;
  text: string;
  match: RegExpMatchArray;
  /** The captured value, trimmed, for the finding's `why`. */
  evidence: string;
}

export interface LineScan {
  key: string;
  patterns: readonly LinePattern[];
  /** Files the pack reads. Defaults to code that ships: not tests, fixtures, prose or data. */
  keep?: (path: string) => boolean;
}

const CACHE = new WeakMap<RuleContext, Map<string, Promise<LineHit[]>>>();

/** Prose, fixtures and tests quote the hazard on purpose; they are not the code under review. */
export function shipsAsCode(path: string): boolean {
  return isCode(path) && !isTest(path) && !isFixture(path) && !isProse(path) && !isData(path);
}

/**
 * One pass over the added lines, memoised per context: a pack of eight rules asks one question, and
 * the answer cannot change inside a pass. The first pattern that matches a line wins, so a line
 * that is both an `eval` and a `new Function` is reported once.
 */
export function scanAddedLines(ctx: RuleContext, scan: LineScan): Promise<LineHit[]> {
  let perContext = CACHE.get(ctx);
  if (perContext === undefined) {
    perContext = new Map();
    CACHE.set(ctx, perContext);
  }
  const cached = perContext.get(scan.key);
  if (cached !== undefined) return cached;

  const work = (async (): Promise<LineHit[]> => {
    const hits: LineHit[] = [];
    const keep = scan.keep ?? shipsAsCode;

    for (const file of await filesToScan(ctx, keep)) {
      for (const added of file.lines) {
        const text = added.text;
        if (text.trim() === "") continue;
        if (commentBody(text) !== null) continue;
        // A block comment's body starts with `*`, and prose about a sink reads exactly like the sink
        // to a pattern. `/* …` is caught above; this is the rest of the block.
        if (/^\s*(?:\*|\*\/)/.test(text)) continue;

        for (const pattern of scan.patterns) {
          // A fresh `lastIndex` per line: a `/g` pattern is stateful across calls.
          pattern.re.lastIndex = 0;
          const match = pattern.re.exec(text);
          if (match === null) continue;

          const captured = (match[pattern.capture ?? 1] ?? "").trim();
          if (pattern.accept !== undefined && !pattern.accept(captured, text)) continue;

          hits.push({
            ruleId: pattern.id,
            file: file.path,
            line: added.line,
            text,
            match,
            evidence: captured,
          });
          break;
        }
      }
    }

    return hits;
  })();

  perContext.set(scan.key, work);
  return work;
}

export interface LineRuleSpec {
  id: string;
  slug: string;
  title: string;
  category: Category;
  severity: Severity;
  confidence?: "high" | "medium" | "low";
  tier?: 1 | 2 | 3;
  agentSensitive?: boolean;
  /** One sentence, shown in `docs/Rules.md` under "Catches", no trailing period. */
  catches: string;
  /** One sentence, the concrete next step. */
  fix: string;
  /** Why the pattern is a problem, in one or two sentences. */
  why: string;
}

/**
 * A rule whose whole detection is "a line matched". The scan runs once per pack; each rule filters
 * the hits it owns, which is what makes the eight web rules cost one walk of the diff.
 */
export function lineRule(
  spec: LineRuleSpec,
  hits: (ctx: RuleContext) => Promise<LineHit[]>,
): Rule {
  return {
    id: spec.id,
    slug: spec.slug,
    title: spec.title,
    category: spec.category,
    severity: spec.severity,
    confidence: spec.confidence ?? "high",
    passes: ["commit", "pr", "scheduled", "manual", "local"],
    scope: "added-lines",
    cost: "fast",
    needs: [],
    tier: spec.tier ?? 2,
    ...(spec.agentSensitive === undefined ? {} : { agentSensitive: spec.agentSensitive }),
    docs: { catches: spec.catches, fix: spec.fix },
    async detect(ctx) {
      const findings: DraftFinding[] = [];
      for (const hit of await hits(ctx)) {
        if (hit.ruleId !== spec.id) continue;
        findings.push({
          ruleId: spec.id,
          legacyId: spec.slug,
          category: spec.category,
          severity: spec.severity,
          confidence: spec.confidence ?? "high",
          file: hit.file,
          line: hit.line,
          title: spec.title,
          why: spec.why,
          fixHint: spec.fix,
          lineText: hit.text,
        });
      }
      return findings;
    },
  };
}

/**
 * The statement a line belongs to, as far as it can be known.
 *
 * A call is often written across lines — `res.cookie("session", token, {` on one, `httpOnly: true`
 * on the next — and a rule that only reads the matched line would call every correctly written
 * cookie insecure. Reads the whole file and stops at the line where the parentheses balance, which
 * is exact for a call and harmless for anything else. Falls back to the added lines when the host
 * cannot read the file (a diff view can, so this is a rare corner).
 */
export async function statementAt(
  ctx: RuleContext,
  file: string,
  line: number,
  maxLines = 12,
): Promise<string> {
  const text = await ctx.view.read(file);
  if (text === null) {
    const added = await ctx.view.added(file);
    const from = added.findIndex((entry) => entry.line === line);
    if (from === -1) return "";
    return joinUntilBalanced(
      added.slice(from).map((entry) => entry.text),
      maxLines,
    );
  }

  const bodies = text.split(/\r?\n/).slice(line - 1);
  return joinUntilBalanced(bodies, maxLines);
}

function joinUntilBalanced(bodies: readonly string[], maxLines: number): string {
  const kept: string[] = [];
  let depth = 0;
  let opened = false;
  for (const body of bodies.slice(0, maxLines)) {
    kept.push(body);
    for (const character of body) {
      if (character === "(" || character === "{" || character === "[") {
        depth += 1;
        opened = true;
      } else if (character === ")" || character === "}" || character === "]") {
        depth -= 1;
      }
    }
    if (!opened || depth <= 0) break;
  }
  return kept.join("\n");
}

/** A double-quoted, single-quoted or backtick string with nothing interpolated into it. */
export function isPlainLiteral(value: string): boolean {
  const text = value.trim();
  const quote = text[0];
  if (quote === undefined) return false;

  if (quote === "`") {
    const end = closingBacktick(text);
    if (end === -1) return false;
    const body = text.slice(1, end);
    if (body.includes("${")) return false;
    return isStatementEnd(text.slice(end + 1));
  }

  if (quote !== '"' && quote !== "'") return false;

  let index = 1;
  while (index < text.length) {
    const character = text[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === quote) break;
    index += 1;
  }
  if (index >= text.length) return false;
  return isStatementEnd(text.slice(index + 1));
}

/** After a literal only these may follow: nothing, or the punctuation that ends the argument. */
function isStatementEnd(rest: string): boolean {
  return /^[\s;,)}\]\u0026|]*$/.test(rest);
}

function closingBacktick(text: string): number {
  let index = 1;
  while (index < text.length) {
    const character = text[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === "`") return index;
    if (character === "$" && text[index + 1] === "{") {
      const end = text.indexOf("}", index);
      if (end === -1) return -1;
      index = end + 1;
      continue;
    }
    index += 1;
  }
  return -1;
}

/** `f"SELECT … {name}"`, `"… %s" % name`, `"…{}".format(name)` — a query with data inside it. */
export function isInterpolated(value: string): boolean {
  return /\$\{|\bf["']|\bf"|\bF"|["']\s*%\s*[A-Za-z_(]|\.format\s*\(|\+\s*[A-Za-z_$[(]/.test(value);
}
