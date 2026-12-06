/**
 * The GitHub side of a scan: which workflows run in this repository, and what CI said about the
 * commit the last scan read.
 *
 * None of this is stored by repo-doctor — it belongs to GitHub and changes by the hour — so the
 * panel reads it live with the reader's own token. Without a token it says so and offers the field,
 * instead of rendering an empty card that looks broken.
 */

import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  fetchChecks,
  fetchWorkflows,
  forgetGitHubToken,
  readGitHubToken,
  saveGitHubToken,
  type CheckResult,
  type WorkflowRun,
} from "../api.js";
import { duration, plural, relativeTime, shortSha } from "../format.js";
import { mockCi } from "../mock.js";
import { MicroLabel, Pill, Skeleton } from "./ui.js";

type ConclusionTone = "good" | "bad" | "neutral" | "warn";

const CONCLUSION_TONE: Readonly<Record<string, ConclusionTone>> = {
  success: "good",
  failure: "bad",
  timed_out: "bad",
  startup_failure: "bad",
  cancelled: "neutral",
  skipped: "neutral",
  stale: "neutral",
  neutral: "neutral",
  action_required: "warn",
};

const CONCLUSION_LABEL: Readonly<Record<string, string>> = {
  success: "passed",
  failure: "failed",
  timed_out: "timed out",
  startup_failure: "did not start",
  cancelled: "cancelled",
  skipped: "skipped",
  stale: "stale",
  neutral: "neutral",
  action_required: "needs a person",
};

function toneOf(conclusion: string | null, status: string): ConclusionTone {
  if (conclusion === null) return status === "completed" ? "neutral" : "warn";
  return CONCLUSION_TONE[conclusion] ?? "neutral";
}

function labelOf(conclusion: string | null, status: string): string {
  if (conclusion === null) return status === "completed" ? "no verdict" : status.replace(/_/g, " ");
  return CONCLUSION_LABEL[conclusion] ?? conclusion.replace(/_/g, " ");
}

function tally(checks: readonly CheckResult[]): {
  green: number;
  failed: number;
  total: number;
  tone: ConclusionTone;
} {
  const green = checks.filter((check) => check.conclusion === "success").length;
  const failed = checks.filter((check) => toneOf(check.conclusion, check.status) === "bad").length;
  const waiting = checks.some((check) => check.status !== "completed");
  return {
    green,
    failed,
    total: checks.length,
    tone: failed > 0 ? "bad" : waiting ? "warn" : green === checks.length ? "good" : "neutral",
  };
}

/** Failures first: a list that buries the red row under four green ones is worse than no list. */
function byTrouble(left: CheckResult, right: CheckResult): number {
  const rank = (check: CheckResult): number => {
    if (toneOf(check.conclusion, check.status) === "bad") return 0;
    if (check.conclusion !== "success") return 1;
    return 2;
  };
  return rank(left) - rank(right);
}

/** Joins the parts of a row's second line, dropping the ones the API did not give us. */
function meta(...parts: Array<string | null>): string {
  return parts.filter((part): part is string => part !== null && part !== "").join(" · ");
}

function Row({
  name,
  meta,
  aside,
  detail,
  tone,
  label,
  url,
}: {
  name: string;
  /** Left of the second line: what ran, and where. */
  meta: string;
  /** Right of the second line, always visible: when it ran, or how long it took. */
  aside: string;
  detail: string | null;
  tone: ConclusionTone;
  label: string;
  url: string | null;
}) {
  const body = (
    <>
      <span className={`ci-dot ci-dot--${tone}`} aria-hidden="true" />
      <span className="ci-name" title={name}>
        {name}
      </span>
      <span className={`ci-chip ci-chip--${tone}`}>{label}</span>
      <span className="ci-meta" title={meta}>
        {meta}
      </span>
      <span className="ci-aside">{aside}</span>
      {detail === null ? null : <span className="ci-detail">{detail}</span>}
    </>
  );
  return (
    <li className="ci-row">
      {url === null ? (
        <div className="ci-line">{body}</div>
      ) : (
        <a className="ci-line" href={url} target="_blank" rel="noreferrer">
          {body}
        </a>
      )}
    </li>
  );
}

function WorkflowList({ runs }: { runs: readonly WorkflowRun[] }) {
  if (runs.length === 0) {
    return (
      <p className="ci-empty">
        No workflow runs. This repository has no GitHub Actions history, or the token cannot see it.
      </p>
    );
  }
  return (
    <ul className="ci-list">
      {runs.map((run) => (
        <Row
          key={`${run.name}-${run.id}`}
          name={run.name}
          meta={meta(run.event.replace(/_/g, " "), run.branch, run.seconds === null ? null : duration(run.seconds))}
          aside={relativeTime(run.startedAt)}
          detail={null}
          tone={toneOf(run.conclusion, run.status)}
          label={labelOf(run.conclusion, run.status)}
          url={run.url}
        />
      ))}
    </ul>
  );
}

