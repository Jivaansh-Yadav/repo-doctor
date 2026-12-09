# Limits and FAQ

## Limits

### Only added lines

`deleted` and `context` lines are not evidence. A secret that already exists in the repository is not
reported again on every pull request, and a table created last year without RLS is not this pull
request's problem. The consequence cuts both ways: moving a secret from one file to another shows up
only on the new file's lines, and a fix that only deletes code produces nothing.

### Not a scanner

There is no data-flow analysis, no taint tracking, no cross-file reasoning, no interprocedural
anything. repo-doctor finds mistakes that are wrong on their own line, plus a model pass whose output is
verified line by line. If your threat model needs "does user input reach this `exec`", you need a
different tool — probably a SAST engine with a build of your program.

### Deterministic, which is not the same as complete

Every rule but one decides from bytes: the same commit gives the same findings, the same lines, the
same severity and the same exit code, on your machine and on ours, today and next year. That is the
property that makes a pre-commit hook and a required check fair — but it means a *rule* has to exist
for a mistake to be found, and a rule written as text matching only knows what someone wrote down.

Determinism does not promise:

- **that the answer is complete.** A logic flaw, a missing authorization check or an unsanitised
  input that reads fine as text is invisible to every rule that matches on text; that gap is why
  the opt-in `AIR-001` pass exists, and why it is labelled when it runs.
- **that yesterday's answer is today's.** `DEP-001` queries OSV, and an advisory database grows. The
  same lockfile can find a new advisory tomorrow with no commit in between: the input moved, not the
  rule.
- **that a scan is a fix.** The score is a weighted count of open findings. It goes down when the
  code changes, not when the scan is re-run with a different flag.

### Fixed ceilings

| Ceiling                          | Value                          | What happens past it                                          |
| -------------------------------- | ------------------------------ | ------------------------------------------------------------- |
| files per pull request           | 300                            | the rest are counted, not analysed, and the summary says so   |
| annotations per API call         | 50                             | chunked; past GitHub's per-run limit, folded into the summary |
| inline comments per review       | 30                             | highest severity first                                        |
| AI: characters per file          | 12k                            | file is clipped                                               |
| AI: characters per prompt        | 60k                            | later files are dropped                                       |
| AI: files                        | 15 by default, 50 max          | `rules.aiReview.maxFiles`                                     |
| AI: timeout                      | 30 s                           | note, not an error                                            |
| AI: retries on unparsable output | 1                              | then note, no findings                                        |
| OSV: timeout per query           | 8 s                            | note, not an error                                            |
| OSV: queries in flight           | 6                              | the rest queue behind them                                    |
| OSV: failures before giving up   | 3                              | note; remaining packages are not checked                      |
| GitHub API: request timeout      | 15 s                           | the review fails with a check run that says why               |
| dashboard history                | last 30 reviews per repository | older rows still exist                                        |

### Suppression

Two mechanisms, different scopes:

- `ignore.paths` in `.repo-doctor.yml` — a **path** is skipped for everyone, read from the base ref.
- `repo-doctor-ignore SEC-011: reason` — one **line** is excused, next to the code it excuses.
  `AGT-024` reports a directive with no rule, no reason, or a change that adds more than three.
- `.repo-doctor/baseline.json` — a **fingerprint list** of findings that already existed. Commit and
  pull request passes report them as known and never block on them; a scheduled scan reports totals
  plus what is new since the baseline.
- `/repodoctor ignore <id>` — one **finding id** (rule + path + line text) is dismissed through a pull
  request comment, stored in the database.

An ignore file that drifts from reality is worse than no ignore file, which is why the baseline is a
reviewed file with a `createdAt`, and why every other mechanism names its reason.

### Known false negatives

- Secrets in deleted files, or in files the pull request only renames.
- A table created with `execute`'d dynamic SQL.
- An anon grant written across two statements.
- Anything the model pass would notice but the deterministic rules do not, when no API key is set.
- A dependency whose advisory is not in OSV yet.
- A dangerous step inside a reusable workflow (`uses: ./.github/workflows/x.yml`) when the pull request
  only changes the call site: the rules read the file the finding would be in.

### Known false positives

- `rls-missing` when a separate migration already enabled RLS for that table (the explanation says so;
  use `publicTables` or ignore the finding).
- High-entropy values that really are constants (a long test fixture, a base64 icon).
- `deps/osv` when the advisory only applies under a configuration you do not use — OSV answers per
  version, not per usage.
- `containers/root-user` when the base image already sets an unprivileged user: the Dockerfile does not
  say so, and the reader cannot look inside the image.
- `ci/missing-permissions` when the repository's default token permissions are already read-only. The
  default is a repository setting, not something in the diff; the finding names the decision, and
  `permissions: { contents: read }` is one line that makes it visible to a reviewer.

---

## FAQ

**Does it send my code anywhere?**
The diff goes to the GitHub API, which you already use. Line content goes to OSV only as
`name@version` — never the file. Line content goes to a model **only** if you set an API key and leave
the AI review on, and then only after `redact.ts` has replaced anything secret-shaped. Nothing else
leaves the process.

