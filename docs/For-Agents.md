# For agents

How an AI coding agent — Claude Code, Cursor, Copilot, Codex, or a script wearing the same hat — uses
repo-doctor: what to run before a commit, what the numbers in the dashboard mean, and what to tell a
person who asks "is this repository healthy?".

Two questions, two tools:

| Question | Tool | Where it runs |
|---|---|---|
| Is *this change* safe to commit or push? | `repo-doctor check` / MCP `check_change` | This machine, on the diff |
| How healthy is *this repository*, and what should be fixed first? | Dashboard, `repo-doctor status`, MCP is not needed | The service, on the whole tree |

The first is a gate you run yourself. The second is a report you read and explain.

---

## 1. Before you commit

```bash
npx repo-doctor-cli check --staged --format agent
```

`--format agent` prints JSON with stable keys and no ANSI colour, sized for a model to read rather
than a person. Exit codes are the contract:

| Exit | Meaning | What to do |
|---|---|---|
| `0` | Nothing at or above the gate | Commit |
| `1` | Findings at or above the gate | Fix, re-run |
| `2` | Usage or configuration error | Fix the command, not the code |
| `3` | Degraded run: something could not be read | Say so; do not claim the change is clean |

The answer:

```json
{
  "status": "fail",
  "pass": "commit",
  "score": 78,
  "summary": "1 high. Fix the high-or-above findings before committing.",
  "findings": [
    {
      "id": "a1b2c3d4",
      "rule": "SEC-001",
      "severity": "high",
      "file": "src/config.ts",
      "line": 12,
      "why": "…the reason, with the evidence quoted…",
      "fix": "Move the value into an environment variable…",
      "autofix": false
    }
  ],
  "next": "Fix the findings above, then run `repo-doctor check --staged --format agent` again."
}
```

* `status` — `pass` (nothing), `warn` (findings, all below the gate), `fail` (something blocks).
* `pass` — which rule set ran: `commit`, `pr`, `scheduled`, `manual`, `local`.
* `score` — 100 minus the weighted findings: critical 25, high 10, medium 3, low 1, info 0.
* `findings[].baselined` — the finding is known and accepted in the baseline; it is not new work.
* `autofix` — `true` when `repo-doctor fix` can apply the change without judgement.
* `next` — one sentence, already phrased as an instruction.

Useful variants:

```bash
npx repo-doctor-cli check --diff main --pass pr      # review a branch the way a PR review would
npx repo-doctor-cli check --paths src/a.ts src/b.ts  # named files
npx repo-doctor-cli check                            # everything uncommitted (the default scope)
npx repo-doctor-cli scan --fail-on high              # the whole tree, not a diff
npx repo-doctor-cli fix --staged                     # apply the safe fixes, then re-check
npx repo-doctor-cli explain SEC-001                  # why the rule exists, what it wants instead
```

### Over MCP

`npx repo-doctor-cli mcp` serves the same review on stdio. Four tools:

| Tool | Use it when |
|---|---|
| `check_change` | Before every commit or push — the same review as `check --staged` |
| `scan_repo` | Auditing a repository you have not reviewed before. Slower and noisier than a diff |
| `explain_rule` | A finding's rule id is not self-explanatory. Takes `SBA-001` or `supabase/rls-missing` |
| `list_rules` | Before spending a run, to see what a review will and will not look at |

`check_change` returns `status: "fail"` only when a finding reaches the gate. Treat it as a stop
sign, not advice.

### In CI

The Action runs the same rules and adds GitHub-native reporting: a check run, inline review
comments, SARIF, and an optional fix pull request.

```yaml
- uses: Jivaansh-Yadav/repo-doctor/packages/action@v1
  with:
    github-token: ${{ secrets.GITHUB_TOKEN }}
    fail-on: high
```

Inputs: `pass` (`auto` by event), `github-token`, `fail-on`, `ai-review`, `llm-api-key`,
`llm-model`, `llm-base-url`, `osv`, `sarif-file`, `verify`, `fix-pr`.
Outputs: `score`, `conclusion`, `findings`, `pass`, `sarif`, `health-issue`, `badge`, `fix-pr`.

---

## 2. How healthy is this repository

The dashboard is the whole-tree view. Its numbers come from stored passes, not from the last thing
that happened, which is the distinction that matters most when you are answering for somebody else.

| Stat | Reads | Means |
|---|---|---|
| `score` | newest full scan (`scheduled`, `manual`, `local`), else the newest review | 100 minus weighted open findings |
| `latestScan` | the newest pass that covered the branch | the assessment. A clean PR says nothing about `main` |
| `latest` | the newest pass of any kind | the last activity |
| `counts` | the findings of the pass named above | per severity: critical, high, medium, low, info |
| `exposure` | those counts | what the open findings cost, on the score's own scale |
| `passRate` | all reviews in the window | share that scored 90 or better — trend, not state |
| `worstScore` | all reviews in the window | the floor: how bad it has been |
| `cleanReviews` | all reviews in the window | passes with no findings at all |
| `delta` | newest two full scans | direction, in score points |

`passRate` and `worstScore` describe history; `score`, `latestScan` and `exposure` describe the
repository now. Quote them that way round.

### The routes

Every route is a real path, so it can be pasted, logged and opened in a new tab:

