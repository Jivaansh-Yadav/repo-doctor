<!---
The four things a pull request is checked against are in CONTRIBUTING.md. The short version is below.
-->

## What changed

<!-- One paragraph. Link the issue if there is one. -->

## Why

<!-- The problem this solves. -->

## How it was tested

<!-- Commands you ran, plus anything you checked by hand. -->

- [ ] `pnpm check` passes (lint, typecheck, test, bench, build)
- [ ] New behaviour has a test, or the reason it cannot have one is written down
- [ ] The benchmark still passes: no clean case flagged, recall unchanged or better
- [ ] `packages/action/dist` is regenerated if `core`, `github` or `action` changed (`pnpm build`)

## Security checklist

- [ ] No source code, diff text or line content is stored anywhere
- [ ] Nothing new reaches the LLM prompt without going through redaction first
- [ ] Pull request content is still treated as untrusted data
- [ ] No secret, token or private key is added to the repository or to a log line
