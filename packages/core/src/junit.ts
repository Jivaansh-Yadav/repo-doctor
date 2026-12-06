/**
 * JUnit XML, read back into numbers a person can act on.
 *
 * The test runner already knows how many tests passed; what CI does with that knowledge is usually
 * nothing but a log line. Parsing the report turns it into a check run with a count in the title, a
 * job summary with the failures first, and annotations on the lines that broke. No dependency: a
 * JUnit file is a shallow tree of three tags, and a parser that only understands those is easier to
 * trust than a library that silently accepts anything.
 */

export interface JunitCase {
  /** The file the test lives in, as the runner wrote it. Used as the annotation's `file`. */
  file: string;
  name: string;
  seconds: number;
  status: "passed" | "failed" | "skipped";
  /** The assertion message, first line only: the stack is for the log, not for a table cell. */
  message: string | null;
  /** The whole failure block, stack included; `junitAnnotations` reads the line number out of it. */
  detail: string | null;
}

export interface JunitSuite {
  name: string;
  tests: number;
  failed: number;
  skipped: number;
  seconds: number;
}

export interface JunitReport {
  tests: number;
  passed: number;
  failed: number;
  skipped: number;
  seconds: number;
  suites: JunitSuite[];
  failures: JunitCase[];
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
    return ENTITIES[body] ?? match;
  });
}

function attributes(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of text.matchAll(/([A-Za-z_:][-\w:.]*)\s*=\s*"([^"]*)"/g)) {
    if (match[1] !== undefined && match[2] !== undefined) found[match[1]] = decode(match[2]);
  }
  return found;
}

