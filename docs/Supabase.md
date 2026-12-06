# Next.js + Supabase

Most AI-built applications are the same stack: a Next.js app on Vercel or Cloudflare, Postgres behind
it, and Supabase's client doing the talking. The dangerous part of that stack is not the TypeScript —
it is a migration that shipped without Row Level Security, a helper function that runs as its owner,
an edge function deployed with the gate open, and a key that ended up on the wrong side of the
`"use client"` boundary.

repo-doctor models that stack directly. Nine `supabase/*` rules and three secret rules read the SQL,
the config and the imports, and each one answers a question you can check in the database.

## What it reads

| Source                                                 | Read as                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `supabase/migrations/*.sql` (any `.sql` in the change) | statements, not lines — a policy and its table are usually a dozen lines apart |
| `supabase/config.toml`                                 | per-function settings, including `verify_jwt`                                  |
| `.ts`, `.tsx`, `.js`, `.jsx`                           | which side of the client/server line the file is on                            |

The SQL reader respects strings, dollar-quoted bodies (`$$ … $$`) and comments, so `create table`
inside a log message is not a table and a `;` inside a function body does not split the statement.
Line numbers point at the new file, not the diff.

## The nine rules

| Rule      | Fires when                                                         | Why it matters                                   |
| --------- | ------------------------------------------------------------------ | ------------------------------------------------ |
| `SBA-001` | a table is created in `public` without `enable row level security` | the anon key reads and writes every row          |
| `SBA-002` | a policy uses `using (true)`, and either writes or shows every row of a table with an owner | the policy is a formality; nothing is filtered   |
| `SBA-003` | `grant … insert/update/delete … to anon`                           | anon can write; RLS is the only gate left        |
| `SBA-004` | a storage bucket is created public                                 | every object is served to anyone with the URL    |
| `SBA-005` | the service-role key is referenced from browser code               | one request from DevTools and RLS is over        |
| `SBA-006` | `security definer` without `set search_path`                       | the caller decides which schema the body reads   |
| `SBA-007` | `verify_jwt = false` for an edge function                          | the function is public although it looks private |
| `SBA-008` | a view in `public` without `security_invoker`                      | PostgREST serves the view; it runs as its owner  |
| `SBA-009` | `alter table … disable row level security`                         | every policy on the table is gone at once        |

Rules for secrets sit beside them: `SEC-007` (a Supabase secret key), `SEC-008` (a JWT whose payload
says `service_role`) and `SEC-009` (a `postgres://user:password@host` URL) fire on any added line,
including `.env.example` files that are one commit away from being real.

## Row Level Security across all migrations

A table and its `enable row level security` statement are often in different migrations — one creates
`orders`, a later one hardens it. The scan therefore reads every migration in the change, collects
every table that has RLS enabled anywhere in it, and only then reports the tables that were created
without it. A policy added in a later file counts.

Four deliberate choices keep that from producing noise:

- **Only the `public` schema.** A table in `create schema internal` is not reachable with the anon
  key, so it is not this rule's business. The same applies to a view in a private schema.
- **A schema under a test directory is a fixture.** `packages/db/test/supabase/migrations` exists so
  the suite has tables to query; it has no RLS anywhere and is right that way. SQL and
  `config.toml` files under `test/`, `tests/`, `fixtures/`, `examples/`, `demo/`, `dev/`, `local/`,
  `infra/` or `docker/` are skipped — see `isLocalInfrastructure` in
  [`files.ts`](../packages/rules/src/files.ts). `deploy/` and `terraform/` are scanned, because those
  ship.
- **A read-only policy is judged by the rows.** `for select using (true)` on a price list, a product
  catalogue or a published page is a decision: RLS is on, only reads are open, and nothing in the
  table says the rows belong to anyone. The same policy on `documents (owner_id, body)` shows every
  customer's documents, and `SBA-002` reports it. The columns decide — `user_id`, `owner_id`,
  `account_id`, `tenant_id`, `author_id`, `created_by`, `org_id`, `workspace_id`, `team_id`,
  `customer_id` — and a table the change does not create is unknown, which is reported rather than
  excused. A policy with no `for` means `all`, and `all` writes.
