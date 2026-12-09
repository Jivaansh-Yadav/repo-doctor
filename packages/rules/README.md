# @repo-doctor/rules

Every rule, in one place, with the fixture that proves it fires and the fixture that proves it does not.

```
src/sec/      secrets (SEC)          src/cic/     CI, workflows, Actions (CIC)
src/sba/      Supabase and SQL (SBA) src/dep/     dependencies (DEP)
src/agt/      agent safety (AGT)     src/tst/     test integrity (TST)
src/ver/      model output (VER)     src/air/     AI review (AIR)
src/containers/  Dockerfiles (DOC)
fixtures/<ID>/  the files a rule is run against, plus quiet.json for the must-not-fire case
```

`src/registry.ts` is the single list. It is validated by `pnpm rules:check`: every rule needs a fixture,
a unique id, a severity, the passes it runs in, and a row in `docs/Rules.md`. The docs are generated
from the registry (`pnpm rules:docs`) and the dashboard catalogue with them — never edit
`docs/Rules.md` by hand.

## Adding a rule

1. Write the fixture first: `fixtures/WEB-001/*.ts` (must fire) and `fixtures/WEB-001/quiet.json` (must not).
2. Add the rule to the pack's `index.ts` and to `src/registry.ts`.
3. `pnpm rules:docs && pnpm test && pnpm bench`.

A rule that cannot be described in one sentence, or whose fix text is "consider reviewing this", is not
ready. Quiet on ordinary code matters more than coverage — see
[`docs/False-Positives.md`](../../docs/False-Positives.md).
