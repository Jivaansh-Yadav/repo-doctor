# @repo-doctor/worker

The hosted App: a Cloudflare Worker (Hono) that receives webhooks, queues jobs and serves the JSON API the
dashboard reads.

```
index.ts        routes and the queue consumer
webhook.ts      HMAC verification, delivery dedupe, dispatch to the grid
push.ts         the commit pass
review.ts       the pull request pass
repo-scan.ts    the scheduled full scan, and archive.ts for the older ones
queue.ts, jobs.ts, budget.ts   the queue, the job payloads, the subrequest budget
commands.ts     slash commands, gated on write access
api.ts, listing.ts, scan-status.ts, metrics.ts   what the dashboard reads
store.ts, supabase-store.ts, kv-store.ts   the store interface and its two implementations
auth.ts, auth-routes.ts   sessions, device codes, CLI tokens
```

Two rules that are easy to break: **nothing is stored that contains source code**, and **a webhook is
verified before its body is parsed**. Both are tested; keep them that way.
See [`docs/Security-Model.md`](../../docs/Security-Model.md) before changing anything in `auth*.ts` or
`webhook.ts`.
