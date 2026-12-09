/**
 * The connect screen: sign in, install the App, connect a terminal.
 *
 * Three steps, and the page always shows which one is next. That is the whole product story — a
 * repository is only visible once the App is installed on it, a score only exists once something has
 * been scanned, and a terminal only sees the same list once it has been approved — so hiding any of
 * the three behind a menu makes the empty dashboard look broken.
 */

import { useState, type ReactNode } from "react";
import type { Account, Me, RepoRow } from "../account.js";
import { approveCode, scanAndWait, signInUrl } from "../account.js";
import { Card, MicroLabel, Pill, Spinner } from "../components/ui.js";
import { Snippet } from "../components/Copy.js";
import { relativeTime } from "../format.js";

function scoreTone(score: number | null): "good" | "warn" | "bad" | "neutral" {
  if (score === null) return "neutral";
  if (score >= 90) return "good";
  if (score >= 70) return "warn";
  return "bad";
}

/**
 * What the row is doing about a repository that has never been scored. A finished scan can also
 * come back `partial` — the Worker read only part of the tree — so the row says so instead of
 * presenting a floor as a fact.
 */
type ScanState = "idle" | "queued" | "failed" | "partial";

function RepoLine({
  repo,
  scan,
  scanNote,
  onOpen,
  onScan,
}: {
  repo: RepoRow;
  scan: ScanState;
  scanNote: string | null;
  onOpen: (fullName: string) => void;
  onScan: (fullName: string) => void;
}) {
  const tone = scoreTone(repo.score);
  return (
    <li className="connect-repo">
      <button type="button" className="connect-repo-name" onClick={() => onOpen(repo.fullName)}>
        <span className="connect-repo-owner">{repo.owner}/</span>
        {repo.name}
        {repo.isPrivate ? <span className="connect-private">private</span> : null}
      </button>
      <span className={`connect-repo-score tone-text-${tone}`}>{repo.score ?? "—"}</span>
      <span className="connect-repo-meta">
        {repo.score !== null ? (
          <span className="muted small">
            {repo.findings ?? 0} open · {repo.scannedAt === null ? "date unknown" : relativeTime(repo.scannedAt)}
          </span>
        ) : scan === "queued" ? (
          <span className="muted small">scanning the default branch…</span>
        ) : scan === "failed" ? (
          <button
            type="button"
            className="link small"
            title={scanNote ?? undefined}
            onClick={() => onScan(repo.fullName)}
          >
            scan failed — try again
          </button>
        ) : scan === "partial" ? (
          <span className="muted small" title={scanNote ?? undefined}>
            partial scan · <button type="button" className="link small" onClick={() => onScan(repo.fullName)}>scan again</button>
          </span>
        ) : (
          <button type="button" className="link small" onClick={() => onScan(repo.fullName)}>
            not scanned — scan now
          </button>
        )}
      </span>
    </li>
  );
}

function TokenForm({ onToken }: { onToken: (token: string) => Promise<void> }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="connect-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (token.trim() === "") return;
        setBusy(true);
        setError(null);
        onToken(token.trim())
          .catch((problem: unknown) => setError(problem instanceof Error ? problem.message : "that did not work"))
          .finally(() => setBusy(false));
      }}
    >
      <label className="field-label" htmlFor="connect-token">
        Personal access token
      </label>
      <input
        id="connect-token"
        className="input"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder="ghp_… or github_pat_…"
        value={token}
        onChange={(event) => setToken(event.target.value)}
        disabled={busy}
      />
      <p className="muted small">
        Read access to repository metadata is enough. The token is exchanged for a session once and then forgotten:
        it is never stored on the server, so nothing here can be replayed against GitHub later.
      </p>
      {error === null ? null : <p className="form-error">{error}</p>}
      <button type="submit" className="button" disabled={busy || token.trim() === ""}>
        {busy ? "Checking…" : "Connect"}
      </button>
    </form>
  );
}

function Step({
  state,
  title,
  children,
}: {
  state: "done" | "next" | "later";
  title: string;
  children: ReactNode;
}) {
  return (
    <li className={state === "later" ? "" : `is-${state}`}>
      <span className="step-dot" aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        {state === "later" ? null : <span className="step-tag">{state}</span>}
        <p className="muted small">{children}</p>
      </div>
    </li>
  );
}

