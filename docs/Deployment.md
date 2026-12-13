# Deployment

Three pieces of infrastructure, each optional in a different way:

| Piece               | Needed for                                      | Without it                                                                           |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| Neon Postgres       | durable history, cross-installation queries      | falls back to Supabase (if configured), then `DATA` KV, then memory                  |
| Cloudflare Worker   | the GitHub App and the dashboard                | use the local Express server (`npm run dev`), the Action, CLI, or MCP server         |
| Cloudflare Pages    | nothing — an alternative host for the dashboard | serve the dashboard from the Worker, which is one deploy less                        |

Storage order is **Neon Postgres (`DATABASE_URL`)**, then Supabase (`SUPABASE_URL` + `SUPABASE_SERVICE_KEY`), then `DATA` KV, then memory (`createStore` in `apps/worker/src/store.ts`). Both the Cloudflare Worker (`nodejs_compat`) and the local `server.ts` connect directly via the standard `pg` (`node-postgres`) driver with parameterized queries and no Neon npm packages.

The deploy workflow is written so that a repository **without** these credentials still has a green
`Deploy` job: every credential-dependent step is skipped, while install, typecheck and the dashboard
build still run. That is what a clone of this repository sees.

## 1. Database (Neon Postgres)

Schema migrations live in `db/migrations/0001_neon_schema.sql` (`repositories`, `reviews`, and `ignores` tables).
Put your pooled `DATABASE_URL` and direct `DATABASE_URL_UNPOOLED` in `.env.local` (gitignored), then run:

```bash
npm run neon:migrate         # applies db/migrations/*.sql over the direct (unpooled) connection
npm run neon:seed            # migrates live scanned repository records into Neon tables
```

For Cloudflare Workers deployment, store the pooled `DATABASE_URL` as a Worker secret:

```bash
npx wrangler secret put DATABASE_URL
```

Legacy Supabase migrations remain in `supabase/migrations/` (`0001_init.sql` through `0004_scan_run_url.sql`) if you run Supabase instead of Neon.

## 2. Worker (Cloudflare)

```bash
cd apps/worker
pnpm exec wrangler kv namespace create DEDUPE       # delivery dedupe, rate limits
pnpm exec wrangler kv namespace create AUTH         # sessions, device codes, CLI tokens
pnpm exec wrangler kv namespace create DATA         # review metadata when Supabase is omitted
pnpm exec wrangler queues create repo-doctor-review
pnpm exec wrangler queues create repo-doctor-review-dlq
```

Edit `apps/worker/wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "DEDUPE"
id = "<the id printed by the command>"

[[kv_namespaces]]
binding = "AUTH"
id = "<…>"

[[kv_namespaces]]
binding = "DATA"
id = "<…>"

[[queues.producers]]
binding = "REVIEW_QUEUE"
queue = "repo-doctor-review"

[[queues.consumers]]
queue = "repo-doctor-review"
max_batch_size = 3
max_batch_timeout = 10
max_retries = 3
dead_letter_queue = "repo-doctor-review-dlq"
```

Secrets:

```bash
pnpm exec wrangler secret put GITHUB_APP_ID
pnpm exec wrangler secret put GITHUB_PRIVATE_KEY     # paste the .pem; newlines are preserved
pnpm exec wrangler secret put GITHUB_WEBHOOK_SECRET
pnpm exec wrangler secret put SESSION_SECRET         # signs the dashboard cookie; no sign-in without it
pnpm exec wrangler secret put GITHUB_CLIENT_ID       # App user authorisation; enables sign-in
pnpm exec wrangler secret put GITHUB_CLIENT_SECRET
pnpm exec wrangler secret put ACTIONS_DISPATCH_TOKEN # fine-grained PAT (Actions: write on repo-doctor)
pnpm exec wrangler secret put INGEST_SECRET          # shared bearer secret with scan-runner.yml
pnpm exec wrangler secret put LLM_API_KEY            # optional
pnpm exec wrangler secret put SUPABASE_URL           # optional
pnpm exec wrangler secret put SUPABASE_SERVICE_KEY   # optional
```

