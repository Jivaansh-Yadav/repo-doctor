# Deployment

Three pieces of infrastructure, each optional in a different way:

| Piece               | Needed for                                      | Without it                                                                           |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| Supabase (Postgres) | dashboard history, `/repodoctor ignore`         | reviews work, dashboard shows the demo dataset, `ignore` returns "store unavailable" |
| Cloudflare Worker   | the GitHub App and the dashboard                | use the Action, or run the dashboard locally                                         |
| Cloudflare Pages    | nothing — an alternative host for the dashboard | serve the dashboard from the Worker, which is one deploy less                        |

The deploy workflow is written so that a repository **without** these credentials still has a green
`Deploy` job: every credential-dependent step is skipped, while install, typecheck and the dashboard
build still run. That is what a clone of this repository sees.

## 1. Database (Supabase)

```bash
supabase link --project-ref <ref>
supabase db push            # applies supabase/migrations/*.sql
```

Two migrations:

| Migration               | Contents                                                                                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0001_init.sql`         | `repositories`, `reviews`, `ignores`; RLS on all three; `revoke all … from anon, authenticated`; indexes on `full_name`, `installation_id`, review recency |
| `0002_public_repos.sql` | the public-visibility flag the dashboard reads                                                                                                             |

The access model is deliberately paranoid: RLS is on, **no policy grants anything** to `anon` or
`authenticated`, and the grants are revoked as well. The worker uses the service key, which bypasses
RLS. A mistake in a future policy still cannot expose rows through the public anon key.

## 2. Worker (Cloudflare)

```bash
cd apps/worker
pnpm exec wrangler kv namespace create DEDUPE       # → wrangler.toml
pnpm exec wrangler queues create repo-doctor-review
pnpm exec wrangler queues create repo-doctor-review-dlq
```

Edit `apps/worker/wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "DEDUPE"
id = "<the id printed by the command>"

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
| `SUPABASE_URL`          | secret | no       | in-memory store; dashboard unavailable     |
| `SUPABASE_SERVICE_KEY`  | secret | no       | same                                       |
| `ENVIRONMENT`           | var    | no       | telemetry label only                       |
| `DASHBOARD_ORIGIN`      | var    | no       | CORS allows `http://localhost:3000`        |
| `OSV_ENDPOINT`          | var    | no       | `https://api.osv.dev/v1/query`             |
| `NPM_ENDPOINT`          | var    | no       | `https://registry.npmjs.org`               |

Rotating a secret takes effect on the next request; no redeploy is needed. Rotating the GitHub App
private key is `wrangler secret put GITHUB_PRIVATE_KEY` and nothing else.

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
