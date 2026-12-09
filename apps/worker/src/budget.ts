/**
 * How one scan spends a Worker's subrequest allowance.
 *
 * A Worker gets 50 subrequests per invocation on the free plan and 1,000 on the paid one, and the
 * allowance is not per-rule: an on-demand scan that reads files *and* asks OSV about fifty packages
 * *and* resolves fifty packages on the registry can spend it twice over. What happens then is not a
 * bad report but no report: the runtime throws `Too many subrequests`, the queue sees a failed
 * delivery, retries it, fails again, and after three attempts stops delivering — a scan that stays
 * "queued" forever. That was the stall this module exists to prevent.
 *
 * So the allowance is decided once, for the whole invocation, and divided before the work starts:
 *
 *   • file reads, which every content rule needs;
 *   • external lookups (OSV, npm registry), one request per package, shared by every rule;
 *   • a reserve for the pass's own requests — installation token, ref, tree, config, baseline.
 *
 * A lookup that runs out does not fail the pass: it throws, the rule that asked records "dependency
 * check unavailable", and the score still covers everything else. A score that says which part of
 * the repository it did not see is honest; a scan that never comes back is not.
 */

import type { OsvClient, OsvQuery, RegistryClient } from "@repo-doctor/core";

/** Subrequests this scan may spend, and how they are divided. */
export interface ScanBudget {
  /** What the deployment allows in total. */
  total: number;
  /** Files the pass may read. */
  reads: number;
  /** External lookups (OSV, registry) the pass may make, for all rules together. */
  lookups: number;
  /** Counts one lookup, or throws once the allowance is gone. */
  spendLookup(what: string): void;
}

/** What the free plan allows. */
export const FREE_PLAN_SUBREQUESTS = 50;

/**
 * What a pass spends before any rule runs: the installation token, the ref, the tree, the config
 * and the baseline, plus headroom for an error path that still has to log. Subtracting it is what
 * stops "reads + lookups" from adding up to more than the invocation has.
 */
const RESERVE = 8;

/**
 * The default, in subrequests. 32 of the free plan's 50: measured scans of this repository and of a
 * smaller static site spend close to their allowance once the pass's own requests are counted, so
 * the default keeps a wide margin rather than aiming at the ceiling.
 */
const DEFAULT_TOTAL = 32;

/** Ceiling, whatever the variable says. Past this a scan is not a scan, it is a clone. */
const MAX_TOTAL = 950;

/** Never so small that the division is empty. */
const MIN_READS = 4;
const MIN_LOOKUPS = 2;

/**
 * The budget for one scan. Parsed here so the queue, the view and the tests agree, and clamped so a
 * typo in a variable cannot turn a scan into a full clone — or into a budget of zero.
 */
export function scanBudgetFrom(value: string | undefined): ScanBudget {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value.trim(), 10);
  const total = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, MAX_TOTAL) : DEFAULT_TOTAL;
  const usable = Math.max(MIN_READS + MIN_LOOKUPS, total - RESERVE);
  const reads = Math.max(MIN_READS, Math.floor(usable / 2));
  const lookups = Math.max(MIN_LOOKUPS, usable - reads);

  let spent = 0;
  return {
    total,
    reads,
    lookups,
    spendLookup(what: string): void {
      if (spent >= lookups) {
        throw new SubrequestBudgetSpent(what, spent);
      }
      spent += 1;
    },
  };
}

/** Thrown when a rule asks for one lookup too many. Callers turn it into a note, not a failure. */
export class SubrequestBudgetSpent extends Error {
  constructor(what: string, allowed: number) {
    super(
      `${what} stopped after ${allowed} requests: this deployment has run out of subrequests for one scan. ` +
        "A Worker gets 50 per invocation on the free plan. Raise SCAN_SUBREQUEST_BUDGET on a paid plan, " +
        "or run a full scan locally.",
    );
    this.name = "SubrequestBudgetSpent";
  }
}

/** An OSV client that stops asking once the scan's lookup allowance is spent. */
export function meteredOsv(client: OsvClient, budget: ScanBudget): OsvClient {
  return {
    query: async (pkg: OsvQuery) => {
      budget.spendLookup("the dependency check");
      return client.query(pkg);
    },
  };
}

/** The same for the registry: its packages are lookups too, and come out of the same allowance. */
export function meteredRegistry(client: RegistryClient, budget: ScanBudget): RegistryClient {
  return {
    getPackage: async (name: string) => {
      budget.spendLookup("the package registry check");
      return client.getPackage(name);
    },
  };
}