The Worker's name comes from `name` in `wrangler.toml` and is `repo-doctor`, so a `workers.dev` deploy
lands on `https://repo-doctor.<subdomain>.workers.dev` — the dashboard is on `/`, the API on
`/api/public/*`, the webhook on `/webhook`.

Deploy, then point the GitHub App's webhook at `https://<worker>/webhook` and press **Ping** — you
should get a green delivery and `{ "ok": true }`.

### Environment matrix

| Name                    | Kind   | Required | Effect when missing                        |
| ----------------------- | ------ | -------- | ------------------------------------------ |
| `GITHUB_APP_ID`         | secret | yes      | every webhook fails signature/installation |
| `GITHUB_PRIVATE_KEY`    | secret | yes      | cannot mint installation tokens            |
| `GITHUB_WEBHOOK_SECRET` | secret | yes      | every delivery is rejected with 401        |
| `LLM_API_KEY`           | secret | no       | AI analyzer is skipped, no note, no cost   |
| `LLM_MODEL`             | var    | no       | `gpt-4o-mini`                              |
| `LLM_BASE_URL`          | var    | no       | `https://api.openai.com/v1`                |
| `DATABASE_URL`          | secret | no       | falls back to Supabase, `DATA` KV, or memory |
| `SUPABASE_URL`          | secret | no       | legacy fallback when `DATABASE_URL` is unset |
| `SUPABASE_SERVICE_KEY`  | secret | no       | same                                       |
| `SESSION_SECRET`        | secret | no       | no sign-in: `/api/me` answers 501, dashboard is read-only |
| `GITHUB_CLIENT_ID`      | secret | no       | no OAuth sign-in, so no dashboard for anyone |
| `GITHUB_CLIENT_SECRET`  | secret | no       | same                                       |
| `ENVIRONMENT`           | var    | no       | telemetry label only                       |
| `DASHBOARD_ORIGIN`      | var    | no       | CORS allows `http://localhost:3000`        |
| `PUBLIC_ORIGIN`         | var    | no       | redirects fall back to the request's origin |
| `GITHUB_APP_SLUG`       | var    | no       | no "Install" link in the dashboard          |
| `SCAN_SUBREQUEST_BUDGET`| var    | no       | `32`, for PR/commit passes on Workers Free |
| `ACTIONS_DISPATCH_TOKEN`| secret | yes*     | on-demand scans cannot dispatch `scan-runner.yml` (*required for hosted scans) |
| `INGEST_SECRET`         | secret | yes*     | `POST /api/ingest/scan` returns 501 (*must match Actions secret `INGEST_SECRET`) |
| `SCAN_RUNNER_REPO`      | var    | no       | `Jivaansh-Yadav/repo-doctor`               |
| `SCAN_RUNNER_WORKFLOW`  | var    | no       | `scan-runner.yml`                          |
| `SCAN_RUNNER_REF`       | var    | no       | `main`                                     |
| `OSV_ENDPOINT`          | var    | no       | `https://api.osv.dev/v1/query`             |
| `NPM_ENDPOINT`          | var    | no       | `https://registry.npmjs.org`               |

Rotating a secret takes effect on the next request; no redeploy is needed. Rotating the GitHub App
private key is `wrangler secret put GITHUB_PRIVATE_KEY` and nothing else.

### Whole-repository scanning in GitHub Actions (`scan-runner.yml`)

Whole-repository code scanning runs in GitHub Actions inside the `repo-doctor` repository
(`.github/workflows/scan-runner.yml`) rather than inside the Cloudflare Worker:

1. **On-demand scans** (from the dashboard or `repo-doctor scan --remote`) enqueue a `scan` job in
   the Worker, which triggers `workflow_dispatch` on `scan-runner.yml` with the target repository.