function Steps({ me, oauth }: { me: Me | null; oauth: boolean }) {
  const installed = me !== null && me.installations.length > 0;
  return (
    <ol className="connect-steps">
      <Step state={me === null ? "next" : "done"} title="Sign in">
        {me === null
          ? oauth
            ? "GitHub is the only account: no password, no email."
            : "A token this deployment can verify; it is dropped once your login is read."
          : `Signed in as ${me.user.login}.`}
      </Step>
      <Step
        state={me === null ? "later" : installed ? "done" : "next"}
        title="Install the GitHub App"
      >
        {installed
          ? `Installed on ${me!.installations.map((installation) => installation.account).join(", ")}.`
          : "Pick the repositories the App may read. Nothing is scanned until it is installed."}
      </Step>
      <Step state={installed ? "next" : "later"} title="Connect your terminal">
        <code>npx repo-doctor-cli login</code> prints a code; approve it here and the CLI shows the same scores.
      </Step>
    </ol>
  );
}

function SignInCard({ account, me }: { account: Account; me: Me | null }) {
  const { state } = account;
  const config = state.status === "connected" ? state.me.app : state.status === "anonymous" ? state.config : null;
  const oauth = config?.oauth === true;

  return (
    <Card title={me === null ? "Sign in" : "Your account"}>
      {me === null ? (
        <>
          {oauth ? (
            <>
              <a className="button connect-primary" href={signInUrl("/#/connect")}>
                Sign in with GitHub
              </a>
              <p className="muted small">
                The Worker exchanges the code server-side and keeps only your login and installations.
              </p>
            </>
          ) : (
            <p className="muted small">
              This deployment has no OAuth client configured yet, so a token is the only way in. It is exchanged for
              a session once and then dropped.
            </p>
          )}
          <details className={oauth ? "connect-fallback" : "connect-fallback connect-fallback--solo"}>
            <summary>{oauth ? "Use a personal access token instead" : "Sign in with a personal access token"}</summary>
            <TokenForm onToken={account.signIn} />
          </details>
        </>
      ) : (
        <div className="connect-user">
          <img className="connect-avatar" src={me.user.avatarUrl} alt="" width={44} height={44} />
          <div>
            <strong>{me.user.name ?? me.user.login}</strong>
            <p className="muted small">@{me.user.login}</p>
          </div>
          <Pill tone={me.installations.length === 0 ? "warn" : "good"}>
            {me.installations.length === 0 ? "App not installed" : "App installed"}
          </Pill>
        </div>
      )}
      <Steps me={me} oauth={oauth} />
    </Card>
  );
}

