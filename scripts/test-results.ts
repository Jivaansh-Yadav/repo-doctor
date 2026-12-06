/**
 * Test results, out of the JUnit file and into the places people look.
 *
 *   pnpm test:results reports/junit.xml              print the summary
 *   pnpm test:results reports/junit.xml --summary    append it to $GITHUB_STEP_SUMMARY
 *   pnpm test:results reports/junit.xml --check      also post a "test results" check run
 *   pnpm test:results reports/junit.xml --annotate   emit ::error:: lines for the failures
 *
 * In CI the three flags are used together, from a step marked `if: always()`: the test step fails
 * the job, and this step still has to explain what failed, on the lines that failed.
 *
 * The check run is written with the workflow's own token, for the pull request's head commit rather
 * than the merge commit GITHUB_SHA points at — a check on a commit nobody pushed is a check nobody
 * can open from the pull request.
 */

import { appendFileSync, readFileSync } from "node:fs";
import { junitAnnotations, junitCheckTitle, parseJunit, renderJunitSummary } from "../packages/core/src/index.js";

const argv = process.argv.slice(2);
const file = argv.find((argument) => !argument.startsWith("--"));
const flags = new Set(argv.filter((argument) => argument.startsWith("--")));

if (file === undefined) {
  console.error("usage: test-results <junit.xml> [--summary] [--check] [--annotate]");
  process.exit(1);
}

let xml: string;
try {
  xml = readFileSync(file, "utf8");
} catch {
  console.error(`test-results: cannot read ${file}`);
  // A missing report is a problem with the test step, which has already failed; this step must not
  // turn it into a second, more confusing failure.
  process.exit(0);
}

const report = parseJunit(xml);
const summary = renderJunitSummary(report);

if (!flags.has("--summary") && !flags.has("--check") && !flags.has("--annotate")) {
  console.log(summary);
}

if (flags.has("--summary")) {
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (target === undefined || target === "") {
    console.log(summary);
  } else {
    appendFileSync(target, `${summary}\n`);
  }
}

// GitHub stores ten annotations per step and silently drops the rest, so the ten that matter are
// sent and the remainder is counted instead of thrown away.
const ANNOTATION_LIMIT = 10;

if (flags.has("--annotate")) {
  const annotations = junitAnnotations(report);
  for (const annotation of annotations.slice(0, ANNOTATION_LIMIT)) {
    const location = annotation.line === null ? annotation.file : `${annotation.file},line=${annotation.line}`;
    console.log(`::error file=${location},title=Test failed::${annotation.message}`);
  }
  const dropped = annotations.length - ANNOTATION_LIMIT;
  if (dropped > 0) {
    console.log(
      `::notice title=Test failures not annotated::${dropped} more ${dropped === 1 ? "failure is" : "failures are"} in the summary, which lists every one.`,
    );
  }
}

if (flags.has("--check")) {
  await postCheck(report);
}

async function postCheck(results: ReturnType<typeof parseJunit>): Promise<void> {
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  if (token === undefined || token === "" || repository === undefined || repository === "") {
    console.error("test-results: GITHUB_TOKEN and GITHUB_REPOSITORY are not set; no check run posted");
    return;
  }

  let response: Response;
  try {
    response = await fetch(`https://api.github.com/repos/${repository}/check-runs`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({
        name: "test results",
        head_sha: headSha(),
        status: "completed",
        conclusion: results.failed > 0 ? "failure" : "success",
        output: {
          title: junitCheckTitle(results),
          summary: renderJunitSummary(results),
        },
      }),
    });
  } catch {
    console.error("test-results: GitHub could not be reached for the check run");
    return;
  }

  if (!response.ok) {
    // A fork's pull request gets a read-only token: no check run, and no reason to fail the step
    // that exists to explain the test failures.
    console.error(`test-results: GitHub answered ${response.status} for the check run`);
  }
}

/** The pull request's head when there is one, so the check lands on the branch people are reading. */
function headSha(): string {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath !== undefined && eventPath !== "") {
    try {
      const event = JSON.parse(readFileSync(eventPath, "utf8")) as {
        pull_request?: { head?: { sha?: string } };
      };
      const sha = event.pull_request?.head?.sha;
      if (sha !== undefined && sha !== "") return sha;
    } catch {
      // Fall through to GITHUB_SHA: a malformed event must not stop the check.
    }
  }
  return process.env.GITHUB_SHA ?? "";
}
