# Deployment

Three pieces of infrastructure, each optional in a different way:

| Piece               | Needed for                                      | Without it                                                                           |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| Supabase (Postgres) | durable history, cross-installation queries      | reviews and ignores are kept in the `DATA` KV namespace instead, which the dashboard reads |
| Cloudflare Worker   | the GitHub App and the dashboard                | use the Action, `repo-doctor scan` locally, or the MCP server                        |
| Cloudflare Pages    | nothing — an alternative host for the dashboard | serve the dashboard from the Worker, which is one deploy less                        |

Storage order is Supabase, then KV, then memory (`createStore` in `src/store.ts`): a deployment with
no database still has a dashboard and working `/repodoctor ignore`, because the `DATA` namespace keeps
the same metadata. Postgres is the right choice when you want SQL over it, or history that outlives
the namespace's size.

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
| `SESSION_SECRET`        | secret | no       | no sign-in: `/api/me` answers 501, dashboard is read-only |
| `GITHUB_CLIENT_ID`      | secret | no       | no OAuth sign-in, so no dashboard for anyone |
| `GITHUB_CLIENT_SECRET`  | secret | no       | same                                       |
| `ENVIRONMENT`           | var    | no       | telemetry label only                       |
| `DASHBOARD_ORIGIN`      | var    | no       | CORS allows `http://localhost:3000`        |
| `PUBLIC_ORIGIN`         | var    | no       | redirects fall back to the request's origin |
| `GITHUB_APP_SLUG`       | var    | no       | no "Install" link in the dashboard          |
| `SCAN_SUBREQUEST_BUDGET`| var    | no       | `32`, the free-plan size; see below         |
| `OSV_ENDPOINT`          | var    | no       | `https://api.osv.dev/v1/query`             |
| `NPM_ENDPOINT`          | var    | no       | `https://registry.npmjs.org`               |

Rotating a secret takes effect on the next request; no redeploy is needed. Rotating the GitHub App
private key is `wrangler secret put GITHUB_PRIVATE_KEY` and nothing else.

### The plan, the subrequest limit, and what a scan does about it

A Worker may make **50 subrequests per invocation on the free plan**, 1,000 on Workers Paid. A
subrequest is any `fetch` — a GitHub call, an OSV query, a registry lookup. One on-demand scan does
all three, and its allowance is not per-rule, so a scan can spend the whole thing twice over.

What happens then is worth knowing, because it does not look like a bug in the scan:

1. the invocation throws `Too many subrequests`;
2. the queue counts a failed delivery and retries it — two more times, on the same message;
3. after `max_retries` the message is gone, and the consumer pauses itself after repeated failures,
   so later scans sit in the queue and the dashboard shows nothing at all.

`src/budget.ts` prevents step 1 by dividing the allowance before the pass starts: `SCAN_SUBREQUEST_BUDGET`
(default **32** on the free plan, raise to `600` on Workers Paid) is split between file reads,
external lookups, and a reserve for the pass's own requests. A lookup that runs out throws, the rule
records "dependency check unavailable" in the pass notes, and the score still covers the rest.

You can see the split in the pass log line:

```
{"message":"manual scan stored","repo":"…","score":100,"files":678,"notes":7,
 "headMs":496,"viewMs":257,"passMs":2956,"readCount":0,"readMs":0,"totalMs":3709}
```

`readCount` is the file reads; the rest of the budget went to lookups. A measured scan of a 678-file
repository costs about 31 subrequests, so the default leaves the margin that keeps a scan from
becoming a stalled queue.

Two consequences to plan for:

* **Large repositories are scanned in part on the free plan.** The pass says so — in its notes, in
  `scanStatus` on `/api/me/repos/:owner/:repo/latest`, and in the dashboard as *partial scan* — and
  the CLI prints the same sentence. A partial scan is a real score over part of the tree, not a
  failure; it is also not a clean bill of health. Workers Paid: `SCAN_SUBREQUEST_BUDGET = "600"`.
* **A scan that does fail is recorded, not retried forever.** `handleQueue` writes
  `scanstatus:<repoId>` to `DEDUPE` with the reason and acks the message once it has failed twice, so
  the consumer keeps delivering and the dashboard can explain the empty score.

If scans look stuck, this is the order to check: `wrangler tail` (does a `queue batch` line appear?),
`wrangler queues info repo-doctor-review` (`backlog_count`), then the Worker's own invocation history —
`workersInvocationsAdaptive` filtered to `eventType: "queue"` shows `success` / `internalError` and the
subrequest count per invocation.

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
