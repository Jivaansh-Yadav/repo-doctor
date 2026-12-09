# Changelog

## Unreleased

A scan now fits inside the Worker's free-plan subrequest limit instead of dying at it, and a scan that
could not read the whole tree says so — in the dashboard, on the stored report, and in the CLI.

### Bug Fixes

* the queue consumer stalled on large repositories because a scan spent its entire 50-subrequest
  allowance on dependency lookups before reading a file: every dependency looked new, so OSV and
  registry were asked once per package. One allowance per invocation is now split before work starts
  (`apps/worker/src/budget.ts`), metered on both clients, and configurable with
  `SCAN_SUBREQUEST_BUDGET` (32 on the deployed free plan; up to 950 on a paid one)
* `repo-doctor scan --remote` returned as soon as the repository had *any* score, so on a repository
  that had been scanned before it reported the old number and exited 0. It now waits for a newer
  `scannedAt`, reports a failed scan with exit code 3, and prints `Partial scan: …` when only part of
  the tree could be read
* a scan that covered part of the tree stored a score with no mention of it. The dashboard's report
  route now shows what the last scan could not finish, including on a later visit, and the CLI prints
  the same caveat

### Documentation

* `docs/For-Agents.md`: what an agent should call for "is this change safe" versus "how healthy is
  this repository", the exit codes, the JSON shape, the MCP tools and the Action inputs
* the deployment guide explains the plan limit, the budget split and how to tell a stalled scan from a
  slow one; the security model documents sessions, device codes and CLI tokens

## [0.5.0](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.4.0...v0.5.0) (2026-12-09)


### Features