function CheckList({ checks }: { checks: readonly CheckResult[] }) {
  const summary = tally(checks);
  return (
    <>
      <p className="ci-tally">
        <strong className={summary.tone === "bad" ? "tone-text-bad" : "tone-text-good"}>
          {summary.green} of {summary.total}
        </strong>{" "}
        green
        {summary.failed === 0 ? "" : ` · ${summary.failed} ${plural(summary.failed, "failure")}`}
      </p>
      <ul className="ci-list">
        {[...checks].sort(byTrouble).map((check) => (
          <Row
            key={check.id}
            name={check.name}
            meta={check.app ?? "GitHub"}
            aside={check.seconds === null ? "" : duration(check.seconds)}
            detail={check.detail}
            tone={toneOf(check.conclusion, check.status)}
            label={labelOf(check.conclusion, check.status)}
            url={check.url}
          />
        ))}
      </ul>
    </>
  );
}

interface CiData {
  workflows: WorkflowRun[];
  checks: CheckResult[];
  /** Set when the workflows came back but the checks did not: one failing half must not hide the other. */
  checksError: string | null;
}

const PERMISSION_HINT = "It needs read access to this repository's actions and checks.";

export function CiPanel({
  fullName,
  commitSha,
  sample,
}: {
  fullName: string;
  /** The commit the last full scan read; the checks block is about that commit. */
  commitSha: string | null;
  sample: boolean;
}) {
  const [token, setToken] = useState(readGitHubToken);
  const [draft, setDraft] = useState("");
  const [asking, setAsking] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CiData | null>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (sample) {
      setData({ ...mockCi(fullName), checksError: null });
      setLoading(false);
      setError(null);
      return;
    }
    if (token === "") {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const checks =
      commitSha === null
        ? Promise.resolve<CheckResult[]>([])
        : fetchChecks(token, fullName, commitSha, controller.signal);
    Promise.allSettled([fetchWorkflows(token, fullName, controller.signal), checks]).then(([runs, results]) => {
      if (!live.current || controller.signal.aborted) return;
      setLoading(false);
      if (runs.status === "rejected") {
        const problem = runs.reason;
        setData(null);
        setError(problem instanceof ApiError ? problem.message : "GitHub could not be reached from this browser.");
        return;
      }
      setData({
        workflows: runs.value,
        checks: results.status === "fulfilled" ? results.value : [],
        checksError:
          results.status === "rejected"
            ? results.reason instanceof ApiError
              ? results.reason.message
              : "GitHub could not be reached from this browser."
            : null,
      });
    });
    return () => controller.abort();
  }, [sample, token, fullName, commitSha, attempt]);

  function connect(event: React.FormEvent) {
    event.preventDefault();
    const value = draft.trim();
    if (value === "") return;
    saveGitHubToken(value);
    setToken(value);
    setDraft("");
    setAsking(false);
    setAttempt((count) => count + 1);
  }

  function reset() {
    forgetGitHubToken();
    setToken("");
    setData(null);
    setError(null);
    setAsking(true);
  }

  return (
    <div className="ci">
      {sample ? (
        <p className="ci-note">
          <Pill tone="warn">Sample</Pill> A real scan reads this from GitHub with the reader's token. These rows are
          made up, like the rest of the sample estate.
        </p>
      ) : null}

      {!sample && token === "" && !loading ? (
        <div className="ci-gate">
          <div>
            <p className="ci-gate-title">Workflows and test results live in GitHub.</p>
            <p className="muted small">
              repo-doctor stores what its own scans found; the pipeline behind the commit is GitHub's. Read it here
              with a token that stays in this tab and never reaches this dashboard's server.
            </p>
          </div>
          {asking ? (
            <form className="add-form" onSubmit={connect}>
              <label className="field">
                <span className="field-label">Token with read access to this repository</span>
                <div className="field-row">
                  <input
                    type="password"
                    value={draft}
                    placeholder="github_pat_…"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <button type="submit" className="button" disabled={draft.trim() === ""}>
                    Read
                  </button>
                </div>
              </label>
              <p className="field-note">Read access to this repository&apos;s actions and checks. It is not stored on any server.</p>
            </form>
          ) : (
            <button type="button" className="button button--ghost button--small" onClick={() => setAsking(true)}>
              Read from GitHub
            </button>
          )}
        </div>
      ) : null}

      {loading ? <Skeleton rows={4} /> : null}

      {!loading && error !== null ? (
        <div className="ci-gate" role="alert">
          <div>
            <p className="ci-gate-title">GitHub did not answer</p>
            <p className="muted small">
              {error} {PERMISSION_HINT}
            </p>
          </div>
          <div className="ci-gate-actions">
            <button type="button" className="button button--ghost button--small" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
            <button type="button" className="link" onClick={reset}>
              Use a different token
            </button>
          </div>
        </div>
      ) : null}

      {!loading && error === null && data !== null ? (
        <div className="ci-columns">
          <div className="ci-col">
            <MicroLabel>
              {data.workflows.length} {plural(data.workflows.length, "workflow")}
            </MicroLabel>
            <WorkflowList runs={data.workflows} />
          </div>
          <div className="ci-col">
            <MicroLabel>
              {commitSha === null ? "Checks" : `Checks on ${shortSha(commitSha)}`}
            </MicroLabel>
            {data.checksError !== null ? (
              <p className="ci-empty">
                GitHub returned the workflows but not the checks: {data.checksError} {PERMISSION_HINT}
              </p>
            ) : data.checks.length === 0 ? (
              <p className="ci-empty">
                {commitSha === null
                  ? "No full scan yet, so there is no commit to check."
                  : "GitHub reported no checks on this commit. It may predate CI, or run in another service."}
              </p>
            ) : (
              <CheckList checks={data.checks} />
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