2. **Fleet scans** run automatically on a daily schedule (`0 6 * * *`) — or via manual dispatch
   with blank `owner`/`repo` — discovering every active repository across all GitHub App
   installations and scanning them in a parallel matrix.
3. **Logs and artifacts** live natively in GitHub Actions of `repo-doctor`: every run keeps its
   step stdout, a Markdown job summary (`$GITHUB_STEP_SUMMARY`), and a 90-day structured JSON log
   artifact (`scan-log.json` + `summary.md`, metadata only — never raw source code).
4. **Ingest back to the Worker**: once a scan finishes, `scripts/run-repo-scan.ts` updates the
   target repository's Repo Health Report issue and posts metadata plus the Actions `runUrl` to
   `POST /api/ingest/scan`, authenticated with `INGEST_SECRET`. The dashboard and CLI surface a
   direct **Scan log ↗** link to that GitHub Actions run.

Configure these **repository secrets** and **variables** on `repo-doctor`:

| Name                 | Kind   | Purpose                                                                     |
| -------------------- | ------ | --------------------------------------------------------------------------- |
| `GITHUB_APP_ID`      | secret | Mints installation tokens for cloning target repos and updating health issues |
| `GITHUB_PRIVATE_KEY` | secret | GitHub App private key (`.pem`)                                             |
| `INGEST_SECRET`      | secret | Shared bearer secret matching the Worker's `INGEST_SECRET`                  |
| `LLM_API_KEY`        | secret | Optional model key for `AIR-001`                                            |
| `SCAN_INGEST_URL`    | var    | Base URL of your deployed Worker (e.g. `https://repo-doctor.<subd>.workers.dev`) |
| `DASHBOARD_ORIGIN`   | var    | Optional dashboard origin for links in health issues (defaults to `SCAN_INGEST_URL`) |

And on the Cloudflare Worker, set:
- `ACTIONS_DISPATCH_TOKEN` — a fine-grained GitHub token scoped to `repo-doctor` with **Actions: Read and write**
- `INGEST_SECRET` — the exact same random secret configured in GitHub Actions

PR and commit passes still run in the Worker queue consumer under `SCAN_SUBREQUEST_BUDGET` (default `32` on Workers Free, `600` on Workers Paid).

## 3. Dashboard (served by the Worker)

The dashboard is a static build, and the Worker serves it from its own origin — `[assets]` in
`wrangler.toml`. One deploy, one URL, and the dashboard's `/api/public/*` calls stay relative: no
`VITE_API_BASE`, no CORS, nothing to keep in sync.

```bash
pnpm --filter @repo-doctor/worker build     # builds the dashboard, then the Worker
cd apps/worker && pnpm exec wrangler deploy --var ENVIRONMENT:production
```

Open the Worker URL and the dashboard is there; `/` and `/acme/api` are answered with the single page
shell, `/api/public/repos` and `/healthz` by the API.

`run_worker_first = true` in `[assets]` is load-bearing. Without it the single-page fallback answers
`/api/public/repos` with `index.html` and a 200, and the dashboard parses HTML as JSON — the failure
looks like "no data" rather than a broken deploy. `apps/worker/test/assets.test.ts` fails if that line
is removed, and also pins the `directory` to `apps/dashboard/dist`.

Both variables are build-time and optional:

| Variable         | Default                                     | What it changes                                |
| ---------------- | ------------------------------------------- | ---------------------------------------------- |
| `VITE_API_BASE`  | empty (same origin, proxied in `vite dev`)  | Where `/api/public/repos` is read from         |
| `VITE_DOCS_BASE` | this repository's `docs/Rules.md` on `main` | Where a rule id links for the long explanation |

### Using Cloudflare Pages instead

Supported, at the cost of a second deploy and an exact-match CORS pair:

```bash
cd apps/dashboard
VITE_API_BASE=https://<worker-host> pnpm build
pnpm exec wrangler pages deploy dist --project-name repo-doctor-dashboard
```

