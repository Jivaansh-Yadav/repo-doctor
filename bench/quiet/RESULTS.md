# Is it quiet on repositories nobody wrote for it

Written by `pnpm quiet`. Five real repositories, cloned at the commit in the table and scanned
with the `scheduled` pass — every tracked file, no diff. No OSV, no registry, no model, no
shell: the static rules, which are the ones that can invent a finding.

A finding listed here is what the tool said. Whether it is *wrong* is a judgement, so the
verdicts live in `triage.json` and were written by hand after reading each one. Three buckets:

- **real** — a fact about the repository, worth saying;
- **not actionable here** — true, and the repository has a reason: its own test stack, a fixture;
- **wrong** — the tool misread the code. This is the column that has to stay at zero.

`Would gate` counts findings at `high` or `critical`: the ones a `repo-doctor check --fail-on
high` in CI would stop.

The first run of this probe found 157 findings. Reading them changed nine rules — a test
fixture's schema, a catalogue's read-only policy, the local stack's keys, a compose file's
defaults, an `env(...)` reference, a coverage upload — and the probe was re-run.
[The full account](../../docs/False-Positives.md) is why the wrong column is zero.

| Repository | Commit | Files | Findings | Real | Not actionable here | Wrong | Would gate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| sindresorhus/slugify | `99b35c2` | 13 | 2 | 2 | 0 | 0 | 0 |
| expressjs/express | `43fca52` | 216 | 8 | 8 | 0 | 0 | 0 |
| vercel/nextjs-subscription-payments | `bdd0813` | 90 | 2 | 2 | 0 | 0 | 2 |
| supabase/supabase-js | `a50f600` | 598 | 76 | 64 | 12 | 0 | 9 |
| shadcn-ui/taxonomy | `298a885` | 188 | 0 | 0 | 0 | 0 | 0 |
| **all** | | | **88** | **76** | **12** | **0** | **11** |

## What it said, finding by finding

### sindresorhus/slugify

| Rule | Severity | Where | What it says | Verdict |
| --- | --- | --- | --- | --- |
| `CIC-002` | medium | `.github/workflows/main.yml:5` | Workflow has no `permissions:` block | real — no `permissions:` block; GitHub's default token is read-only for new repositories, so this is hardening, not a break |
| `CIC-008` | low | `.github/workflows/main.yml:6` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |

### expressjs/express

| Rule | Severity | Where | What it says | Verdict |
| --- | --- | --- | --- | --- |
| `CIC-008` | low | `.github/workflows/ci.yml:26` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |
| `CIC-008` | low | `.github/workflows/ci.yml:44` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |
| `CIC-008` | low | `.github/workflows/ci.yml:89` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |
| `CIC-008` | low | `.github/workflows/codeql.yml:28` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |
| `CIC-008` | low | `.github/workflows/legacy.yml:28` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |
| `CIC-008` | low | `.github/workflows/legacy.yml:73` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |
| `CIC-008` | low | `.github/workflows/npm-publish.yml:16` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |
| `CIC-008` | low | `.github/workflows/scorecard.yml:21` | Job has no timeout | real — no `timeout-minutes`; the default is six hours before GitHub kills a hung job |

### vercel/nextjs-subscription-payments

| Rule | Severity | Where | What it says | Verdict |
| --- | --- | --- | --- | --- |
| `SBA-006` | high | `schema.sql:22` | Security-definer function without a pinned search_path | real — `handle_new_user()` is `security definer` with no `set search_path` — the escalation SBA-006 describes, in the starter most AI apps were built from, present in both the schema dump and the migration |
| `SBA-006` | high | `supabase/migrations/20230530034630_init.sql:22` | Security-definer function without a pinned search_path | real — `handle_new_user()` is `security definer` with no `set search_path` — the escalation SBA-006 describes, in the starter most AI apps were built from, present in both the schema dump and the migration |

### supabase/supabase-js