| Route | For |
|---|---|
| `/` or `/portfolio` | Portfolio: every watched repository, its assessment, the aggregate counts |
| `/repositories` | Directory: a dense table, sorted, filterable — for "which of these is worst?" |
| `/connect` | Sign in with GitHub, install the App, pick repositories, ask for a scan |
| `/cli` | The device-flow code the CLI shows during `repo-doctor login` |
| `/r/<owner>/<repo>` | One repository: score, findings ledger, prescriptions, files, commits, trend |

A fragment after the path is a section of the page it belongs to: `/r/<owner>/<repo>#findings` opens
the findings, `/r/<owner>/<repo>#treatment` the prescriptions. A `#/…` link from before the move to
paths still works — the dashboard rewrites it on arrival — but quote the path form.

A query parameter names what the page is *showing*, so a link can carry the view rather than a
description of it:

| Parameter | Example | What it does |
|---|---|---|
| `reading` | `?reading=clinical` | The report's reading: `plain` (the default) or `clinical` |
| `fix` | `?fix=SEC-002` | Opens that prescription's "where it is" detail |
| `sev` | `?sev=critical` | Filters the findings ledger to one severity, or `all` |
| `q` | `?q=password` | The ledger's search box |
| `add` | `?add=acme/api` | Opens `Add a repository`, filled in |
| `connect` | `?connect=expired` | How a sign-in ended (`ok`, `expired`, `failed`). Shown once as a banner on `/connect`, then removed from the URL — do not quote it |

A parameter equal to the page's default is left out, so `/r/acme/api` and
`/r/acme/api?reading=plain` are the same page and the short one is the one to quote. Every key is
optional and independent; `?reading=clinical&sev=high` is a clinical reading of a ledger filtered to
serious findings.

To walk somebody through a repository: open `/r/<owner>/<repo>`, read the score, then the
prescriptions — they are ordered by exposure, not by file — then the ledger for the specific
findings. Each ledger row links to the rule's documentation.

### From a terminal

```bash
npx repo-doctor-cli login     # device flow: approve the code in the browser
npx repo-doctor-cli status    # every watched repository, with its latest score
npx repo-doctor-cli whoami    # the account this machine is connected as
npx repo-doctor-cli scan --remote Jivaansh-Yadav/repo-doctor
```

`scan --remote` asks the service to scan the default branch and waits for **this** scan to land,
then prints the score. It reports a failure as a failure (exit `3`) and prints the caveat when only
part of the tree could be read:

```text
88  Jivaansh-Yadav/repo-doctor · 4 open
  No blocking findings.
  Full report: https://repo-doctor.jivaanshyadav.workers.dev/r/Jivaansh-Yadav/repo-doctor
  Partial scan: Only 12 of the 79 files this pass would look at can be read: this deployment is
  limited by the Worker's subrequest budget, so rules that need a file's contents saw the rest of
  the tree as unread.
```

Every result the service publishes carries the same address: the check run's **Details** button, the
pull-request comment footer and the CLI all point at `/r/<owner>/<repo>`, built from `PUBLIC_ORIGIN`
(or `DASHBOARD_ORIGIN`) on the Worker and from the API origin on the CLI. Quote that link rather than
describing where to look.

---

## 3. The scan budget, and honest partials

A Cloudflare Worker gets 50 subrequests per invocation on the free plan and 1,000 on the paid one.
One scan's file reads, OSV queries and registry lookups all come out of that single allowance, so the
Worker divides it before the pass starts (`SCAN_SUBREQUEST_BUDGET`, default 32 on the free plan,
600 on Workers Paid).

When the repository is larger than the budget covers, the scan still finishes and the pass says
which part of the tree it did not see. That message appears in three places: the pass notes, the
`scanStatus` field of `/api/me/repos/:owner/:repo/latest`, and the dashboard as *partial scan*.

**A partial scan is not a clean bill of health.** If you report one, report the caveat with it, and
suggest either a paid plan (`SCAN_SUBREQUEST_BUDGET = "600"`), the Action's `scheduled` pass, or a
local `npx repo-doctor-cli scan`, which has no budget but the machine's own patience.

A scan that fails outright records `scanStatus.state = "failed"` with the reason, and the queue acks
it instead of retrying forever — so "no score" always has an explanation somewhere you can read.

---

## 4. What it does not do

* It does not prove a change is correct. It finds the classes of mistake that rules can recognise:
  leaked secrets, missing RLS, test-integrity shortcuts, CI hazards, vulnerable dependencies, dead
  verification. Read `docs/Rules.md` for the full list and `docs/False-Positives.md` for what it
  deliberately ignores.
* It does not run your tests.
* A score is a summary of *findings*, not of quality: a repository with no findings scores 100
  whether it is a weekend toy or a bank.
* `info` findings never block anything and never cost a point.

---

## 5. Where to read more

| Document | Contents |
|---|---|
| `docs/Quick-Start.md` | One minute to the first review |
| `docs/CLI.md` | Every command and flag |
| `docs/MCP.md` | The MCP server, tool by tool |
| `docs/GitHub-Action.md` | Every Action input and output |
| `docs/GitHub-App.md` | Installing the App, and what it writes |
| `docs/Rules.md` | The rule catalogue (generated) |
| `docs/Architecture.md` | How a pass is put together |
| `docs/Limits-and-FAQ.md` | What is out of scope, and why |
| `docs/Deployment.md` | Deploying the Worker, including the free-plan budget |
