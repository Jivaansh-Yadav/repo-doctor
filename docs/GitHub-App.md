# GitHub App

The App is the multi-repository deployment: a Cloudflare Worker receives webhooks, verifies them,
enqueues a job, runs the same engine as the Action, and publishes a check run and a review as the
installation. It adds what an Action cannot do: fork PRs, slash commands, per-repository ignores, and
a dashboard.

## Create the App

GitHub → Settings → Developer settings → **New GitHub App** —
[github.com/settings/apps/new](https://github.com/settings/apps/new).

| Field                                  | Value                                                           |
| -------------------------------------- | --------------------------------------------------------------- |
| Homepage URL                           | your dashboard or repository URL                                |
| Webhook URL                            | `https://<worker-host>/webhook`                                 |
| Webhook secret                         | a long random string; the same value as `GITHUB_WEBHOOK_SECRET` |
| Repository permissions → Checks        | **Read and write**                                              |
| Repository permissions → Pull requests | **Read and write**                                              |
| Repository permissions → Contents      | **Read and write** — reads the diff; writes one orphan branch   |
| Repository permissions → Metadata      | **Read only**                                                   |
| Repository permissions → Issues        | **Read and write** — the health report and the critical issue   |
| Everything else                        | No access                                                       |
| Subscribe to events                    | **Pull request**, **Push**, **Issue comment**, **Ping**         |

A full scan — the weekly scheduled pass, a push to the default branch, or **Scan now** in the
dashboard — writes the same `Repo health` issue the Action writes: one per repository, found by a
hidden marker rather than by its title. It is updated in place, closed when the score is 100 with
nothing to fix, and reopened on the next regression, so an issue list reads as what is wrong right
now. Nothing is written when `passes.scheduled.openIssue` is `false`, and a scan never fails because
the issue could not be filed — the report carries a note instead.

That is the entire permission set: five repository permissions, no access to Actions secrets, no
organisation administration. Two of them are not needed for a review, and both can be dropped:

| Permission      | What it is for                                                                                                                                                                      | Turn it off                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Contents: write | the orphan `repo-doctor-data` branch that holds the badge and the health history — a plain blob/tree/commit/ref sequence, never a branch you merge from, and no workflow runs on it | `passes.scheduled.badge: false`                                           |
| Issues: write   | the `Repo health` report — kept current by every full scan, closed when the repository is clean — and the issue that lists critical findings on the default branch                  | `passes.scheduled.openIssue: false`, `passes.commit.criticalIssue: false` |

With both off, the App runs on **Contents: read**, **Pull requests: write**, **Checks: write** and
**Metadata: read**, and does exactly three things: a check run, a review with inline comments, and a
commit comment on a critical push. The worker never reads a file it was not shown a diff for, which
is why the read side stays at `Contents: read` even then.

Then generate a key pair and install the App on the repositories you want reviewed:

| Step       | Where                                                                     | What to copy                                                 |
| ---------- | ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Key pair   | **Key pairs** tab of the App's Credentials page → *Generate a key pair*   | the `.pem` that downloads, straight into `GITHUB_PRIVATE_KEY` |
| App ID     | top of the **General** page                                               | the numeric App ID, not the Client ID                        |
| Install    | **Install App** in the sidebar                                            | only the repositories you want reviewed                      |

The download is PKCS#1 (`-----BEGIN RSA PRIVATE KEY-----`) and the JWT signer wants PKCS#8. The
worker wraps it on the way in, so the file goes into the secret byte for byte — no `openssl` step.
The **Client ID** and **Client secrets** on the same page belong to the OAuth user flow, which this
App does not use; leave them empty.

## Publishing the App

An App is private when it is created: only the owner can install it. **Settings → Advanced → Make
public** (or the toggle on the **Public page**) turns the same App into one anyone can install from
`https://github.com/apps/<slug>/installations/new`, with no listing fee and no review queue.

What changes is who pays for the infrastructure, and the answer is still you:

- Every installation — yours and everyone else's — sends its webhooks to the one URL in the App's
  settings, which is your Worker. Their repositories consume your queue, your daily Worker requests
  and your Supabase rows.
- Their code is read by your engine: the same redaction, the same "added lines only" pass, and
  nothing but metadata is stored. Installations are isolated by token — an installation token can
  only see the repositories it was granted — but the database and the dashboard are shared.
- The App's permissions are what an installer agrees to. A public App that asks for `Contents: write`
  and `Issues: write` is a harder sell than one that can drop both; see the table above.

Publish after the first install on your own repository has produced a review you are happy with, and
keep the Worker's rate limits in mind before announcing it.

## What happens on a pull request

```
GitHub ──webhook──▶ POST /webhook
                      │ 1. HMAC-SHA256 over the raw body, timing-safe compare
                      │ 2. X-GitHub-Delivery recorded in KV (a retry is dropped)
                      │ 3. pure decide(): event → review | command | reply | ignored
                      ▼
                REVIEW_QUEUE (one message per review)
                      ▼
                consumer: bounded to 3 messages, 3 retries, then the DLQ
                      │ installation token → fetch diff → analyzers → score
                      ▼
          check run  +  review (edited in place)  +  inline comments
                      ▼
              Supabase (metadata only)  ──▶  dashboard
```

### Which events do something

| Event                           | Action                                                     |
| ------------------------------- | ---------------------------------------------------------- |
| `pull_request.opened`           | review                                                     |
| `pull_request.synchronize`      | review (new commits)                                       |
| `pull_request.reopened`         | review                                                     |
| `pull_request.ready_for_review` | review (drafts were skipped)                               |
| `pull_request.*` draft          | ignored until it is not a draft                            |
| `pull_request.*` from a bot     | ignored — this is what stops a loop with other bots        |
| `push` to a branch              | commit pass on the pushed range                            |
| `push` that creates a branch    | commit pass, scored from the commits themselves            |
| `push` that rewrites history    | commit pass, with a note that history was rewritten        |
| `push` that deletes a branch    | ignored — nothing to analyze                               |
| `push` of a tag                 | ignored — a tag repeats commits a branch pass already saw  |
| `push` with no commits          | ignored                                                    |
| `issue_comment.created` on a PR | command, if the first line starts with `/repodoctor`       |
| `issue_comment` on an issue     | ignored                                                    |
| `ping`                          | `200 { ok: true }` — the "test" button in the App settings |

Every other event, and every malformed payload, is ignored with a reason and a `200`. GitHub retries
anything that is not a 2xx, so an event repo-doctor does not understand must not be able to retry
forever.

### Idempotency

Two jobs for the same commit would post two reviews. Three things prevent it:

1. `X-GitHub-Delivery` is written to the `DEDUPE` KV namespace; a repeat delivery short-circuits.
2. The review comment carries `<!-- pr-doctor -->`; if it exists, it is **edited**, never duplicated.
3. The check run is created against the head SHA, so a rerun replaces the previous result for that
   commit.

## What happens on a push

```
GitHub ──push webhook──▶ decide() ──commit job──▶ queue
                                                    │ 1. config from `before` (or the default branch,
                                                    │    for a new branch)
                                                    │ 2. compare before...after  → one diff, one score
                                                    │ 3. commit detail x N       → attribution
                                                    │ 4. agent detection         → agents.profile
                                                    │ 5. ref still at `after`?   → publish, or drop
                                                    ▼
                                     repo-doctor / commit check on the pushed commit
                                     (+ critical: commit comment and one issue)
```

A push is scored once, as the whole change it introduced. Each finding is then attributed to the
commit that added its line, so the check summary names a seven-character sha next to every finding.
The last twenty commits are read individually; a larger push is analyzed as one aggregate diff and
the note says how many commits were only covered that way.

### Idempotency for pushes

1. `X-GitHub-Delivery` in KV drops a redelivered webhook.
2. The stored row for `(repository, pass, commit_sha)` drops a second job for the same commit — a
   retry that arrives after the first job finished does no work at all.
3. Before publishing, the ref is read again. If it no longer points at the analyzed sha, a newer push
   has landed and the older result is dropped rather than overwriting the newer check.

### Critical findings on the default branch

A critical finding on the default branch is the case nobody is watching: there is no reviewer and no
pull request. The commit pass therefore comments on the commit that introduced it, and maintains one
issue labelled `repo-doctor` titled `Critical finding on <branch>`. The issue is matched by
fingerprint, so the same finding is never listed twice and a closed issue is reopened only by a new
fingerprint. Both are bounded: at most ten commit comments per push, one issue read and one write.

Every check the App publishes carries `details_url` — the **Details** button on github.com opens
`<origin>/r/<owner>/<repo>` — and the same address closes the pull-request comment and the critical
issue, so a reader who starts on GitHub can always continue on the dashboard
(`apps/worker/src/urls.ts`). The origin is `PUBLIC_ORIGIN` when the deployment sets one, else
`DASHBOARD_ORIGIN`; with neither, no link is published at all.

## Scanning on demand

The App is reactive by design: a pull request, a push, a command. That leaves one hole — install the
App on a repository and nothing happens until someone pushes to it. The dashboard showed "not
scanned", which reads as broken.

So a signed-in account can ask for a whole-repository scan:

```
POST /api/repos/:owner/:repo/scan   → 202 { queued: true, branch: "main" }
```

- The installation is resolved from the caller's own installations, never from the request: a person
  can only scan what their App installation already covers. Anything else is `404`, the same answer
  whether the repository exists or not.
- The job is `{ kind: "scan" }` on the review queue, so it inherits the retries and the dead-letter
  queue. The Worker reads the default branch, runs the `manual` pass and stores the review — the same
  pass `repo-doctor scan` runs on a laptop, and the one `GET /api/me` reports as `latestScan`.
- A scan of the same commit within two minutes is answered from the store instead of queued again, so
  a double click costs one scan.
- The report says what it did not read. Limits per scan: 1,500 files listed, `SCAN_SUBREQUEST_BUDGET`
  subrequests in total (32 on the free plan, 600 on Workers Paid — file reads, OSV and registry
  lookups share it, see [Deployment](Deployment.md#the-plan-the-subrequest-limit-and-what-a-scan-does-about-it)),
  512 kB per file, binaries and `node_modules`, `vendor`, `dist`, `build`, `coverage`, `.next` and
  `.turbo` skipped. A truncated tree, an oversized file or a capped file count each adds a note to the
  report rather than shrinking the score silently, and a partial scan is recorded as `scanStatus:
  { state: "partial", message }` on `/api/me/repos/:owner/:repo/latest` so the dashboard and the CLI
  can say why the number is what it is.

The dashboard exposes it as "scan now" on every repository row that has no score, in the register, on
the connect page, and in the empty report of a repository that has been installed but never read. It
polls `GET /api/me/repos/:owner/:repo/latest` — one repository, two KV reads — until the score appears,
so the row only changes when something was actually stored.

### Why the account is fast now

`GET /installation/repositories` is GitHub's slowest answer in the account surface: measured at
0.4–1.0 s from a Worker, against 5–15 ms for a KV read. It used to sit in front of every dashboard
load, every report, and every one of the twenty polls a scan makes.

The listing now lives in `AUTH` under `repos:<installationId>`:

| state | what happens |
| --- | --- |
| younger than 10 minutes | answered from KV, no GitHub call |
| older | answered from KV, refilled after the response, via `waitUntil` |
| missing | read from GitHub and stored |
| GitHub fails | the stored copy is served rather than an empty page |

`?refresh=1` on `GET /api/me` bypasses and rewrites the copy — it is what the connect page's **Refresh**
button and the return trip from an install use. The `installation` and `installation_repositories`
webhooks delete the key outright, so adding a repository to the installation shows up on the next load
rather than within ten minutes. Installations are read in parallel, and `/api/me` is `no-store`: the
Worker's copy is the cache, so a finished scan is visible on the very next read.

The CLI reaches the same endpoint:

```
repo-doctor scan --remote              # the repository this clone came from
repo-doctor scan --remote acme/api     # or name it
```

It waits for the stored score and prints it, because "queued" is not an answer.

## Commands

Comment on a pull request. Only the first non-empty line counts, and it must start with `/repodoctor`.

| Command                            | Effect                                               |
| ---------------------------------- | ---------------------------------------------------- |
| `/repodoctor rerun`                | review the latest commit again                       |
| `/repodoctor explain <finding-id>` | what the finding means, where to look, how to fix it |
| `/repodoctor ignore <finding-id>`  | stop reporting that finding in this repository       |
| `/repodoctor` (alone)              | print the help text                                  |

Finding ids appear in the check summary and in every inline comment. `<finding-id>` is a 16-character
hash of rule, path and line text.

Authorization: state changes (`rerun`, `ignore`) require **push access** to the repository. The
permission check happens in the webhook handler, before the job is queued; a commenter without push
access gets no action and no error message, which keeps the bot from being an oracle for permissions.
Commands are rate-limited per actor per hour through the same KV namespace (20 per actor per hour).

`ignore` writes to the `ignores` table, so it survives the pull request — it is a repository-level
suppression, unlike `ignorePaths`, which is per configuration file.

## Accounts

Three surfaces read the same identity: the dashboard, the App, and the CLI. The dashboard is where
the account is created, and it is the only place a person can approve a machine.

| Endpoint                  | Who calls it      | What it does                                                       |
| ------------------------- | ----------------- | ------------------------------------------------------------------ |
| `GET /api/auth/config`    | the dashboard     | is OAuth configured, what is the App slug, where is the install URL |
| `GET /api/auth/login`     | a browser         | redirects to GitHub with a signed `state`                           |
| `GET /api/auth/callback`  | GitHub            | exchanges the code, sets an HttpOnly `rd_session` cookie            |
| `POST /api/auth/token`    | the dashboard     | a personal access token as a fallback when OAuth is not configured  |
| `GET /api/me`             | the dashboard     | the installations, their repositories, and each newest score        |
| `POST /api/cli/device`    | the CLI           | starts a device code, returns URL and user code                     |
| `POST /api/cli/approve`   | a browser only    | binds a device code to the signed-in account                        |
| `POST /api/cli/device/poll` | the CLI         | `pending`, `approved` with a token, or `expired`                    |
| `GET /api/cli/whoami`     | the CLI           | the login behind a bearer token                                     |
| `POST /api/cli/logout`    | the CLI           | revokes that token in KV; `repo-doctor logout` calls it              |
| `GET /api/cli/repos`      | the CLI           | the same merged view `/api/me` returns                              |

Nothing stores a GitHub credential. An OAuth code, or a pasted token, is used once to read the login
and the installations; that identity goes into KV, and the credential is dropped. Sessions live 30
days in `AUTH` (`auth:session:*`), CLI tokens 180 (`auth:token:*`, digest only), and device codes 10
minutes (`auth:device:*`). The cookie is `HttpOnly`, `SameSite=Lax`, `Secure` on https, and its value
is an HMAC of the session id under `SESSION_SECRET` — a cookie cannot be forged by inventing an id,
and `POST /api/cli/approve` refuses a bearer token because only a person should be able to bind a
machine.

To turn on OAuth: in the App's settings, set the callback URL to `https://<worker>/api/auth/callback`,
generate a client secret, and upload both halves as `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
Until then `GET /api/auth/config` reports `oauth: false` and the dashboard offers the token form
instead of a dead button.

## Dashboard

`apps/dashboard` is a React + Vite app that reads the public endpoints and, when you are signed in,
your own account:

| Endpoint                             | Returns                                                                     |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `GET /api/public/repos`              | repositories that opted into public visibility: `{ owner, name, fullName }` |
| `GET /api/public/repos/:owner/:repo` | the repository summary plus its last 30 reviews                             |
| `GET /api/me`                        | your installations and their repositories, scores merged from the store     |
| `POST /api/repos/:owner/:repo/scan`  | queues a whole-repository scan; `202 { queued }` or the score it already has |
| `GET /api/me/repos/:owner/:repo`      | the summary for a repository your installation covers, private included  |
| `GET /api/me/repos/:owner/:repo/report` | the full ledger for the same repository                                 |
| `GET /api/me/repos/:owner/:repo/latest` | the newest score alone — what a running scan is polled with              |
| `GET /healthz`                       | `{ ok: true, version }`                                                     |

Private repositories are **absent** from the public endpoints, not forbidden: an unlisted
repository and a private one return the same `404`, so `/api/public` cannot be used to enumerate
them. A signed-in account reads its own through `/api/me/repos/...`, which resolves the repository
from the caller's installations and answers `private, no-store`; the public endpoints never gained a
session-aware branch, so a caching proxy cannot be talked into serving one person's report to
another.

Visibility is written from the event that mentioned the repository (`repository.private`), and an
older record that said "neither public nor private" is repaired when the account page reads it. A
pass that omitted the flag used to keep every repository out of the directory forever — the
directory was empty on a deployment that had been reviewing pull requests for days. Responses are
`cache-control: public, max-age=60` and CORS is limited to `DASHBOARD_ORIGIN`. The account endpoints
are `no-store` and read the cookie, never a query string.

A signed-in account is a second source of rows for the portfolio: they come first, deduplicated by
`owner/name`, so the dashboard is useful before anything is public. With no account and no public
repositories, it still falls back to the bundled demo dataset — an empty grid explains nothing.

## What is stored

Metadata only: rule id, severity, path, line number, score, conclusion, duration, timestamps, and the
finding ids that were ignored. **No diff text, no line content, no file contents.** The dashboard can
never show you what the code said, only what was wrong with it.

## Operations

| Concern          | Where                                                                     |
| ---------------- | ------------------------------------------------------------------------- |
| Worker logs      | `wrangler tail`, plus Workers Logs (`observability.enabled = true`)       |
| Metrics          | optional Analytics Engine dataset, one data point per review              |
| Failed jobs      | dead-letter queue `repo-doctor-review-dlq`                                   |
| Health           | `GET /healthz` returns the running version                                |
| Rate limits      | GitHub secondary limits are retried with backoff in `@repo-doctor/github` |
| Rotating the key | new key pair, `wrangler secret put GITHUB_PRIVATE_KEY`, no redeploy      |

A failed review reports itself before it is retried: the catch block patches the check to
`neutral` with the title "repo-doctor could not finish" and the error inside the summary, so a broken run
leaves an explanation rather than a check stuck on _pending_. The message is then retried up to three
times and finally lands in the dead-letter queue.

## Limits specific to the App

- One webhook endpoint; a second environment needs a second App or a proxy.
- The queue consumer batch is 3, so a burst of forty pull requests drains in roughly fourteen
  sequential iterations — fine for a team, not for a monorepo with hundreds of daily PRs.
- AI review runs on the Worker: 30 s timeout, 12k characters per file, 60k per prompt, 15 files by
  default (`rules.aiReview.maxFiles`, at most 50).
- The dashboard shows the last 30 reviews per repository.

See [Deployment](Deployment.md) for the infrastructure and [Security Model](Security-Model.md) for the
properties above in detail.