| Rule | Severity | Where | What it says | Verdict |
| --- | --- | --- | --- | --- |
| `SBA-007` | high | `packages/core/supabase-js/supabase/config.toml:15` | Edge function deployed without JWT verification | context — the E2E functions (`hello`, `echo`, `status`, `cors-*`) are called without a JWT on purpose; the same file is what `supabase functions deploy` reads, so the tool cannot tell a test function from a product one |
| `SBA-007` | high | `packages/core/supabase-js/supabase/config.toml:19` | Edge function deployed without JWT verification | context — the E2E functions (`hello`, `echo`, `status`, `cors-*`) are called without a JWT on purpose; the same file is what `supabase functions deploy` reads, so the tool cannot tell a test function from a product one |
| `SBA-007` | high | `packages/core/supabase-js/supabase/config.toml:23` | Edge function deployed without JWT verification | context — the E2E functions (`hello`, `echo`, `status`, `cors-*`) are called without a JWT on purpose; the same file is what `supabase functions deploy` reads, so the tool cannot tell a test function from a product one |
| `SBA-007` | high | `packages/core/supabase-js/supabase/config.toml:27` | Edge function deployed without JWT verification | context — the E2E functions (`hello`, `echo`, `status`, `cors-*`) are called without a JWT on purpose; the same file is what `supabase functions deploy` reads, so the tool cannot tell a test function from a product one |
| `SBA-007` | high | `packages/core/supabase-js/supabase/config.toml:31` | Edge function deployed without JWT verification | context — the E2E functions (`hello`, `echo`, `status`, `cors-*`) are called without a JWT on purpose; the same file is what `supabase functions deploy` reads, so the tool cannot tell a test function from a product one |
| `SBA-007` | high | `packages/core/supabase-js/supabase/config.toml:35` | Edge function deployed without JWT verification | context — the E2E functions (`hello`, `echo`, `status`, `cors-*`) are called without a JWT on purpose; the same file is what `supabase functions deploy` reads, so the tool cannot tell a test function from a product one |
| `SBA-002` | high | `packages/core/supabase-js/supabase/migrations/20250422000000_create_todos_table.sql:14` | Permissive RLS policy allows every row | context — the E2E `todos` table is deliberately readable, writable and deletable by anon so the tests have something to call |
| `SBA-002` | high | `packages/core/supabase-js/supabase/migrations/20250422000000_create_todos_table.sql:20` | Permissive RLS policy allows every row | context — the E2E `todos` table is deliberately readable, writable and deletable by anon so the tests have something to call |
| `SBA-002` | high | `packages/core/supabase-js/supabase/migrations/20250422000000_create_todos_table.sql:26` | Permissive RLS policy allows every row | context — the E2E `todos` table is deliberately readable, writable and deletable by anon so the tests have something to call |
| `CIC-002` | medium | `.github/workflows/ci-supabase-js.yml:7` | Workflow has no `permissions:` block | real — no `permissions:` block; read-only defaults make this a note |
| `CIC-006` | medium | `.github/workflows/ci.yml:34` | Every secret is handed to a called workflow | real — `secrets: inherit` hands every secret to the called workflow |
| `CIC-006` | medium | `.github/workflows/ci.yml:42` | Every secret is handed to a called workflow | real — `secrets: inherit` hands every secret to the called workflow |
| `CIC-002` | medium | `.github/workflows/integration-tests.yml:17` | Workflow has no `permissions:` block | real — no `permissions:` block; read-only defaults make this a note |
| `CIC-002` | medium | `.github/workflows/preview-release.yml:25` | Workflow has no `permissions:` block | real — no `permissions:` block; read-only defaults make this a note |
| `CIC-006` | medium | `.github/workflows/preview-release.yml:110` | Every secret is handed to a called workflow | real — `secrets: inherit` hands every secret to the called workflow |
| `CIC-002` | medium | `.github/workflows/publish.yml:32` | Workflow has no `permissions:` block | real — no `permissions:` block; read-only defaults make this a note |
| `CIC-006` | medium | `.github/workflows/publish.yml:183` | Every secret is handed to a called workflow | real — `secrets: inherit` hands every secret to the called workflow |
| `CIC-006` | medium | `.github/workflows/publish.yml:486` | Every secret is handed to a called workflow | real — `secrets: inherit` hands every secret to the called workflow |
| `CIC-006` | medium | `.github/workflows/publish.yml:495` | Every secret is handed to a called workflow | real — `secrets: inherit` hands every secret to the called workflow |
| `CIC-009` | medium | `.github/workflows/revert-commit.yml:100` | Checkout token stays on disk | real — the checkout keeps its token in `.git/config` for later steps |
| `CIC-002` | medium | `.github/workflows/slack-notify.yml:23` | Workflow has no `permissions:` block | real — no `permissions:` block; read-only defaults make this a note |
| `CIC-008` | low | `.github/workflows/block-merge.yml:10` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:15` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:72` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:121` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:181` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:257` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:345` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:415` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:536` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:601` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-core.yml:616` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-supabase-js.yml:8` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-supabase-js.yml:67` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci-supabase-js.yml:123` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci.yml:28` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci.yml:36` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/ci.yml:44` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/deprecate-version.yml:19` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/deprecate-version.yml:121` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/deprecate-version.yml:132` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/docs.yml:8` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/dogfood.yml:42` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/fix-lockfile.yml:12` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/integration-tests.yml:18` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/label-issues.yml:14` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/preview-release.yml:26` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/preview-release.yml:104` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:33` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:175` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:185` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:199` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:230` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:343` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:354` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:366` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:479` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:488` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:501` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:520` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:602` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:613` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:625` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:637` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:651` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:662` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/publish.yml:673` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/revert-commit.yml:45` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/slack-notify.yml:24` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/stale.yml:14` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/stale.yml:52` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/sync-compliance.yml:9` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `CIC-008` | low | `.github/workflows/validate-capabilities.yml:11` | Job has no timeout | real — no `timeout-minutes`; the default is six hours |
| `SBA-003` | low | `packages/core/supabase-js/supabase/migrations/20260812000000_grant_data_api_privileges.sql:5` | Anonymous role can write to a table | context — the fixture grants the Data API roles `ALL` on the test schema, which the CLI now requires; there is no production table here |
| `SBA-003` | low | `packages/core/supabase-js/supabase/migrations/20260812000000_grant_data_api_privileges.sql:6` | Anonymous role can write to a table | context — the fixture grants the Data API roles `ALL` on the test schema, which the CLI now requires; there is no production table here |
| `SBA-003` | low | `packages/core/supabase-js/supabase/migrations/20260812000000_grant_data_api_privileges.sql:8` | Anonymous role can write to a table | context — the fixture grants the Data API roles `ALL` on the test schema, which the CLI now requires; there is no production table here |

### shadcn-ui/taxonomy

Nothing reported.
