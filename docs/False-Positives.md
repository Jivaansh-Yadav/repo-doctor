# False positives: the probe, and what it changed

A scanner is judged by what it says about code nobody wrote for it. The benchmark in
[Benchmark.md](Benchmark.md) proves that a rule fires on a diff written for it; it cannot prove that
the rule is quiet on a repository that has never heard of repo-doctor.

`pnpm quiet` answers that. It clones five real repositories at a pinned commit, scans every tracked
file with the `scheduled` pass, and writes [`bench/quiet/RESULTS.md`](../bench/quiet/RESULTS.md) —
every finding, on the line it was reported, with a verdict a person wrote after reading it.

```
pnpm quiet            # clone, scan, rewrite RESULTS.md
pnpm quiet --keep     # keep the checkouts to look at a finding by hand
```

It needs network access for five shallow clones, so it is not part of `pnpm check`: run it when the
rules change, and commit the report it writes.

The scan runs with no network clients — no OSV, no registry, no model, no shell. Advisory data
changes daily, so a dependency finding cannot be reproduced from a pinned commit; the static rules
can, and they are the ones that invent findings.

## The result

| Repository | Commit | Files | Findings | Real | Not actionable here | Wrong | Would gate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| sindresorhus/slugify | `99b35c2` | 13 | 2 | 2 | 0 | 0 | 0 |
| expressjs/express | `43fca52` | 216 | 8 | 8 | 0 | 0 | 0 |
| vercel/nextjs-subscription-payments | `bdd0813` | 90 | 2 | 2 | 0 | 0 | 2 |
| supabase/supabase-js | `a50f600` | 598 | 76 | 64 | 12 | 0 | 9 |
| shadcn-ui/taxonomy | `298a885` | 188 | 0 | 0 | 0 | 0 | 0 |
| **all** | | | **88** | **76** | **12** | **0** | **11** |

Five repositories nobody wrote for this tool, 1105 tracked files, 88 findings, none of them wrong.

