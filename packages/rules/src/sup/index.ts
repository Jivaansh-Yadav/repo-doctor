/**
 * The supply-chain pack: what a manifest change asks the next install to run.
 *
 * `dependencies/single-maintainer` (DEP-001) is about the package you depend on; these four are about
 * the way it arrives. An install script executes on the developer's machine and in CI before anything
 * else runs, a git URL follows a branch rather than a published tarball, a wildcard range resolves to
 * whatever was published this morning, and a CI step that runs an install command reinstalls a tree
 * nobody reviewed. Each is one line in a diff, and none of them needs the registry to see it.
 *
 * A fifth rule lived here — "manifest changed, lockfile not in the diff" — and was removed: it fired
 * on any touch of a manifest, and the harm it described (a tree resolved differently on every machine)
 * surfaces immediately as a failing `--frozen-lockfile` install, so the noise bought nothing.
 */

import type { Rule, RuleContext, Severity } from "@repo-doctor/core";
import { baseName, isFixture, isTest } from "../files.js";
import { lineRule, scanAddedLines, type LineHit, type LinePattern } from "../lines.js";

interface SupRuleSpec {
  id: string;
  slug: string;
  title: string;
  severity: Severity;
  catches: string;
  fix: string;
  why: string;
}

/** `package.json` is a data file to the rest of the tool, and the whole subject here. */
function isManifest(path: string): boolean {
  return baseName(path) === "package.json" && !isTest(path) && !isFixture(path);
}

function isWorkflow(path: string): boolean {
  return /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
}

const PATTERNS: readonly LinePattern[] = [
  {
    id: "SUP-002",
    re: /"([@\w./-]+)"\s*:\s*"(?:git\+[^"]*|github:[^"]*|gitlab:[^"]*|bitbucket:[^"]*|git:\/\/[^"]*|https?:\/\/[^"]*\.(?:tgz|tar\.gz)|file:[^"]*)"/,
  },
  {
    id: "SUP-003",
    re: /"([@\w./-]+)"\s*:\s*"(?:\*|latest|x)"\s*,?\s*$/,
  },
];

function supRule(spec: SupRuleSpec, scan: (ctx: RuleContext) => Promise<LineHit[]>): Rule {
  return lineRule({ ...spec, category: "dependencies" }, scan);
}

function packageHits(ctx: RuleContext): Promise<LineHit[]> {
  return scanAddedLines(ctx, {
    key: "supply-chain-package",
    patterns: PATTERNS,
    keep: isManifest,
  });
}

const INSTALL_SCRIPT: SupRuleSpec = {
  id: "SUP-001",
  slug: "dependencies/install-script",
  title: "Dependency lifecycle script added",
  severity: "high",
  catches: "An `install`, `preinstall` or `postinstall` script in the project's own `package.json`",
  fix: "Move the work into an explicit build task and run it from CI, so installing the project does not execute code",
  why: "The script runs on every machine and in every CI job that installs the project, which is the exact mechanism a compromised dependency uses to persist.",
};

const NON_REGISTRY_SOURCE: SupRuleSpec = {
  id: "SUP-002",
  slug: "dependencies/non-registry-source",
  title: "Dependency pinned to a moving source",
  severity: "medium",
  catches: "A dependency resolved from a git repository, a tarball URL or a local path",
  fix: "Publish the package to a registry, or pin the reference to a commit SHA so the same install resolves the same code",
  why: "A branch moves and a tarball URL is whatever the server answers with; neither is covered by the registry's provenance or by the lockfile's integrity hash.",
};

const WILDCARD_RANGE: SupRuleSpec = {
  id: "SUP-003",
  slug: "dependencies/wildcard-range",
  title: "Dependency accepts any version",
  severity: "medium",
  catches: 'A dependency range of `*`, `x` or `latest`',
  fix: "Pin a minimum version (`^2.4.0`) so the resolver has something to compare against and an update is a reviewed change",
  why: "An unbounded range installs whatever was published most recently, including the version someone pushed by accident or took over the package to publish.",
};

const INSTALL_UNLOCKED: SupRuleSpec = {
  id: "SUP-004",
  slug: "dependencies/install-without-lockfile",
  title: "CI installs without the lockfile",
  severity: "low",
  catches: "An `npm install` or `yarn` step in a workflow that does not use the frozen lockfile",
  fix: "Use `npm ci` (or `yarn --frozen-lockfile`, `pnpm install --frozen-lockfile`) in CI so the lockfile is authoritative",
  why: "The install command that updates the lockfile is also the one that ignores it, so CI can run a dependency tree nobody reviewed.",
};

function hitsFor(ctx: RuleContext, id: string): Promise<LineHit[]> {
  return scanAddedLines(ctx, {
    key: `supply-chain-${id}`,
    patterns: [
      {
        id,
        re:
          id === "SUP-004"
            ? /^\s*(?:-\s*)?(?:run:\s*)?(?:npm\s+(?:install|i)\b|yarn(?:\s+install)?\b)(?!.*(?:--frozen-lockfile|--immutable|\s-g\b|\s--global\b))/
            : /^(\s*"(?:pre|post)?install"\s*:)/,
      },
    ],
    keep: id === "SUP-004" ? isWorkflow : isManifest,
  });
}

export const SUP_RULES: readonly Rule[] = [
  supRule(INSTALL_SCRIPT, (ctx) => hitsFor(ctx, INSTALL_SCRIPT.id)),
  supRule(NON_REGISTRY_SOURCE, packageHits),
  supRule(WILDCARD_RANGE, packageHits),
  supRule(INSTALL_UNLOCKED, (ctx) => hitsFor(ctx, INSTALL_UNLOCKED.id)),
];