- **Tables you declared public.** `SBA-001` and `SBA-002` accept an allowlist:

```yaml
rules:
  SBA-001:
    options:
      publicTables: [countries, plans, release_notes]
```

A table may be in the list by bare name or as `public.countries`.

## The security-definer function

This is the quietest way a Supabase project leaks. The function looks correct, the policy looks
correct, and the escalation happens inside the function:

```sql
-- flagged: SBA-006
create or replace function public.is_admin(uid uuid)
returns boolean
language sql
security definer
as $$
  select exists (select 1 from public.admins where id = uid);
$$;
```

`security definer` means "run as the owner", so the body ignores the caller's RLS. Without a pinned
`search_path`, the schema names inside the body resolve against the caller's path — and `pg_temp` is
searched first by default. A caller who can create a temporary table named `admins` decides the
answer.

```sql
-- quiet: the path is pinned, so `admins` can only mean `public.admins`
create or replace function public.is_admin(uid uuid)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where id = uid);
$$;
```

## Views are not tables

PostgREST exposes every view in `public` at `/rest/v1/<view>`, and a view is `SECURITY INVOKER` only
when it says so. By default it runs as its owner, which means a view over a policy-protected table
hands back every row:

```sql
-- flagged: SBA-008, the RLS on posts is irrelevant to this query
create view public.feed as select id, body from public.posts;

-- quiet
create view public.feed with (security_invoker = true) as select id, body from public.posts;
```

## Edge functions and the JWT gate

`supabase/config.toml` decides, per function, whether the gateway checks the caller's token before
the function runs:

```toml
[functions.stripe-webhook]
verify_jwt = false   # flagged: SBA-007
```

Sometimes that is right — a webhook cannot send a Supabase JWT, so the function verifies the
provider's signature itself. That is why the finding says what it says instead of assuming a leak:
`verify_jwt = false` is fine if the first thing the function does is check who is calling. If it is
not, the function is public.

## Which side of the client boundary

`SBA-005` fires when the service-role key appears in a file that runs in the browser. That includes:

- a `"use client"` directive anywhere in the file
- anything under `components/`, `hooks/`, `pages/` or `public/`
- `.tsx` / `.jsx` files
- `client.ts` / `browser.ts`

and never `/server`, `/api`, `/actions`, `/middleware`, `/jobs`, `/workers`, `*.server.ts`,
`route.ts` or `middleware.ts`. A key read in a server route and passed down as a prop is still a
leak if the prop crosses into a client component, but that is a data-flow question this rule does not
try to answer.

## What it cannot see

Being explicit about the edges is the difference between a tool you keep and a tool you mute.

- **The dashboard.** A table created in the Supabase UI has no migration, so there is nothing to
  read. Enable RLS there by hand, or adopt `supabase db pull` so the schema lives in the repository.
- **Dynamic SQL.** `do $$ begin execute format(…) end $$;` is masked like any other body. If the
  statement is assembled at runtime, the rule cannot see it.
- **Policies added by an earlier migration outside the change.** A pull request sees its own files.
  If a table was created in an old migration without RLS and the PR only adds a policy, nothing
  fires — correctly, because the PR fixed it. The weekly [scheduled scan](Configuration.md) is what
  audits the whole repository.
- **Application logic.** A policy can be perfectly scoped and the API route can still pass
  `user_id` from the request body instead of the session. That is `ai/authorization` territory, and
  only when a model is configured.
- **The anon key in the bundle.** It is designed to be public. Only the service-role key is a
  finding.

## A migration that passes

```sql
create table public.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now()
);

alter table public.posts enable row level security;

create policy "own posts" on public.posts
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create view public.feed with (security_invoker = true) as
  select id, body, created_at from public.posts order by created_at desc;
```

Nothing in that file is reported. Every rule above has a fixture proving the flagged version fires
and the hardened version does not, and a benchmark case runs both.