The two that would stop a pull request in
[`vercel/nextjs-subscription-payments`](https://github.com/vercel/nextjs-subscription-payments) are
the reason the Supabase pack exists:

```sql
create function public.handle_new_user()
returns trigger as $$
...
$$ language plpgsql security definer;   -- no `set search_path`
```

That is the starter application thousands of AI-built apps were copied from. `SBA-006` reads it as
what it is: a function that runs with the owner's rights and takes the schema it resolves from the
caller.

## The first run found 157

The number above is the second run. The first one reported 157 findings on the same five
repositories, and reading them one by one was the most useful thing that happened to the rule set —
it found nine things the tool was getting wrong, and each one now has a fixture that fails if it
comes back.

### A schema under `test/` is a fixture, not a migration

`packages/core/postgrest-js/test/supabase/migrations/*.sql` creates a dozen tables with no Row Level
Security anywhere. That is correct: the suite needs schema, not a security model. It was 36 findings
across `SBA-001`, `SBA-002`, `SBA-003` and `SBA-008`.

SQL and `config.toml` files under `test/`, `tests/`, `spec/`, `e2e/`, `fixtures/`, `examples/`,
`demo/`, `dev/`, `local/`, `infra/` and `docker/` are now skipped — `isLocalInfrastructure` in
[`files.ts`](../packages/rules/src/files.ts). `deploy/` and `terraform/` are not on the list, because
those ship.

**The limit.** A migration that lives under `test/` and is applied to production is now invisible to
every Supabase rule. That is a deliberate trade: the path says what the file is for, and a repository
that keeps its real migrations in a directory called `test/` has a bigger problem than this scanner.

### A read-only policy is judged by the columns

`create policy "Allow public read-only access." on products for select using (true)` is how the
Stripe-synced price list in the Vercel starter is exposed, and it is right. `create policy "shared
documents" on documents for select using (true)` — where `documents` has an `owner_id` — shows every
customer's documents.

`SBA-002` now reads the table's columns before it judges the policy: `user_id`, `owner_id`,
`account_id`, `tenant_id`, `author_id`, `created_by`, `org_id`, `workspace_id`, `team_id`,
`customer_id` mean the rows belong to someone, so a policy that shows all of them is a leak. No owner
column, no write command, no finding. A policy with no `for` means `all`, and `all` writes.

**The limit.** A table the change does not create has unknown columns, and unknown is reported
rather than excused. A pull request that adds a policy on a catalogue defined in an earlier migration
gets one finding it may not deserve; `SBA-001 options.publicTables` is the escape hatch.

### The local stack's service-role key is not a secret

```ts
// secret key - bypasses RLS for testing
const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIi…'
```

`supabase start` prints that key on every machine, it is signed with a secret published in the CLI,
and it stops existing with the container. `SEC-008` now decodes the payload and ignores
`iss: "supabase-demo"` — three findings that were telling a repository to rotate a key it does not
have.

### `postgres://postgres:postgres@db` is a word, not a password

The documented default of the official Postgres image, and the hostname the compose service answers
to. `SEC-009` and `DOC-008` now ignore a URL whose user, password and host are all demo values, and
`DOC-008` ignores `POSTGRES_PASSWORD: postgres` outright. Eleven findings in a repository's own
compose files went away, and a real password in front of `db.example.com` still fires.

### `secret = "env(SUPABASE_AUTH_EXTERNAL_GITHUB_SECRET)"` names where the value lives

`SEC-011` is an entropy guess, and 43 characters of uppercase letters and underscores is high
entropy to a formula and a variable name to a reader. Values that are references — `env(…)`,
`${…}`, `$VAR`, `%VAR%`, `{{ … }}`, `<placeholder>`, an `UPPER_CASE_NAME` — are no longer candidates,
and neither are values in a local development stack (`infra/`, `test/`, `docker/`): the guess is
worth nothing there, and the typed patterns above it still fire anywhere.

The scan of this repository then found the case where a value never exists to leak:
`` const token = `rd_${randomToken(24)}` ``. The `${…}` hole means the string is assembled by the
call, so the source holds a prefix and an expression and no credential at all. `SEC-011` now skips
any value with an interpolation hole, which took the dogfood run from one finding to zero without
loosening the entropy test.

### A coverage upload is allowed to fail

```yaml
- name: Upload coverage
  uses: coverallsapp/github-action@v2
  continue-on-error: true
```

Four `AGT-005` findings, all on a step whose job is to report. The rule now resolves the step a
suppression sits in and asks whether the step runs a check at all: `pnpm test` and a CodeQL job are
checks, `Upload coverage` and `Slack notify` are not, and a step the parser cannot place is treated
as a check, because a missing verdict is not an acquittal.

**A bug the fix uncovered.** The first version of the step lookup let a job's last step run to the
end of the file, so a step in one job answered for a line in the next one — and the finding survived
the fix that should have removed it. `AGT-005` now bounds each step by the next step and each job by
the next job; `packages/rules/fixtures/AGT-005/coverage-in-second-job.json` is that bug, pinned.

### `grant … to anon` is a note, not a hole

`SBA-003` claimed that a grant to `anon` lets unauthenticated requests modify rows "whatever the RLS
policies say". That is wrong: the grant is what makes the policy reachable, and the policy is what
decides. A table with RLS off is `SBA-001`; a policy that opens every row is `SBA-002`. The rule is
now `low`, and its text says what it actually is — the privilege that makes the other two matter.

## What the probe still cannot see

Listing the limits is the only honest way to publish a number like zero.

- **A repository's own test functions look like production functions.** `supabase/config.toml` in
  `supabase/supabase-js` sets `verify_jwt = false` on six E2E functions, which is what the tests
  need. The same file is what `supabase functions deploy` reads, so the tool cannot tell them apart
  and says so six times. Nine of the eleven gate-worthy findings above are this.
- **A vendored or generated copy.** Two files that contain the same schema produce two findings.
  That is accurate, and it is noise.
- **A pattern that is only wrong in context.** A hardcoded key in a test fixture, a policy on a
  table defined elsewhere: the tool names the pattern it sees, and the verdict is yours.
- **Anything outside the static rules.** Dependencies are answered by OSV and change daily; AI review
  is on demand and costs money; `VER-*` runs your tests. The probe measures none of them.

## Disagreeing

Every verdict in the report is in [`bench/quiet/triage.json`](../bench/quiet/triage.json), keyed
`owner/repo|RULE|path`. A wrong verdict is a bug report with the file and line already attached — and
a `false-positive` verdict with a fixture that reproduces it is how the rules above got better.

To silence a rule for your own repository instead:

```yaml
# .repo-doctor.yml
ignore:
  paths: [supabase/functions/**]
rules:
  CIC-008: off
```
