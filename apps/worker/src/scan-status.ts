/**
 * What happened to the last on-demand scan of a repository.
 *
 * A scan is a button: somebody presses it, the Worker queues the job, and until this module existed
 * the only outcomes a person could observe were "a score appeared" or "nothing happened, forever".
 * A repository the App cannot read, a GitHub outage, a tree bigger than the invocation's subrequest
 * budget — all of them looked identical to a slow scan, and the dashboard kept polling a key that
 * would never change.
 *
 * So the outcome is written down where the reader already looks: one small record per repository, in
 * the cache namespace next to the rate limits, readable by the `/latest` endpoint that the dashboard
 * and the CLI both poll. It expires on its own, and a clean scan clears it.
 */

import type { Env } from "./env.js";

/** Long enough to outlive a person's attention span, short enough not to become permanent. */
const TTL_SECONDS = 86_400;
const MAX_MESSAGE = 300;

export interface ScanStatus {
  /**
   * `failed`: no score was produced. `partial`: a score was produced, but the pass covered only part
   * of the tree, so the number is a floor rather than a fact.
   */
  state: "failed" | "partial";
  message: string;
  at: string;
  /** Queue attempts so far; 0 for a partial scan, which succeeded on its first try. */
  attempts: number;
  /** GitHub Actions run URL carrying the scan log, when the scan ran in Actions. */
  runUrl?: string;
}

export function scanStatusKey(repositoryId: number): string {
  return `scanstatus:${repositoryId}`;
}

async function write(
  env: Env,
  repositoryId: number,
  state: ScanStatus["state"],
  message: string,
  attempts: number,
  runUrl?: string,
): Promise<void> {
  const record: ScanStatus = {
    state,
    message: message.slice(0, MAX_MESSAGE),
    at: new Date().toISOString(),
    attempts,
    ...(runUrl === undefined ? {} : { runUrl }),
  };
  await env.DEDUPE.put(scanStatusKey(repositoryId), JSON.stringify(record), {
    expirationTtl: TTL_SECONDS,
  });
}

export async function recordScanFailure(
  env: Env,
  repositoryId: number,
  message: string,
  attempts: number,
  runUrl?: string,
): Promise<void> {
  await write(env, repositoryId, "failed", message, attempts, runUrl);
}

export async function recordPartialScan(
  env: Env,
  repositoryId: number,
  message: string,
  runUrl?: string,
): Promise<void> {
  await write(env, repositoryId, "partial", message, 0, runUrl);
}

/** Best-effort: a failure to delete must never fail the scan that just succeeded. */
export async function clearScanStatus(env: Env, repositoryId: number): Promise<void> {
  await env.DEDUPE.delete(scanStatusKey(repositoryId)).catch(() => undefined);
}

export async function readScanStatus(env: Env, repositoryId: number): Promise<ScanStatus | null> {
  const raw = await env.DEDUPE.get(scanStatusKey(repositoryId)).catch(() => null);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ScanStatus>;
    if (typeof parsed.message !== "string" || typeof parsed.at !== "string") return null;
    const state = parsed.state === "partial" ? "partial" : "failed";
    return {
      state,
      message: parsed.message,
      at: parsed.at,
      attempts: typeof parsed.attempts === "number" ? parsed.attempts : 0,
      ...(typeof parsed.runUrl === "string" ? { runUrl: parsed.runUrl } : {}),
    };
  } catch {
    return null;
  }
}
