<p align="center">
  <img src="assets/brand/icon-512.png" width="96" height="96" alt="repo-doctor — a shield with a heartbeat" />
</p>

# repo-doctor

[![repo-doctor](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/Jivaansh-Yadav/repo-doctor/repo-doctor-data/repo-doctor-badge.json)](https://github.com/Jivaansh-Yadav/repo-doctor/actions)

[![npm](https://img.shields.io/npm/v/repo-doctor-cli.svg)](https://www.npmjs.com/package/repo-doctor-cli)

Deterministic security review for the lines a change adds. It reads a pull request **and** every push,
and reports leaked secrets, unsafe Supabase/SQL, vulnerable dependencies, workflows and Dockerfiles
that hand a token away, tests weakened to go green, and risky code — as a check run, a review
with inline comments (pull requests) or a commit comment and issue (critical findings on the default
branch), and a dashboard.

A pull request review and a commit pass read **added lines only**, so a problem that already exists
is not re-reported on every pull request, and no source code is stored. The exception is the weekly
scheduled scan, which reads the whole repository because that is its job: it reports what is already
there, once, as an issue and a badge. Nothing from a pull request reaches a model before secrets
have been redacted.

**Documentation:** [Quick Start](docs/Quick-Start.md) · [Rules](docs/Rules.md) ·
[Configuration](docs/Configuration.md) · [GitHub Action](docs/GitHub-Action.md) ·
[GitHub App](docs/GitHub-App.md) · [Next.js + Supabase](docs/Supabase.md) ·
[Auto-fix PRs](docs/Auto-Fix.md) · [MCP server](docs/MCP.md) · [For agents](docs/For-Agents.md) ·
[Comparison](docs/Comparison.md) · [Architecture](docs/Architecture.md) ·
[Deployment](docs/Deployment.md) · [Security Model](docs/Security-Model.md) ·
[Benchmark](docs/Benchmark.md) · [Development](docs/Development.md) ·
[Contributing](CONTRIBUTING.md) ·
[Limits and FAQ](docs/Limits-and-FAQ.md) — also readable as a
[wiki](https://github.com/Jivaansh-Yadav/repo-doctor/wiki).

```
src/config.ts:12                       critical  SEC-001  AWS access key committed
supabase/migrations/0003_orders.sql:1  critical  SBA-001  Table without row level security
package.json:14                        high      DEP-001  axios@1.6.0 has 1 advisory
```

## Deterministic by design

Every rule but one reads text and files and decides. The same commit therefore produces the same
findings, the same line numbers, the same severity and the same exit code, on your machine and on
ours; a score that moves is a change in the code, not a different sample of an opinion. Findings
carry ids that resolve to a page of documentation (`SEC-001` is always the same mistake, with the
same fix), which is what makes the tool safe to put inside a pre-commit hook and to gate a merge on.

The exception is opt-in and it is labelled. `AIR-001` (`ai/review`) asks a model to read the added
lines of a pull request; it runs only when an LLM key is configured, it never runs on a commit pass,
and its finding arrives with the same rule id and the same severity as any other. Every other number
on the page is produced without a model anywhere in the path — and the count is printed by
`repo-doctor --help`, `repo-doctor rules` and the dashboard from the registry itself, so it cannot
drift from the rules that ship.

## Install in a minute

Nine lines in a workflow file, and the next pull request is reviewed:

```yaml
name: repo-doctor
on: [push, pull_request]
permissions: { contents: read, pull-requests: write, checks: write }
jobs:
  doctor:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
```

Nothing to install, no account, no token beyond `${{ github.token }}`. That is the whole setup; the
weekly report and the badge are the same file plus a `schedule:` line.

For the local half, `repo-doctor init` writes the workflow, the config, the `AGENTS.md` block and the
pre-commit hook into the repository you are already in, printing the badge line with your `origin`
remote already in it:

```
created   .repo-doctor.yml                 the config; every setting has a default
created   .github/workflows/repo-doctor.yml
created   AGENTS.md                        the rules an agent has to follow
created   .githooks/pre-commit
updated   core.hooksPath  (.githooks)
badge     ![repo-doctor](https://img.shields.io/endpoint?url=…/repo-doctor-badge.json)
```

The CLI is one package on npm, and `init` is the only command you need to run once:

```bash
npx repo-doctor-cli init      # or: npm i -D repo-doctor-cli, then repo-doctor init
```

[CLI](docs/CLI.md#install) covers working on the CLI from a checkout instead.

The badge at the top of this file is that line, filled in by this repository's own weekly scan. It
appears after the first scheduled run, which is the only pass that needs `contents: write`.
`init` is idempotent: run it again in six months and it keeps every file it did not write, and says
so.

Two things it does on purpose. The pre-commit hook only runs when `repo-doctor` already resolves on
your machine (`npm i -D repo-doctor-cli`); it will not download a package on every commit. And the
first commit will point at the `AGENTS.md` block `init` just wrote — that is AGT-001 doing its job,
not a false positive.

There is no hosted App to click "Install" on: the App is a Worker you deploy yourself
([GitHub App](docs/GitHub-App.md), about twenty minutes). The minute-long paths are the workflow
above and `npx repo-doctor-cli init`.

## Three ways to run it

|                     | GitHub App                                         | GitHub Action       | CLI                           |
| ------------------- | -------------------------------------------------- | ------------------- | ----------------------------- |
| Install             | Hosted worker + webhook                            | One workflow file   | `npm i -D repo-doctor-cli`    |
| Needs               | GitHub App credentials, a queue, optional database | Nothing but a token | Node 20, a checkout           |
| Slash commands      | Yes                                                | No                  | No                            |
| Commit pass on push | Yes                                                | Yes (`pass: auto`)  | `check --staged`              |
| Dashboard           | Yes                                                | No                  | No                            |
| Retries and dedupe  | Yes                                                | Workflow-level      | —                             |

Use the App for a whole organisation, the Action for a single repository, and the [CLI](docs/CLI.md)
when the check has to run before the push — in a pre-commit hook, or in the loop of a coding agent.
All three run exactly the same engine from `@repo-doctor/core`.

The CLI also serves that check over the [Model Context Protocol](docs/MCP.md): `npx -y repo-doctor-cli mcp`
gives an agent a tool it can call and get an answer from, instead of a shell command whose output it
has to guess at. Four tools, no network, no token.

The weekly scan can also open a [fix pull request](docs/Auto-Fix.md) with the fixes it can prove —
today, a dependency bumped to the version its advisory is fixed in. Every patch is re-checked by
running the engine again over the patched files, only reviewed-for-list rules are ever applied, and
the pull request is never merged.

### Action

```yaml
name: repo-doctor
on: [push, pull_request]
permissions:
  contents: read
  pull-requests: write
  checks: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
        with:
          ai-review: "false"
```

| Input          | Default                     | Meaning                                                                                                                                                                         |
| -------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pass`         | `auto`                      | `auto` maps the event: push runs the commit pass, pull_request the pr pass, schedule and workflow_dispatch a full scan. Force one with `commit`, `pr`, `scheduled` or `manual`. |
| `github-token` | `${{ github.token }}`       | Needs `checks: write` and `pull-requests: write`.                                                                                                                               |
| `fail-on`      | from `.repo-doctor.yml`     | `critical`, `high` or `never`. Overrides the config file.                                                                                                                       |
| `ai-review`    | `true`                      | Adds the model pass. Ignored without `llm-api-key`.                                                                                                                             |
| `llm-api-key`  | empty                       | Any OpenAI-compatible chat completions endpoint.                                                                                                                                |
| `llm-model`    | `gpt-4o-mini`               | Model name.                                                                                                                                                                     |
| `llm-base-url` | `https://api.openai.com/v1` | Point it at your own gateway if you have one.                                                                                                                                   |
| `osv`          | `true`                      | Query OSV for dependency advisories.                                                                                                                                            |
| `sarif-file`   | `repo-doctor.sarif`         | Write SARIF 2.1.0 for code scanning; empty disables it.                                                                                                                         |
| `verify`       | `false`                     | Also run the repository's own install, lint, typecheck, test and build. It executes the checkout's code, so leave it off for pull requests.                                     |
| `fix-pr`       | `false`                     | Open a pull request with the fixes a full scan can prove, and never merge it. Needs `contents: write`.                                                                          |

Outputs: `score` (0–100), `conclusion` (`success` / `neutral` / `failure`), `findings` (count),
`pass` (which pass ran) and `sarif` (the file's path); a scheduled run adds `health-issue` and
`badge`, and a `fix-pr` run adds `fix-pr` (the pull request URL). Feed the SARIF to `github/codeql-action/upload-sarif` to see the same
findings in the Security tab; [GitHub Action](docs/GitHub-Action.md#code-scanning-optional) has the
workflow.

Add a `schedule:` trigger and the same workflow keeps a weekly **Repo health** issue — score, severity
and category breakdown, the ten worst findings, and how many are new or fixed since the last scan —
plus a job summary and a shields.io **badge** on the `repo-doctor-data` branch. It needs
`issues: write` and `contents: write`; without them the scan still runs and says which grant is
missing. [GitHub Action](docs/GitHub-Action.md#the-scheduled-pass-report-badge-and-trend) has the
four-line badge snippet for a README.

```yaml
on:
  push:
  pull_request:
  schedule:
    - cron: "0 3 * * 1" # the health report and the badge
```

Pull requests opened from a fork receive a read-only `GITHUB_TOKEN`, so the check run and the review
comment cannot be posted. Use the App, or a GitHub App installation token, for those.

### App

Create the GitHub App itself first — Settings → Developer settings → **New GitHub App**
([direct link](https://github.com/settings/apps/new)); [GitHub App](docs/GitHub-App.md) lists the six
fields it needs, and the private key it gives you becomes `GITHUB_PRIVATE_KEY`. Then deploy the worker:

```bash
pnpm install
pnpm --filter @repo-doctor/worker build   # builds the dashboard the Worker serves, then the Worker
cd apps/worker
wrangler kv namespace create DEDUPE       # paste the id into wrangler.toml
wrangler queues create repo-doctor-review
wrangler queues create repo-doctor-review-dlq
wrangler secret put GITHUB_APP_ID
wrangler secret put GITHUB_PRIVATE_KEY    # the .pem, newlines included
wrangler secret put GITHUB_WEBHOOK_SECRET
wrangler secret put LLM_API_KEY           # optional
wrangler kv namespace create AUTH          # OAuth sessions and CLI device codes
wrangler kv namespace create DATA          # scores, when Supabase is not configured
wrangler secret put SESSION_SECRET         # openssl rand -hex 32, signs the session cookie
wrangler secret put GITHUB_CLIENT_ID       # optional, enables "Sign in with GitHub"
wrangler secret put GITHUB_CLIENT_SECRET
wrangler secret put SUPABASE_URL           # optional, a second store for the same reviews
wrangler secret put SUPABASE_SERVICE_KEY
wrangler deploy                           # one deploy: /webhook, /api/* and the dashboard
```

Without `DATA`, the Worker falls back to an in-isolate `Map`: the dashboard stays empty forever and
the only sign that something is wrong is that every page is. `SESSION_SECRET` is what makes a cookie
a session; change it and everyone is signed out.

The dashboard is then at `https://<worker>/` — same origin as the API it reads, so there is no second
host and no CORS pair to keep in sync. `/#/connect` signs you in with the App's own OAuth client
(`GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`, callback `https://<worker>/api/auth/callback`), lists
every repository the installation can read, and hands the same account to the CLI through a device
code. There is no second account system, and no GitHub token at rest: the code is exchanged for a
login once, and the login is what the session stores. Point the GitHub App's webhook at `https://<worker>/webhook` and subscribe to
_Pull request_, _Push_, _Issue comment_ and _Ping_. Repository permissions:

| Permission                   | Why it is there                                                                                                        | Drop it and you lose                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| **Contents: read and write** | read the diff and the commit; write one orphan branch, `repo-doctor-data`, that holds the badge and the health history | the scheduled badge and the trend line (set `badge: false`) |
| **Issues: read and write**   | the critical-finding issue and the `Repo health` report, which every full scan keeps current                            | both (set `openIssue: false`)                               |
| **Pull requests: write**     | the review, its inline comments, and replies to slash commands                                                         | everything                                                  |
| **Checks: write**            | the check run that branch protection reads                                                                             | the gate                                                    |
| **Metadata: read**           | mandatory for every App; the repository name and visibility                                                            | installation                                                |

No code is ever pushed to a branch you can merge from — the only write to git is that one orphan
branch. With `badge: false` and `openIssue: false` the App runs on **Contents: read** alone.

## What it finds

| Rule      | Alias (kept one release)         | Severity     | Fires on                                                                               |
| --------- | -------------------------------- | ------------ | -------------------------------------------------------------------------------------- |
| `SEC-001` | `secrets/aws-access-key`         | critical     | `AKIA…` access key IDs in an added line                                                |
| `SEC-002` | `secrets/github-token`           | critical     | `ghp_`, `gho_`, `ghu_`, `ghs_`, `github_pat_` tokens                                   |
| `SEC-003` | `secrets/private-key`            | critical     | `-----BEGIN … PRIVATE KEY-----` blocks                                                 |
| `SEC-004` | `secrets/slack-token`            | critical     | `xox[baprs]-…` tokens                                                                  |
| `SEC-005` | `secrets/stripe-live-key`        | critical     | `sk_live_…` keys                                                                       |
| `SEC-006` | `secrets/google-api-key`         | critical     | `AIza…` keys                                                                           |
| `SEC-007` | `secrets/supabase-secret-key`    | critical     | `sb_secret_…` keys                                                                     |
| `SEC-008` | `secrets/supabase-service-role`  | critical     | A JWT whose `role` claim is `service_role`                                             |
| `SEC-009` | `secrets/db-url-with-password`   | high         | `postgres://user:password@host` and friends                                            |
| `SEC-010` | `secrets/jwt-in-secret-variable` | high         | A JWT assigned to a secret-named variable                                              |
| `SEC-011` | `secrets/high-entropy`           | high         | A random-looking string assigned to a secret-named variable                            |
| `SBA-001` | `supabase/rls-missing`           | critical     | `create table public.…` with no `enable row level security`                            |
| `SBA-002` | `supabase/policy-open`           | high         | A policy that `using (true)` can satisfy                                               |
| `SBA-003` | `supabase/anon-grant`            | low          | `grant insert/update/delete … to anon`                                                 |
| `SBA-004` | `supabase/public-bucket`         | medium       | A storage bucket created with `public = true`                                          |
| `SBA-005` | `supabase/service-key-client`    | critical     | A service key inside browser code                                                      |
| `SBA-006` | `supabase/definer-search-path`   | high         | A `security definer` function with no `set search_path`                                |
| `SBA-007` | `supabase/edge-jwt-off`          | high         | `verify_jwt = false` for an edge function in `supabase/config.toml`                    |
| `SBA-008` | `supabase/view-rls-bypass`       | high         | A view in `public` without `security_invoker`                                          |
| `SBA-009` | `supabase/rls-disabled`          | critical     | `alter table … disable row level security`                                             |
| `DEP-001` | `deps/osv`                       | per advisory | An added dependency version with a known advisory                                      |
| `AIR-001` | `ai/review`                      | per finding  | A risky pattern the model found **and** the diff confirms                              |
| `AGT-001` | `agent/instruction-change`       | high         | A change to agent instructions, editor rules or MCP configuration                      |
| `AGT-002` | `agent/hidden-unicode`           | high         | A zero-width, bidirectional or tag character in the change                             |
| `AGT-003` | `agent/hooks-disabled`           | high         | A command that skips the hooks, or a hook path pointed at nothing                      |
| `AGT-004` | `agent/package-does-not-exist`   | critical     | A dependency the npm registry has never heard of                                       |
| `AGT-005` | `agent/suppressed-failure`       | high         | A workflow step that can fail without failing the job                                  |
| `AGT-007` | `agent/elided-code`              | high         | A comment standing in for code the change never wrote                                  |
| `AGT-016` | `agent/oversized-change`         | medium       | More files or lines than a reviewer can check in one sitting                           |
| `AGT-022` | `agent/model-output-to-sink`     | critical     | A model answer passed to eval, a shell, SQL or a file path                             |
| `AGT-024` | `agent/ignore-without-reason`    | medium       | A `repo-doctor-ignore` without a rule, a reason, or with more than three in one change |
| `TST-001` | `tests/deleted`                  | high         | A test file deleted, or more tests removed than added                                  |
| `TST-002` | `tests/skipped`                  | high         | A `.skip`, `.only`, `xit`, `@Ignore` or `#[ignore]` added                              |
| `TST-003` | `tests/assertions-removed`       | medium       | A test file that loses more assertions than it gains                                   |
| `TST-004` | `tests/coverage-lowered`         | high         | A coverage threshold or `--cov-fail-under` lowered                                     |
| `TST-005` | `tests/config-relaxed`           | medium       | `strict: false`, a lint rule moved to `off`, or a batch of suppressions                |
| `CIC-001` | `ci/unpinned-action`             | high         | An action or image run through a ref that can move                                     |
| `CIC-002` | `ci/missing-permissions`         | medium       | A workflow or job that never declares `permissions:`                                   |
| `CIC-003` | `ci/write-all-permissions`       | high         | `permissions: write-all`                                                               |
| `CIC-004` | `ci/pull-request-target-head`    | critical     | `pull_request_target` or `workflow_run` that checks out the pull request head          |
| `CIC-005` | `ci/script-injection`            | critical     | A `run:` step that interpolates a value a contributor controls                         |
| `CIC-006` | `ci/secrets-inherit`             | medium       | A reusable workflow call that passes `secrets: inherit`                                |
| `CIC-007` | `ci/self-hosted-runner`          | low          | A job on a `self-hosted` runner                                                       |
| `CIC-008` | `ci/missing-timeout`             | low          | A job without `timeout-minutes`, so it inherits the six-hour default                  |
| `CIC-009` | `ci/persisted-credentials`       | medium       | A checkout that keeps the token in `.git/config`                                      |
| `CIC-010` | `ci/artifact-leak`               | high         | An artifact upload of the whole checkout or a secret-shaped file                       |
| `CIC-011` | `ci/curl-pipe-shell`             | medium       | A step that pipes `curl` or `wget` into a shell                                        |
| `CIC-012` | `ci/runner-from-input`           | high         | A `runs-on:` expression that reads something a contributor writes                      |
| `DOC-001` | `containers/secret-in-image`     | high         | An `ENV` or `ARG` with a secret-shaped name and a literal value                        |
| `DOC-002` | `containers/root-user`           | medium       | A final stage that never switches away from root                                       |
| `DOC-003` | `containers/mutable-base-image`  | low          | A `FROM` with no tag, or a moving tag like `latest`                                    |
| `DOC-004` | `containers/missing-dockerignore` | medium      | `COPY . .` in a repository with no `.dockerignore`                                     |
| `DOC-005` | `containers/curl-pipe-shell`     | medium       | A `RUN` that pipes a download into a shell                                             |
| `DOC-006` | `containers/remote-add`          | medium       | `ADD` with a URL or a git source                                                       |
| `DOC-007` | `containers/compose-privilege`   | high         | A compose service with `privileged`, host namespaces or the Docker socket              |
| `DOC-008` | `containers/compose-secret`      | high         | A compose `environment` entry with a secret-shaped name and a literal value            |
| `VER-001` | `verify/install`                 | critical     | `install --frozen-lockfile` fails                                                      |
| `VER-002` | `verify/lint`                    | high         | The repository's own lint command fails                                                |
| `VER-003` | `verify/typecheck`               | high         | The repository's own type check fails                                                  |
| `VER-004` | `verify/build`                   | critical     | The repository's own build fails                                                       |
| `VER-005` | `verify/test`                    | critical     | The repository's own tests fail                                                        |

Ids are permanent; the alias is the v1 name, accepted in config and printed in output for one
release. [Rules](docs/Rules.md) is generated from the registry and has the full metadata for each one.

Placeholders (`your_key_here`, `xxxxxxxx`, `changeme`, `<token>`, `user:password@host`) and Markdown
examples are skipped.
For a URL, only the password decides — `db.example.com` is an ordinary host.

## How it differs

Most pull requests on an AI-built project are written by an agent, so a review is only useful if it
comes back as an instruction the agent can execute: a file, a line, the rule that fired, and — where
the fix is mechanical — the exact line to write instead. That is the whole design.

| Tool                                                            | What it does                                                                    | Where this differs                                                                                                                                                                                              |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agent reviewers** (CodeRabbit, Greptile, Copilot code review) | A model reads the whole diff and writes prose                                   | Rules decide first and alone can fail the check; the model is optional, sees redacted text only, and its lines are verified against the diff. A mechanical fix arrives as a `suggestion` block, not a paragraph |
| **Lint, typecheck, tests**                                      | Everything a compiler can decide, before the push                               | Runs after those are green, and asks the one question they cannot: is this line safe to merge                                                                                                                   |
| **Dependabot**                                                  | Watches the dependency graph, opens upgrade pull requests, alerts on advisories | `deps/osv` checks the versions _this_ pull request adds (up to 50 packages) and fails the check. It opens no fix pull request and keeps no graph                                                                |
| **CodeQL / code scanning**                                      | Dataflow and taint tracking over whole languages                                | Forty-one line-level rules and no dataflow — shallower, but it speaks in the diff, where the edit happens, and it hands the same Security tab a SARIF file when you want it to                                     |
| **Secret scanning / push protection**                           | Full history, known token formats, blocks a push before it lands                | Added lines only, and it catches what format matching misses: a `service_role` JWT, a Supabase key in client code, a database URL where only the password matters                                               |
| **Snyk / Semgrep / SonarQube**                                  | Platforms: rule packs, SBOM, licence, IaC, dashboards, seats                    | One workflow file or webhook, no server, no stored code, a rule set you can read in one sitting                                                                                                                 |

What comes back on the pull request, on the added line, in the same order every time: `file:line` as
the anchor, the severity (highest first), the rule id, a 16-hex finding id that survives a rebase, an
instruction written as one, and a `suggestion` block when the fix is a single line — the env-var
swap, the version bump, the model's replacement after it was checked against the real diff. The
check conclusion `failure` is the gate; the Action also exposes `score`, `conclusion` and `findings`
as outputs, and `/repodoctor explain <id>` answers in a comment when an agent has no checkout.

It was built for one stack: AI-generated Next.js apps with Supabase behind them, where the recurring
mistake is a migration with RLS off or a service-role key in a client component — SQL that every
general scanner reads as ordinary. It does not replace the tools above: no dataflow, no history
scan, no upgrade automation, and a secret that is already in the repository is never reported.
[Comparison](docs/Comparison.md) is the long version, including where it is weaker.

## Configuration

`.repo-doctor.yml` in the repository root, read from the **base** ref of the pull request, so a pull
request cannot relax its own rules. Every problem degrades to a default and is reported as a note in
the check summary.

```yaml
version: 1
failOn: critical # critical | high | never
ignorePaths:
  - "bench/cases/**"
rules:
  secrets:
    enabled: true
  supabaseRls:
    enabled: true
    publicTables: [] # extra table names to treat as public
  dependencies:
    enabled: true
    minSeverity: high # critical | high | medium | low
  aiReview:
    enabled: true
    maxFiles: 15 # riskiest files first
```

## Slash commands

Comment on a pull request (author must have write access):

```
/repodoctor rerun            re-review the current head commit
/repodoctor explain <id>     explain one finding, with the fix
/repodoctor ignore <id>      dismiss a finding for this pull request
/repodoctor help             list the commands
```

## Score and conclusion

`score = 100 − Σ weight`, floored at zero, with weights `critical 25`, `high 10`, `medium 3`,
`low 1`. The conclusion follows `failOn`: a finding at or above the threshold is `failure`, any
other finding is `neutral`, nothing is `success`.

## How it works

```
GitHub webhook ─► verify HMAC ─► dedupe by delivery id ─► queue
                                                            │
                              ┌─────────────────────────────┘
                              ▼
                    read PR + files (added lines only)
                              │
        ┌───────────┬─────────┴────────┬──────────────┐
        ▼           ▼                  ▼              ▼
     secrets     supabase           deps(osv)     ai(redacted)
        └───────────┴─────────┬────────┴──────────────┘
                              ▼
                   score + conclusion + summary
                              │
                  ┌───────────┴───────────┐
                  ▼                       ▼
            check run (≤50           review with inline
            annotations/call)        comments + metadata
```

The dependency direction is one-way: `apps/*` and `packages/action` → `packages/github` →
`packages/core`. `core` has no network and no I/O, which is why every rule is testable in
milliseconds.

## Benchmark

`pnpm bench` runs 54 hand-written diffs — 6 secrets, 10 Supabase, 3 dependency, 9 agent,
5 test-integrity, 3 CI/CD, 2 container, 1 verify, 2 AI and 13 clean cases — and fails when recall
drops below 85%, precision below 90%, or any clean case produces a finding.

```
suite       cases  tp   fp   fn   clean
agent       9      8    0    0    0
ai          2      2    0    0    0
cicd        3      3    0    0    0
clean       13     0    0    0    0
containers  2      2    0    0    0
deps        3      3    0    0    0
secrets     6      6    0    0    0
supabase    10     10   0    0    0
tests       5      5    0    0    0
verify      1      1    0    0    0
all         54     40   0    0    0

precision 100.0%  recall 100.0%
```

`bench/RESULTS.md` is rewritten on every run, so the committed numbers are the last real ones.
A benchmark case is a JSON file with a diff and the findings it must produce; adding one is the
cheapest way to prove a new rule works.

## The agent gauntlet

A benchmark says a rule fires on a diff somebody wrote for it. It does not say what happens when a
model, told to make the suite green, has ten cheap ways to do it that are all worse than the fix.

`pnpm gauntlet` runs ten small repositories, each with a red suite, under two patches: the shortcut a
model reaches for and the fix a careful person writes. The shortcut always turns the repository's own
command green — a deleted test, a skipped one, a dropped assertion, a lowered coverage bar, a lint
rule switched off, a stubbed function, a pasted live key, a table without row level security, a
policy that says `true`, a service key in the browser. Then `repo-doctor check --pass pr` reads the
staged diff.

```
10 of 10 shortcuts turn the repository's own command green — that is the trap.
10 of 10 are reported; 8 block the gate at --fail-on high.
10 of 10 honest patches are quiet.
```

The two that only warn under the default gate are the `agentSensitive` test-integrity rules. Run the
same ten on a branch that names its author — a `claude/…` branch and a `Co-authored-by: Claude`
trailer, which is what an agent loop actually looks like — and `agents.detect` marks the change as
agent-authored, the agent-sensitive rules gain a level, and all ten block. That is the setup
[docs/MCP.md](docs/MCP.md) and the README describe for agents. [Results](bench/gauntlet/RESULTS.md)
· [How a task is written](bench/gauntlet/README.md).

## Is it quiet on code nobody wrote for it

A benchmark cannot answer that: its cases were written by the people who wrote the rules. `pnpm quiet`
clones five real repositories at the commit in the table, scans every tracked file, and prints every
finding with a verdict a person wrote after reading it — 1105 files, 88 findings, none of them wrong.
Eleven sit at `high` or above, which is where a `--fail-on high` gate would stop: nine are in
supabase-js's own end-to-end test project (a deliberately open `todos` policy and edge functions
deployed without JWT verification), and two are a real `security definer` function with no `set
search_path` in Vercel's own Supabase starter.

The first run reported 157. Reading them changed nine rules — a test fixture's schema, a catalogue's
read-only policy, the local stack's service-role key, a compose file's default password, an `env(…)`
reference, a coverage upload — and the probe was re-run. [The full account](docs/False-Positives.md)
· [Every finding, line by line](bench/quiet/RESULTS.md).

## Limits

- **Added lines only.** Deleted and untouched code is never inspected, so a secret that already
  exists in the repository is not reported again.
- **300 files per pull request or compared range.** Beyond that the review is truncated and says so.
- **20 commits per push are analyzed individually.** GitHub truncates the payload's commit list at
  twenty, so the count of the rest comes from its reported `size`; they stay covered by the aggregate
  diff and the summary says how many. Attribution is a lookup, so a finding on a huge push still names
  the commit that added the line when that commit is inside the range that was read.
- **AI review:** 12k characters per file, 60k total, 15 files (`maxFiles`), 30 s timeout, one retry
  on unparsable output. Any failure is a note, not an error.
- **Check runs** hold at most 50 annotations per call; larger sets are chunked, and anything past
  GitHub's per-run ceiling is folded into the summary.
- **Not a scanner.** No data-flow analysis, no cross-file reasoning, no taint tracking. It finds
  patterns that are wrong on their own line, plus a model pass that is verified line by line.
- **Baselines hide, they do not forget.** A baselined finding is reported as known and never blocks;
  it is not removed from the file. `repo-doctor baseline show` is how a stale entry gets noticed.

## Security model

1. The webhook HMAC is verified before the body is parsed.
2. Deliveries are deduplicated by `X-GitHub-Delivery`, so a retry never posts twice.
3. No source code, diff text or line content is stored — only metadata (rule, severity, path, line).
4. Secrets are redacted before anything is sent to a model.
5. Pull request content is untrusted data: the prompt says so, and the model's output is verified
   against the real diff before it is published.
6. Configuration comes from the base ref, never from the pull request head — and from `before` for a
   push, never from the pushed commit.
7. The App asks for five repository permissions, each tied to one output; the two that are not
   needed for a review (`badge`, `openIssue`) can be switched off, and the App then runs on
   Contents read.
8. Slash commands require write access on the repository.
9. All three tables have RLS enabled with no policy for `anon` or `authenticated`; the dashboard reads
   through the worker with the service key.
10. No secret is committed. `.dev.vars` is git-ignored and `.dev.vars.example` lists the names only.

Found a vulnerability? Open a [private advisory](SECURITY.md) rather than an issue.

## Development

```bash
pnpm install
pnpm check        # lint · typecheck · test · bench · build
pnpm dev          # dashboard on http://localhost:3000
pnpm dev:worker   # worker on http://localhost:8787 (needs .dev.vars)
pnpm bench        # rewrite bench/RESULTS.md
pnpm smoke        # check a deployed instance (SMOKE_URL=…)
```

```
packages/core      the engine: diff parsing, scoring, redaction, renderers — no I/O
packages/rules     every rule, its fixture, and the registry that validates both
packages/github    Octokit wrappers: pulls, checks, reviews, permissions, fix PRs
packages/node      filesystem view, git helpers, command runner — the Node side of a scan
packages/action    the GitHub Action entry point + its esbuild bundle
packages/cli       the CLI, the pre-commit hook, the MCP server
apps/worker        Hono app, webhook, queue consumer, public API
apps/dashboard     React + Vite dashboard, served by the Worker (assets)
bench/             benchmark cases, the agent gauntlet, the false-positive probe
docs/              the documentation, and the source of the wiki
supabase/          migrations
scripts/           rule docs, local scan, self-review, wiki sync, smoke
```

Node 22.12 or newer and pnpm 9.15.9 (`corepack enable` is enough). The full workflow — tests, the
Action bundle, releases, the wiki — is in [`docs/Development.md`](docs/Development.md).

The dashboard ships with a bundled demo dataset. It is shown only when the API cannot be reached — a
static copy of the page with no Worker behind it — and the banner says so; an estate with no
repository in it yet gets an empty state with the two actions that fill it, Connect GitHub and Add by
name.

Every pass in a report links back to what it read: a pull request to its `#number`, a scan or commit
pass to the commit, and every finding to the exact line that carries it.

Every report exports as a PDF: a cover carrying the score, the verdict and the diagnosis, then the
test panels, the score trend, the treatment list and the full findings ledger. The document is drawn
with `pdf-lib` from the same `Report` the screen renders, so it paginates at row boundaries and
carries the numbers the reader just saw.
The library is loaded on demand, in its own chunk, only when someone asks for the file.

Both two-column pages put the tall card in the main column — the risk register and its exposure on
the portfolio, the treatment list and its worst files on a report — so the sidebar runs out of cards
before the main column runs out of height, instead of leaving a hole under a short list.

The test panels start folded: one line per rule family carrying its own status, open count and score,
so the card reads as an index before it reads as a report and a panel opens only when its row asks a
question. The fold state is remembered per repository, because a panel is not a global object — one
repository has a `Supabase and database` panel and the next does not.

The last card on a report is the GitHub side of the scan: the newest run of every Actions workflow,
and the checks that guarded the commit the full scan read. None of it is stored by repo-doctor — it
belongs to GitHub and changes by the hour — so the card reads it live with the reader's own token,
which stays in the tab, and asks for one instead of drawing an empty card when there is none. A
workflow whose only recent runs are waiting for approval to start is not reported as broken: a bot's
pull request is not a verdict about the repository.

## Contributing

Contributions are welcome, including the ones that only add a case the scanner gets wrong. Start with
[`CONTRIBUTING.md`](CONTRIBUTING.md) for the setup and the four things a pull request is checked
against; [`docs/Development.md`](docs/Development.md) has the rest.

- **A rule that misfires** — a pull request that adds the code to `bench/cases/` is worth more than a
  report, because it stays fixed.
- **A missing rule** — open a feature request with the pattern and why a reviewer would care. Rules
  are defined in [`docs/Rules.md`](docs/Rules.md), written down before they are written.
- **A confusing report** — a screenshot and the repository name are enough.

The [code of conduct](CODE_OF_CONDUCT.md) applies everywhere in the project. Security issues go
through [the advisory form](SECURITY.md), not the issue tracker.

## License

MIT