function number(value: string | undefined): number {
  const parsed = Number.parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

/** ANSI colour, which the runner leaves in the stack and which no reader wants to see. */
function stripAnsi(text: string): string {
  // Built per call on purpose: a module-level `new RegExp` is a side effect esbuild cannot prove
  // away, and it would ride along in the Action bundle, which never reads a JUnit file.
  return text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
}

/** The first line of a message, with the runner's colour stripped out. */
function firstLine(text: string | undefined): string | null {
  if (text === undefined) return null;
  const line = stripAnsi(text).split("\n").map((part) => part.trim()).find((part) => part !== "");
  return line === undefined ? null : line;
}

/**
 * Reads a file written by `--reporter=junit`. It tolerates the shapes different runners emit: a
 * `testsuites` wrapper or a bare list of `testsuite`, self-closing `testcase` tags, and `error`
 * standing in for `failure` (some runners use it for a test that threw).
 */
export function parseJunit(xml: string): JunitReport {
  const suites: JunitSuite[] = [];
  const failures: JunitCase[] = [];
  let tests = 0;
  let failed = 0;
  let skipped = 0;
  let seconds = 0;

  for (const suiteMatch of xml.matchAll(/<testsuite\b([^>]*)>([\s\S]*?)<\/testsuite>/g)) {
    const suiteAttributes = attributes(suiteMatch[1] ?? "");
    const body = suiteMatch[2] ?? "";
    const name = suiteAttributes.name ?? "tests";
    const suiteSeconds = number(suiteAttributes.time);
    let caseSeconds = 0;
    let suiteTests = 0;
    let suiteFailed = 0;
    let suiteSkipped = 0;

    for (const caseMatch of body.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
      const caseAttributes = attributes(caseMatch[1] ?? "");
      const inner = caseMatch[2] ?? "";
      const oneCase = number(caseAttributes.time);
      caseSeconds += oneCase;
      suiteTests += 1;
      tests += 1;

      const failureMatch = /<(failure|error)\b([^>]*)>([\s\S]*?)<\/\1>/.exec(inner);
      const isSkipped = /<skipped\b/.test(inner);
      const base: JunitCase = {
        file: caseAttributes.classname ?? caseAttributes.file ?? name,
        name: caseAttributes.name ?? "unnamed test",
        seconds: oneCase,
        status: "passed",
        message: null,
        detail: null,
      };

      if (failureMatch !== null) {
        const failureAttributes = attributes(failureMatch[2] ?? "");
        const block = stripAnsi(decode(failureMatch[3] ?? ""));
        base.status = "failed";
        base.message = firstLine(failureAttributes.message) ?? firstLine(block);
        base.detail = `${firstLine(failureAttributes.message) ?? ""}\n${block}`.trim();
        suiteFailed += 1;
        failed += 1;
        failures.push(base);
      } else if (isSkipped) {
        base.status = "skipped";
        suiteSkipped += 1;
        skipped += 1;
      }

      seconds += oneCase;
    }

    // Some runners write a suite time that excludes the cases; the larger of the two is honest.
    suites.push({ name, tests: suiteTests, failed: suiteFailed, skipped: suiteSkipped, seconds: Math.max(suiteSeconds, caseSeconds) });
  }

  // The wrapper's time is wall clock for the whole run, hooks included: a better number than the sum
  // of the cases, which misses setup and teardown.
  const wall = number(attributes(/<testsuites\b([^>]*)>/.exec(xml)?.[1] ?? "").time);
  return { tests, passed: tests - failed - skipped, failed, skipped, seconds: wall > 0 ? wall : seconds, suites, failures };
}

function percent(value: number, total: number): string {
  if (total <= 0) return "0%";
  return `${Math.round((value / total) * 100)}%`;
}

function clock(seconds: number): string {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

const MAX_ROWS = 10;
const MAX_FAILURES = 15;

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

function trim(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

/** One line a reader can take in without opening anything: what ran, what broke, how long it took. */
export function junitHeadline(report: JunitReport): string {
  const parts = [`${report.passed}/${report.tests} passed`];
  if (report.failed > 0) parts.push(`${report.failed} failed`);
  if (report.skipped > 0) parts.push(`${report.skipped} skipped`);
  parts.push(clock(report.seconds));
  return parts.join(" · ");
}

/** The check run's title: GitHub shows this under the check name, so it has to read on its own. */
export function junitCheckTitle(report: JunitReport): string {
  if (report.tests === 0) return "No tests ran";
  if (report.failed === 0) return `${report.tests} tests passed in ${clock(report.seconds)}`;
  return `${report.failed} of ${report.tests} tests failed in ${clock(report.seconds)}`;
}

/**
 * The markdown that goes into a check run's summary or `$GITHUB_STEP_SUMMARY`.
 *
 * Failures come first and are listed in full: a summary that opens with a green percentage and
 * hides the three red tests at the bottom has optimized for the wrong reader.
 */
export function renderJunitSummary(report: JunitReport): string {
  const lines: string[] = ["### Test results", ""];

  if (report.tests === 0) {
    lines.push("The report contains no tests. Either nothing ran, or the reporter wrote an empty file.");
    return lines.join("\n");
  }

  lines.push(
    `**${report.passed} passed, ${report.failed} failed${report.skipped > 0 ? `, ${report.skipped} skipped` : ""}** in ${clock(report.seconds)} · ${percent(report.passed, report.tests)} green across ${report.suites.length} ${report.suites.length === 1 ? "file" : "files"}`,
    "",
  );

  if (report.failures.length > 0) {
    lines.push("| Test | File | Message |", "| --- | --- | --- |");
    for (const failure of report.failures.slice(0, MAX_FAILURES)) {
      lines.push(
        `| ${escapeCell(trim(failure.name, 90))} | \`${escapeCell(failure.file)}\` | ${escapeCell(trim(failure.message ?? "", 120))} |`,
      );
    }
    if (report.failures.length > MAX_FAILURES) {
      lines.push("", `…and ${report.failures.length - MAX_FAILURES} more failures in the log.`);
    }
    lines.push("");
  }

  const slowest = [...report.suites].filter((suite) => suite.tests > 0).sort((left, right) => right.seconds - left.seconds);
  const broken = report.suites.filter((suite) => suite.failed > 0);
  const table = broken.length > 0 ? broken : slowest.slice(0, MAX_ROWS);
  if (table.length > 0) {
    lines.push(broken.length > 0 ? "#### Files with failures" : "#### Slowest files", "");
    lines.push("| File | Tests | Failed | Time |", "| --- | --- | --- | --- |");
    for (const suite of table.slice(0, MAX_ROWS)) {
      lines.push(`| \`${escapeCell(suite.name)}\` | ${suite.tests} | ${suite.failed} | ${clock(suite.seconds)} |`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

export interface JunitAnnotation {
  file: string;
  line: number | null;
  message: string;
}

/**
 * `file:line` pairs for the failing tests, so the mistake shows up on the line someone has to edit.
 * The line comes from the stack the runner wrote, not from the test name.
 */
export function junitAnnotations(report: JunitReport): JunitAnnotation[] {
  return report.failures.map((failure) => {
    const fromStack = failure.detail === null ? null : /([\w./-]+\.(?:test|spec)\.[cm]?[jt]sx?):(\d+)/.exec(failure.detail);
    return {
      file: fromStack?.[1] ?? failure.file,
      line: fromStack?.[2] === undefined ? null : Number.parseInt(fromStack[2], 10),
      message: truncateMessage(failure.message ?? failure.name),
    };
  });
}

function truncateMessage(message: string): string {
  const clean = message.replace(/\r?\n/g, " ").trim();
  return clean.length <= 300 ? clean : `${clean.slice(0, 299)}…`;
}