function RepositoriesCard({
  me,
  installUrl,
  onOpen,
  onRefresh,
}: {
  me: Me | null;
  installUrl: string;
  onOpen: (fullName: string) => void;
  onRefresh: () => Promise<void>;
}) {
  const [scans, setScans] = useState<Record<string, ScanState>>({});
  const [notes, setNotes] = useState<Record<string, string | null>>({});

  /** Ask for a scan, watch the row until a new pass lands, then let the page reload the account. */
  const startScan = async (fullName: string) => {
    setScans((current) => ({ ...current, [fullName]: "queued" }));
    let outcome = { state: "failed", message: "the scan did not start" } as {
      state: string;
      message: string | null;
    };
    try {
      outcome = await scanAndWait(fullName);
    } catch (error) {
      outcome = {
        state: "failed",
        message: error instanceof Error ? error.message : "the scan did not start",
      };
    }
    await onRefresh();
    setNotes((current) => ({ ...current, [fullName]: outcome.message }));
    setScans((current) => {
      const next = { ...current };
      if (outcome.state === "scored") delete next[fullName];
      else if (outcome.state === "partial") next[fullName] = "partial";
      else next[fullName] = "failed";
      return next;
    });
  };

  return (
    <Card
      title="Repositories"
      subtitle={me === null ? "Sign in to see yours" : "Everything the App can read, scored or not"}
      scroll
    >
      {me === null ? (
        <p className="muted small">
          No account yet. The public directory below still lists repositories other people scanned, so the dashboard is
          never a blank page.
        </p>
      ) : me.installations.length === 0 ? (
        <div className="connect-empty">
          <p className="muted">
            The App is not installed on any account yet. Install it, choose repositories, and they appear here on the
            next refresh.
          </p>
          <a className="button" href={installUrl} target="_blank" rel="noreferrer">
            Install the GitHub App
          </a>
        </div>
      ) : (
        me.installations.map((installation) => (
          <div key={installation.id} className="connect-installation">
            <div className="connect-installation-head">
              <MicroLabel>{installation.account}</MicroLabel>
              <span className="muted small">
                {installation.repositories.length} repositor{installation.repositories.length === 1 ? "y" : "ies"}
              </span>
            </div>
            {installation.repositories.length === 0 ? (
              <p className="muted small">
                The installation grants no repositories. Edit it on GitHub to pick some.
              </p>
            ) : (
              <ul className="connect-repos">
                {[...installation.repositories]
                  .sort((left, right) => left.name.localeCompare(right.name))
                  .map((repo) => (
                    <RepoLine
                      key={repo.fullName}
                      repo={repo}
                      scan={scans[repo.fullName] ?? "idle"}
                      scanNote={notes[repo.fullName] ?? null}
                      onOpen={onOpen}
                      onScan={(fullName) => void startScan(fullName)}
                    />
                  ))}
              </ul>
            )}
          </div>
        ))
      )}
    </Card>
  );
}

/**
 * `/connect`: the account page. Three surfaces answer three questions — who you are, what the App can
 * read, and which machine is asking — and each card is written to be the only one a person needs
 * that day.
 */
export function ConnectView({ account, onOpen }: { account: Account; onOpen: (fullName: string) => void }) {
  const { state } = account;

  if (state.status === "unknown") {
    return (
      <div className="report-loading">
        <Spinner label="Checking the account" />
      </div>
    );
  }

  const me = state.status === "connected" ? state.me : null;
  const config = state.status === "connected" ? state.me.app : state.config;
  const installUrl = config?.installUrl ?? "https://github.com/apps/repo-doctor-app/installations/new";
  const totals = me?.totals ?? { repositories: 0, scanned: 0, findings: 0 };

  return (
    <div className="connect">
      <header className="page-head">
        <div>
          <MicroLabel>Account</MicroLabel>
          <h1 className="page-title">Connect</h1>
          <p className="lede">
            {me === null
              ? "Sign in once and the dashboard, the GitHub App and the CLI share one account."
              : `${totals.repositories} repositories across ${me.installations.length} installation${
                  me.installations.length === 1 ? "" : "s"
                }, ${totals.scanned} scanned.`}
          </p>
        </div>
        {me === null ? null : (
          <div className="page-actions connect-actions">
            <a className="button button--ghost" href={installUrl} target="_blank" rel="noreferrer">
              {me.installations.length === 0 ? "Install the App" : "Add repositories"}
            </a>
            <button type="button" className="link" onClick={() => void account.refresh({ fresh: true })}>
              Refresh
            </button>
            <button type="button" className="link" onClick={() => void account.signOutNow()}>
              Sign out
            </button>
          </div>
        )}
      </header>

      <div className="connect-grid">
        <SignInCard account={account} me={me} />
        <RepositoriesCard
          me={me}
          installUrl={installUrl}
          onOpen={onOpen}
          onRefresh={() => account.refresh({ fresh: true })}
        />

        <Card title="Terminal" subtitle="The same account, without pasting a token into your shell history">
          <p className="muted">
            <code>npx repo-doctor-cli login</code> prints a code and the URL of this page. Approving it there mints a
            token that lives in <code>~/.config/repo-doctor/credentials.json</code> with mode 600.
          </p>
          <Snippet
            label="Terminal"
            value={"npx repo-doctor-cli login\nnpx repo-doctor-cli status   # same scores as this page"}
          />
          <p className="muted small">
            Revoke it with <code>repo-doctor logout</code>. The token is stored hashed at the Worker, so a copy of that
            file is not a copy of your access.
          </p>
        </Card>

        <Card title="CI" subtitle="Or skip the account entirely and run the Action">
          <p className="muted">
            The Action needs no installation and no token of ours: it runs the same engine inside your workflow on
            GitHub's minutes.
          </p>
          <Snippet label="GitHub Actions" value={"- uses: Jivaansh-Yadav/repo-doctor@v1\n  with:\n    fail-on: high"} />
        </Card>
      </div>
    </div>
  );
}