Then set the Worker's `DASHBOARD_ORIGIN` to the Pages URL (`https://<project>.pages.dev`) and redeploy
it. CORS there is exact-match (the code only honours `DASHBOARD_ORIGIN` or a literal `*`), and
`*.pages.dev` and `*.workers.dev` are different origins, so leaving `VITE_API_BASE` empty in this
setup makes every API call fall through to the sample estate. GitHub Actions does not deploy Pages;
the `dashboard` job it had for that was removed when the dashboard moved into the Worker.

With no reachable API the dashboard shows its sample estate either way: the sample data is compiled
in, not fetched, so nothing is written and no request leaves the browser.

## The `Deploy` workflow

`.github/workflows/deploy.yml` runs on every push to `main` and on demand. Three jobs, each with a
`production` environment:

| Job                   | Steps                                                      | Skips when                       |
| --------------------- | ---------------------------------------------------------- | -------------------------------- |
| `database migrations` | `supabase/setup-cli`, `supabase db push`                   | `SUPABASE_ACCESS_TOKEN` is empty |
| `worker`              | install, typecheck, build the dashboard, `wrangler deploy` | `CLOUDFLARE_API_TOKEN` is empty  |
| `smoke test`          | `pnpm smoke` against `vars.API_BASE_URL`                   | the variable is unset            |

Repository secrets it reads: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `SUPABASE_ACCESS_TOKEN`,
`SUPABASE_DB_URL`. Repository variables: `API_BASE_URL` (the Worker URL, used by the smoke job) and
`DASHBOARD_ORIGIN` (only needed if the dashboard is on Pages).

This is why a fork — or this repository before you configure anything — has a passing `Deploy`:
nothing is skipped _silently_, each skipped step appears in the job log with its reason.

### `No access to the specified resource` on deploy

`wrangler deploy` reads the previous deployment before it uploads, so a credential that can write
scripts but not read `…/workers/scripts/<name>/deployments` fails with

```
A request to the Cloudflare API (/accounts/<id>/workers/scripts/repo-doctor/deployments) failed.
  No access to the specified resource.
```

before anything is uploaded. Create the token with **Workers Scripts: Edit** — KV and Queues alone are
not enough. `wrangler login` needs the same granularity: its broader `workers:write` grant is rejected
here, while `wrangler login --scopes workers_scripts:write --scopes workers_kv:write --scopes
queues:write --scopes account:read` works. The error names an endpoint the config never mentions, so it
reads like a broken `wrangler.toml` rather than a credential that is one permission short.

## Smoke test

```bash
SMOKE_URL=https://<worker-host> pnpm smoke
```

It checks `/healthz` for `{ ok: true }` and a version, and fails non-zero otherwise. Useful right after
a deploy, and as a canary in the deploy workflow.

## Rolling back

| Piece      | Rollback                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------- |
| Worker     | `wrangler deployments list` → `wrangler rollback <id>`                                   |
| Dashboard  | ships inside the Worker: the same `wrangler rollback <id>` restores the previous build   |
| Migrations | additive only, by design; write a new migration rather than dropping a column            |
| Action     | repoint consumers at the previous tag; the bundle is in git, so a tag is a full rollback |

## Checklist for a real installation

- [ ] GitHub App created with the four permissions and three events
- [ ] `.pem` stored as `GITHUB_PRIVATE_KEY`, App ID as `GITHUB_APP_ID`
- [ ] webhook secret stored, and identical to the one in the App settings
- [ ] KV namespace id in `wrangler.toml`, both queues created
- [ ] migrations applied, or Supabase deliberately omitted
- [ ] the Worker URL serves both the dashboard and `/api/public/repos` (no CORS pair to keep in sync)
- [ ] `DASHBOARD_ORIGIN` set only if the dashboard lives on Pages
- [ ] ping delivery green
- [ ] one real pull request reviewed, one inline comment applied
- [ ] `/repodoctor rerun` and `/repodoctor ignore <id>` tested by a maintainer
- [ ] a non-maintainer's `/repodoctor rerun` does nothing