* **connect:** OAuth is the front door, a token is the last resort ([9994091](https://github.com/Jivaansh-Yadav/repo-doctor/commit/9994091399bdb68d5b743bffcc720c75dcfdadc0))
* **dashboard:** a motion system, ambience, and interaction states ([35c5cbc](https://github.com/Jivaansh-Yadav/repo-doctor/commit/35c5cbc6288dd0e0ad82be0c765b1e4b1fe6c86f))
* **dashboard:** a phosphor-green audit console, dark-first ([2c4d5af](https://github.com/Jivaansh-Yadav/repo-doctor/commit/2c4d5af9dbecd4d8caa68a070c3ccab0516b44f6))
* **dashboard:** blue where the words are links ([187b97d](https://github.com/Jivaansh-Yadav/repo-doctor/commit/187b97da2d7215e9359f85b433600217c4622afb))
* **dashboard:** bound the long lists, and put some colour on the paper ([f36c561](https://github.com/Jivaansh-Yadav/repo-doctor/commit/f36c5619591157edb0e02f732e179b7160793685))
* **dashboard:** give light mode its colour back ([31b9011](https://github.com/Jivaansh-Yadav/repo-doctor/commit/31b9011df347f4e7487eb66da9444792daa29294))
* **dashboard:** show what the last scan could not finish ([e288d52](https://github.com/Jivaansh-Yadav/repo-doctor/commit/e288d527ad1b634b34ca84f1bcbdf8d34a811172))
* one account across the dashboard, the App and the CLI ([b09e35c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b09e35c36b9f3bd9ab6ae6647a56ab8bababa435))
* **scan:** scan a whole repository on demand, so an installed repo is never blank ([68a6031](https://github.com/Jivaansh-Yadav/repo-doctor/commit/68a6031b8928406e3c8b1264a9c1f872ed85bf92))
* **worker:** a full scan writes the Repo health issue ([5e35690](https://github.com/Jivaansh-Yadav/repo-doctor/commit/5e35690b2f4f048b9c69a40114f3917764cad819))
* **worker:** answer "why is there no score" on the /latest poll ([7193489](https://github.com/Jivaansh-Yadav/repo-doctor/commit/719348932e1c60e3b17bbed5a3a7bc68ea58ce87))
* **worker:** read the whole tree in one request ([d80b619](https://github.com/Jivaansh-Yadav/repo-doctor/commit/d80b61918f764a441dc1ed2063941b7fa187d5f4))


### Fixes

* a repository you can see is a repository you can open ([1940f1a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1940f1a8e4f344c81100c6ec901c59cfa31b995d))
* **bench:** measure the gauntlet with the defaults people actually get ([10a931d](https://github.com/Jivaansh-Yadav/repo-doctor/commit/10a931dd7d3ce673049021c0906458fc129bea1b))
* cap the AI rule's file count at the number the docs promise ([a2412c5](https://github.com/Jivaansh-Yadav/repo-doctor/commit/a2412c55c0a8fd7d32a69c70aec9db548d9a539d))
* **cli:** wait for a newer scan instead of reporting the old score ([c4e9bea](https://github.com/Jivaansh-Yadav/repo-doctor/commit/c4e9bea5810a25414d7b6988e407378e76bb0b95))
* **connect:** point the device flow at the hash route, and open the token form when it is the only way in ([75f55f0](https://github.com/Jivaansh-Yadav/repo-doctor/commit/75f55f0996fa4c2641dbab73d844cccc75a854d3))
* **dashboard:** a code block is not an inline chip ([257713c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/257713cdcdb36f0306450d652632938030506011))
* **dashboard:** a folded panel is a folded panel ([d749660](https://github.com/Jivaansh-Yadav/repo-doctor/commit/d749660df8d25b48cd073522df463fd73eb9ac5f))
* **dashboard:** keep the mobile bar on the top edge ([a9854e3](https://github.com/Jivaansh-Yadav/repo-doctor/commit/a9854e32c973974370b2de099a77ba54a5a538f2))
* **github:** accept a PKCS[#1](https://github.com/Jivaansh-Yadav/repo-doctor/issues/1) key and stop calling a PEM header a key ([#67](https://github.com/Jivaansh-Yadav/repo-doctor/issues/67)) ([1ac96dc](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1ac96dc6787d680c6ef7726b30f2b9373005fc28))
* **preview:** proxy /api to the deployed Worker so the preview has an account ([a1c82e3](https://github.com/Jivaansh-Yadav/repo-doctor/commit/a1c82e3aa0bc5f1487a7b7eede3a1de3a3bb3130))
* **worker:** keep a scan inside the Worker's subrequest budget ([e282819](https://github.com/Jivaansh-Yadav/repo-doctor/commit/e282819da2fce2b568548ef1f21c0d55bc1b30ff))


### Performance

* **account:** cache the installation listing and stop polling the estate ([983d114](https://github.com/Jivaansh-Yadav/repo-doctor/commit/983d114b935a9ab5684d43593f4e13a9e2dfd6b5))
* **account:** read /api/me without the browser cache, and force it after an install ([91606ee](https://github.com/Jivaansh-Yadav/repo-doctor/commit/91606eea9c7fc66782b2dfb7fb3a7f9fc55daee5))
* **dashboard:** stop repainting the whole page, and give light mode a palette ([64ee0fb](https://github.com/Jivaansh-Yadav/repo-doctor/commit/64ee0fb7e355cea1ee4198c3194312851f611ff9))


### Documentation

* an agent-facing guide, and the log of what a scan could not do ([0b093fa](https://github.com/Jivaansh-Yadav/repo-doctor/commit/0b093fa6f3685b1930b3d9251bf3b29d19517f5b))
* record the account latency numbers in the 0.5.0 entry ([6055c1a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/6055c1a6049a487824b26bc004a94d447219e330))

## [0.5.0](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.4.0...v0.5.0) (2026-12-08)

The service and the terminal became one product: one account across the dashboard, the GitHub App and
the CLI, and a scan you can start from any of them.

### Features

* one account across the dashboard, the App and the CLI — OAuth or a token for the browser, a device
  code for a terminal, and the same repository list in both ([b09e35c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b09e35c))
* `repo-doctor login`, `logout`, `whoami` and `status`: the terminal reads the account's repositories
  and scores, stored in `~/.config/repo-doctor/credentials.json` at mode 600 ([b09e35c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b09e35c))
* a whole-repository scan on demand, from the dashboard or from `repo-doctor scan --remote`, so an
  installed repository has metrics without waiting for a push ([68a6031](https://github.com/Jivaansh-Yadav/repo-doctor/commit/68a6031), [1940f1a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1940f1a))
* the account's own repositories are readable through `/api/me/repos/...`, private ones included ([1940f1a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1940f1a))

### Performance

* the installation's repository list is cached in the Worker for ten minutes and dropped by the
  installation webhook, so the dashboard, the reports and `repo-doctor status` stop paying GitHub's
  0.4–1.0 s listing call on every request — a warm load measured 215 ms against 1825 ms cold, where
  every load used to be cold ([983d114](https://github.com/Jivaansh-Yadav/repo-doctor/commit/983d114))
* a running scan is polled through `/api/me/repos/:owner/:repo/latest` instead of rebuilding the
  whole estate twenty times ([983d114](https://github.com/Jivaansh-Yadav/repo-doctor/commit/983d114))

### Bug Fixes

* every pass stored a repository as neither public nor private, which kept the public directory empty
  and made an opened report answer "not reviewed" for a repository that had a score ([1940f1a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1940f1a))
* the CLI device flow pointed at `#/cli`, which the dashboard did not route ([75f55f0](https://github.com/Jivaansh-Yadav/repo-doctor/commit/75f55f0))
* the deployed Worker fell back to an in-isolate store, so the dashboard listed nothing ([a1c82e3](https://github.com/Jivaansh-Yadav/repo-doctor/commit/a1c82e3))

## [0.4.0](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.3.0...v0.4.0) (2026-12-06)

Twenty-six commits, and the largest release so far: the engine was rebuilt around passes and a rule
registry, the CLI and the MCP server arrived, and the dashboard learned to show history.

### ⚠ BREAKING CHANGES

* the project is `repo-doctor`: the Action path, the configuration file (`.repo-doctor.yml`) and the
  rule ids all changed ([#34](https://github.com/Jivaansh-Yadav/repo-doctor/issues/34), [#56](https://github.com/Jivaansh-Yadav/repo-doctor/issues/56))
* a config written for 0.3.0 is not read — the passes (`pr`, `commit`, `scheduled`, `manual`, `local`)
  replaced the old single scan switch ([#34](https://github.com/Jivaansh-Yadav/repo-doctor/issues/34))
* findings carry permanent rule ids from a registry, so saved SARIF and ignore comments keep meaning
  the same rule across versions ([#36](https://github.com/Jivaansh-Yadav/repo-doctor/issues/36))

### Features

* rename to repo-doctor and rebuild the config around passes ([#34](https://github.com/Jivaansh-Yadav/repo-doctor/issues/34)) ([0f6874e](https://github.com/Jivaansh-Yadav/repo-doctor/commit/0f6874e))
* rule framework, RepoView and a registry of permanent rule ids ([#36](https://github.com/Jivaansh-Yadav/repo-doctor/issues/36)) ([2082d9a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/2082d9a))
* one pass end to end — profiles, baseline, inline ignores ([#38](https://github.com/Jivaansh-Yadav/repo-doctor/issues/38)) ([0163abe](https://github.com/Jivaansh-Yadav/repo-doctor/commit/0163abe))
* commit pass on push: attribution, agent detection, critical reporting ([#39](https://github.com/Jivaansh-Yadav/repo-doctor/issues/39)) ([592b139](https://github.com/Jivaansh-Yadav/repo-doctor/commit/592b139))
* the `repo-doctor` CLI, agent output format, `init`, and `pass: auto` for the Action ([#40](https://github.com/Jivaansh-Yadav/repo-doctor/issues/40)) ([f2bb29e](https://github.com/Jivaansh-Yadav/repo-doctor/commit/f2bb29e))
* agent-safety rule pack ([#41](https://github.com/Jivaansh-Yadav/repo-doctor/issues/41)) ([135263b](https://github.com/Jivaansh-Yadav/repo-doctor/commit/135263b))
* test-integrity and verify rule packs ([#42](https://github.com/Jivaansh-Yadav/repo-doctor/issues/42)) ([feae63a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/feae63a))
* scheduled health report, badge and trend ([#43](https://github.com/Jivaansh-Yadav/repo-doctor/issues/43)) ([89ec0fc](https://github.com/Jivaansh-Yadav/repo-doctor/commit/89ec0fc))
* CI/CD and containers rule packs, twelve and eight rules ([6b2e543](https://github.com/Jivaansh-Yadav/repo-doctor/commit/6b2e543))
* repository analytics, prescriptions and portfolio ([#49](https://github.com/Jivaansh-Yadav/repo-doctor/issues/49)) ([253b984](https://github.com/Jivaansh-Yadav/repo-doctor/commit/253b984))
* fold a test panel down to its score ([#53](https://github.com/Jivaansh-Yadav/repo-doctor/issues/53)) ([ee96ad5](https://github.com/Jivaansh-Yadav/repo-doctor/commit/ee96ad5))
* export the analysis as a PDF ([#54](https://github.com/Jivaansh-Yadav/repo-doctor/issues/54)) ([2e316a7](https://github.com/Jivaansh-Yadav/repo-doctor/commit/2e316a7))
* link every scored pass to the pull request or commit it read ([#58](https://github.com/Jivaansh-Yadav/repo-doctor/issues/58)) ([db68d33](https://github.com/Jivaansh-Yadav/repo-doctor/commit/db68d33))
* start the test panels folded, one per rule family ([#59](https://github.com/Jivaansh-Yadav/repo-doctor/issues/59)) ([5cc9c5a](https://github.com/Jivaansh-Yadav/repo-doctor/commit/5cc9c5a))
* show the workflows and the test results behind a scan ([#60](https://github.com/Jivaansh-Yadav/repo-doctor/issues/60)) ([339bf1b](https://github.com/Jivaansh-Yadav/repo-doctor/commit/339bf1b))
* the agent loop — MCP server, agent gauntlet, Supabase pack, and a scan that is quiet ([#61](https://github.com/Jivaansh-Yadav/repo-doctor/issues/61)) ([eddfbee](https://github.com/Jivaansh-Yadav/repo-doctor/commit/eddfbee))
* serve the dashboard from the worker, one deploy for the API and the UI ([#62](https://github.com/Jivaansh-Yadav/repo-doctor/issues/62)) ([25c8b50](https://github.com/Jivaansh-Yadav/repo-doctor/commit/25c8b50))

### Bug Fixes

* finish the repo-doctor rename where a user can still read the old one ([5185247](https://github.com/Jivaansh-Yadav/repo-doctor/commit/5185247))
* stop the scan reporting this repository's own fixtures ([#45](https://github.com/Jivaansh-Yadav/repo-doctor/issues/45)) ([d9e8899](https://github.com/Jivaansh-Yadav/repo-doctor/commit/d9e8899))
* score a review by what it found, and fit the register ([#50](https://github.com/Jivaansh-Yadav/repo-doctor/issues/50)) ([eb82e0c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/eb82e0c))
* fold the pull request number into the pass column ([#51](https://github.com/Jivaansh-Yadav/repo-doctor/issues/51)) ([1353f40](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1353f40))
* separate stacked cards, and stop tables touching the edge ([#52](https://github.com/Jivaansh-Yadav/repo-doctor/issues/52)) ([c174d48](https://github.com/Jivaansh-Yadav/repo-doctor/commit/c174d48))
* balance the two-column pages instead of leaving a void ([#55](https://github.com/Jivaansh-Yadav/repo-doctor/issues/55)) ([c787825](https://github.com/Jivaansh-Yadav/repo-doctor/commit/c787825))

## [0.3.0](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.8...v0.3.0) (2026-12-03)


### Features

* SARIF output for code scanning, and a per-rule switch ([#32](https://github.com/Jivaansh-Yadav/repo-doctor/issues/32)) ([1d1f724](https://github.com/Jivaansh-Yadav/repo-doctor/commit/1d1f7246aa658b95dc994923ed897046567a386d))

## [0.2.8](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.7...v0.2.8) (2026-12-02)


### Documentation

* write the comparison for the agents that open the pull requests ([#30](https://github.com/Jivaansh-Yadav/repo-doctor/issues/30)) ([3ec5b56](https://github.com/Jivaansh-Yadav/repo-doctor/commit/3ec5b56b812ea714c0e43d0beb6a8f5f2685727d))

## [0.2.7](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.6...v0.2.7) (2026-12-02)


### Documentation

* explain how it differs from the tools it overlaps with ([#28](https://github.com/Jivaansh-Yadav/repo-doctor/issues/28)) ([638c5a2](https://github.com/Jivaansh-Yadav/repo-doctor/commit/638c5a2f2dc94ba8c3ca12061c2a6e7d798b1e55))

## [0.2.6](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.5...v0.2.6) (2026-12-02)


### Fixes

* cap the webhook body before it is buffered ([#27](https://github.com/Jivaansh-Yadav/repo-doctor/issues/27)) ([91dd49f](https://github.com/Jivaansh-Yadav/repo-doctor/commit/91dd49f2ebaf46ccdd3d8949ef1a26825a9f3c88))
* harden what the reviewers put on the page and what they ask for ([#26](https://github.com/Jivaansh-Yadav/repo-doctor/issues/26)) ([53e5cd3](https://github.com/Jivaansh-Yadav/repo-doctor/commit/53e5cd3499b648352d020f30739ac06cc257139f))
* move the v1 tag with a maintainer command ([#25](https://github.com/Jivaansh-Yadav/repo-doctor/issues/25)) ([b3d7377](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b3d73770bc0ddf0f31076dae3430c1c7b654aa91))
* trigger the major tag workflow from the Release workflow ([#23](https://github.com/Jivaansh-Yadav/repo-doctor/issues/23)) ([75c38d3](https://github.com/Jivaansh-Yadav/repo-doctor/commit/75c38d3c8a3554502fafb37feeb8584ef24d58c6))

## [0.2.5](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.4...v0.2.5) (2026-12-02)


### Documentation

* correct the severity example, add the App creation step, pin the Action to v1 ([#21](https://github.com/Jivaansh-Yadav/repo-doctor/issues/21)) ([b3a7444](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b3a7444095026aa323e78b0e793f83382c9d64d1))
* record why the profile display name matches the commit identity ([#20](https://github.com/Jivaansh-Yadav/repo-doctor/issues/20)) ([b879e83](https://github.com/Jivaansh-Yadav/repo-doctor/commit/b879e83744b29e238749e5edb96fda30d8abd6bc))

## [0.2.4](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.3...v0.2.4) (2026-12-02)


### Documentation

* link the live wiki and correct the test count ([#16](https://github.com/Jivaansh-Yadav/repo-doctor/issues/16)) ([71e563f](https://github.com/Jivaansh-Yadav/repo-doctor/commit/8b633bbafbe2de94ba00f4f0f9d1975fe29f3efd))

## [0.2.3](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.2...v0.2.3) (2026-12-02)


### Documentation

* add a wiki sync script so docs/ renders twice from one source ([#15](https://github.com/Jivaansh-Yadav/repo-doctor/issues/15)) ([cacb28c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/75e6e679edd4d5bd30230673f1103c1a49fa0287))
* **core:** tighten the summary spacing and document how reviews are retired ([#13](https://github.com/Jivaansh-Yadav/repo-doctor/issues/13)) ([5dc061c](https://github.com/Jivaansh-Yadav/repo-doctor/commit/872324cb13d7f6095aef22d66ab6108d7abc898b))

## [0.2.2](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.1...v0.2.2) (2026-12-02)


### Fixes

* **reviews:** retire the previous review instead of asking GitHub to dismiss it ([#11](https://github.com/Jivaansh-Yadav/repo-doctor/issues/11)) ([cb312a9](https://github.com/Jivaansh-Yadav/repo-doctor/commit/f338b466ddb3bcc9e20c7bac0aaf361cb9676c82))

## [0.2.1](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.2.0...v0.2.1) (2026-12-02)


### Fixes

* **reviews:** stop stacking identical passing reviews on every push ([#9](https://github.com/Jivaansh-Yadav/repo-doctor/issues/9)) ([6de08d6](https://github.com/Jivaansh-Yadav/repo-doctor/commit/cc5a5a29315401acb221bf58b92d63df025715c4))

## [0.2.0](https://github.com/Jivaansh-Yadav/repo-doctor/compare/v0.1.0...v0.2.0) (2026-12-02)


### Features

* PR Doctor — security review for pull request diffs ([35e5606](https://github.com/Jivaansh-Yadav/repo-doctor/commit/46d84572a5751a43086d14177bdfaaebf36a1743))


### Fixes

* **action:** run on node24 and stop promising App-only slash commands ([f98316d](https://github.com/Jivaansh-Yadav/repo-doctor/commit/d7c415eb7c6d0c8122930f2b0b57526ef5bde664))
* **release:** put the version marker where release-please actually looks ([#8](https://github.com/Jivaansh-Yadav/repo-doctor/issues/8)) ([4aa889e](https://github.com/Jivaansh-Yadav/repo-doctor/commit/cca4e4e69487da8ea7d2e0737aede980935591d7))


### Documentation

* add the full documentation set ([#6](https://github.com/Jivaansh-Yadav/repo-doctor/issues/6)) ([b125979](https://github.com/Jivaansh-Yadav/repo-doctor/commit/2ac761750989ff8fe9b6495a0ede1b092b3c0f91))
