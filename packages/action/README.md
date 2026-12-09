# @repo-doctor/action

The GitHub Action. A thin entry point: read the inputs, pick the pass, resolve the token, call the
engine, publish. `action.yml` documents every input; the code is one file per event.

Deterministic by default: every rule but the opt-in `AIR-001` model pass decides from the diff alone,
so the same commit always produces the same check run and the same exit code. A required status check
that changes its mind on a re-run is worse than no check at all.

```
src/index.ts    entry — reads inputs, dispatches
src/inputs.ts   action.yml inputs → a validated object
src/pr.ts       pull_request: diff → engine → review + check run
src/commit.ts   push: per-commit check runs, commit comment for criticals
src/scan.ts     schedule / workflow_dispatch: the full scan
src/health.ts   the health issue and the badge JSON
src/autofix.ts  the optional fix pull request
```

**`dist/index.cjs` is committed and must be regenerated whenever `core`, `github`, `action` or `node`
changes** — `pnpm build` does it, and CI fails on drift (`git diff --exit-code -- packages/action/dist`).
It is committed because a published Action tag has to run without a build step.