**Why did nothing appear on my fork PR?**
A `pull_request` from a fork gets a read-only `GITHUB_TOKEN`; the check and the review calls return 403. The Action turns that into a warning and still prints the score in the log. Use the App, or
`pull_request_target` with a base-branch checkout.

**Is it really deterministic?**

Yes, for everything except the rule that asks a model. The pipeline has no randomness and no network
in the decision path: the clock only dates findings, results are sorted before scoring, and the score
is integer arithmetic over finding weights. `repo-doctor check` twice on the same staged content
prints the same report and returns the same exit code; `repo-doctor rules` prints the split from the
registry (`97 decide on text alone, one asks a model`). The exceptions are named rather than hidden:
`AIR-001` needs an LLM key (and is off without one), and `DEP-001` reads an advisory database that
changes — so pin your gate on severity, not on a score you expect to be frozen forever.

**Why is the score 100 with three findings?**
Score is 100 minus the weights (25/10/3/1). Three `low` findings score 97. If you see a literal 100
next to findings, the score came from a different run — check the check run for the same SHA.

**Why is the conclusion `neutral` and the job green?**
`neutral` means "findings, but below `failOn`". `failOn: critical` with one `high` finding is neutral
on purpose: it is worth reading, not worth blocking a release.

**Does it replace Dependabot, code scanning or secret scanning?**
No, and it does not try to. Each of those answers a question about the repository; this answers one
about the diff in front of you — whether these lines may merge. Keep them, and read
[Comparison](Comparison.md) for what each one covers and where this one is weaker.

**Can an agent act on a finding without a human?**
That is the intended shape: the comment sits on the line, names the rule, orders by severity, carries a
`suggestion` block when the fix is one line, and its id survives a rebase. The check conclusion is a
boolean gate and the Action exposes `score`, `conclusion` and `findings` as outputs. See
[Comparison § What an agent receives](Comparison.md#what-an-agent-receives).

**Can I run it without any network?**
`osv: "false"` (or `rules.dependencies.enabled: false`) and no LLM key. The rest of the engine is
pure: regex, SQL splitting, scoring, rendering.

**Why did it report a secret in my documentation?**
It should not: Markdown files suppress matches within ten lines of `example`, `placeholder`, `sample`,
`fake`, `dummy` and friends, and the placeholder markers apply everywhere. If it still fired, the value
looked genuinely real — that is the case worth fixing.

**Does `/repodoctor ignore` need a rebuild of the PR?**
No. The next review filters it out; the current check run keeps its annotations until the next push.

**Can two repo-doctor instances fight over one PR?**
They would. Both would edit the same marker comment and create a check with the same name. Use one —
App or Action — per repository.

**What happens when a review crashes?**
The check is patched to `neutral` with the error in the summary, the message is retried up to three
times, and it lands in the dead-letter queue after that. A crashed review never leaves a check stuck on
_pending_.

**Why does a scan say "partial"?**
Because it stopped before reading everything, and the report says so rather than pretending. On the
Workers free plan one invocation gets 50 subrequests, shared by file reads, OSV queries and registry
lookups, so the Worker divides that allowance before the pass starts (`SCAN_SUBREQUEST_BUDGET`,
default 32; raise it to 600 on Workers Paid). A partial scan is a real score over part of the tree;
it is not a clean bill of health. `repo-doctor scan` on a laptop has no such budget.

**A scan never came back at all. What happened?**
Check `/api/me/repos/:owner/:repo/latest`: `scanStatus` either explains the failure or is absent, in
which case the job is still queued. Scans that fail are recorded and acked instead of retried until
the consumer pauses, so "no score" always has a reason you can read somewhere. The deployment guide
has the diagnostic order — tail, backlog, invocation history — under
[Deployment](Deployment.md#the-plan-the-subrequest-limit-and-what-a-scan-does-about-it).

**Is the dashboard public?**
Only for repositories whose `is_public` flag was flipped in the database. Unknown and private
repositories both return `404`, so the endpoint cannot be used to discover private repositories.

**How do I add a rule?**
See [Development § Working on a rule](Development.md#working-on-a-rule): fixture first, then the rule,
then `pnpm rules:docs`. The fixture is the specification.

**How do I turn a single rule off?**
`ignore.rules` in `.repo-doctor.yml`, with the permanent id: `ignore.rules: ["SEC-011"]`. Globs work
too (`SBA-*`, `SEC-*`), the pre-v2 slugs (`secrets/high-entropy`, `supabase/*`) still match, and the
rules that were disabled are listed by id in the check summary. `rules: { "SEC-011": off }` is the
same switch written the other way. If a rule is wrong for every repository, that is a bug report
rather than a configuration problem.

**Why `node24` in `action.yml`?**
Node 20 actions are deprecated on GitHub runners and get forced onto Node 24 at runtime with a warning
attached to every job. Declaring the runtime we actually use removes the warning and the ambiguity.
