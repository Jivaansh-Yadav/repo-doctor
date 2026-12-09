# @repo-doctor/core

The engine. Everything that decides *what a finding is* lives here; nothing here talks to the network.

| | |
| --- | --- |
| Owns | diff parsing (`view.ts`, `diff.ts`), scoring (`score.ts`), config (`config.ts`), ignores and baseline, the pass runner (`run.ts`, `engine.ts`), renderers (`render.ts`, `sarif.ts`, `junit.ts`) |
| Does not own | rules (`@repo-doctor/rules`), GitHub API calls (`@repo-doctor/github`), file and git access (`@repo-doctor/node`) |
| Entry | `src/index.ts` |

The network-shaped things — OSV advisories (`osv.ts`), the rule catalogue (`registry-client.ts`), the
model (`llm.ts`) — are **interfaces plus a client factory**, never a global fetch. A test passes a fake
and the whole pass runs offline; `bench/` does exactly that for every case. If you find yourself adding
a `fetch` to a rule, the design has gone wrong: a rule receives a `RepoView` and returns findings.

```bash
pnpm --filter @repo-doctor/core typecheck
pnpm test packages/core
```

Rules and their fixtures are elsewhere: see [`../rules`](../rules/README.md) and
[`docs/Architecture.md`](../../docs/Architecture.md).