/** Group a pasted code as `XXXX-XXXX` while it is half typed, so a phone keyboard does not fight it. */
function formatCode(raw: string): string {
  const clean = raw
    .toUpperCase()
    .split("")
    .filter((character) => /[A-Z0-9]/.test(character))
    .join("")
    .slice(0, 8);
  return clean.length > 4 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

/** `/cli`: the page a terminal's verification URI points at. */
export function CliApprovalView({ account }: { account: Account }) {
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("cli");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ login: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { state } = account;

  if (state.status === "unknown") {
    return (
      <div className="report-loading">
        <Spinner label="Checking the account" />
      </div>
    );
  }

  const head = (
    <header className="page-head">
      <div>
        <MicroLabel>Terminal</MicroLabel>
        <h1 className="page-title">Approve a terminal</h1>
        <p className="lede">
          A code is the same account without the password dance: approve it once here, and{" "}
          <code>repo-doctor status</code> reads exactly what this dashboard reads.
        </p>
      </div>
    </header>
  );

  if (state.status !== "connected") {
    return (
      <div className="connect connect-narrow">
        {head}
        <Card title="Sign in first" subtitle="Only a person can approve a machine">
          <p className="muted">
            A terminal asked to connect. Sign in with the account that owns the repositories it should see, then paste the
            code it printed.
          </p>
          <div className="connect-actions">
            {state.config?.oauth === true ? (
              <a className="button" href={signInUrl("/#/cli")}>
                Sign in with GitHub
              </a>
            ) : (
              <a className="button" href="#/connect">
                Connect an account
              </a>
            )}
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="connect connect-narrow">
      {head}
      <Card title="Enter the code" subtitle={`Signed in as ${state.me.user.login}`}>
        {result === null ? (
          <form
            className="connect-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (code.trim() === "") return;
              setBusy(true);
              setError(null);
              approveCode(code.trim(), label.trim() || "cli")
                .then(setResult)
                .catch((problem: unknown) => setError(problem instanceof Error ? problem.message : "that did not work"))
                .finally(() => setBusy(false));
            }}
          >
            <label className="field-label" htmlFor="cli-code">
              Code from the terminal
            </label>
            <input
              id="cli-code"
              className="input input--code"
              placeholder="BCDF-GHJK"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={code}
              onChange={(event) => setCode(formatCode(event.target.value))}
              disabled={busy}
            />
            <label className="field-label" htmlFor="cli-label">
              Name this machine
            </label>
            <input
              id="cli-label"
              className="input"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              disabled={busy}
            />
            {error === null ? (
              <p className="field-note">The code expires after ten minutes; run the login command again for a new one.</p>
            ) : (
              <p className="form-error">{error}</p>
            )}
            <button type="submit" className="button" disabled={busy || code.trim() === ""}>
              {busy ? "Approving…" : "Approve"}
            </button>
          </form>
        ) : (
          <div className="connect-approved">
            <p className="state-title">Approved for {result.login}</p>
            <p className="muted">The terminal is connected. You can close this tab and run `repo-doctor status`.</p>
          </div>
        )}
      </Card>
      <Card title="What approval grants" subtitle="A token, not a password">
        <ul className="connect-list">
          <li>
            <strong>Read your scored repositories.</strong> The same list, scores and findings this page shows.
          </li>
          <li>
            <strong>Nothing write.</strong> The token cannot scan, comment, open a pull request or touch GitHub.
          </li>
          <li>
            <strong>Revocable from the terminal.</strong> <code>repo-doctor logout</code> deletes the local file and
            revokes the token at the Worker.
          </li>
        </ul>
      </Card>
    </div>
  );
}
