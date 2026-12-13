/**
 * `repo-doctor scan --remote [owner/repo]` — ask the Worker to scan the repository, not this laptop.
 *
 * The local `scan` answers about a checkout; this answers about the repository as the service sees
 * it, stored where the dashboard and every other machine read it. That is the difference between a
 * private answer and a shared one: a developer who has just installed the App can fill in the
 * dashboard without pushing a commit to trigger anything.
 *
 * The command waits for the stored score rather than reporting "queued": a person who typed this
 * wants to know the number, and the number is what the dashboard will show.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EXIT, type Io } from "../io.js";
import { ApiFailure, apiBase, apiJson, readCredentials, reportUrlFor } from "../session.js";

const run = promisify(execFile);

const POLL_ATTEMPTS = 40;
const POLL_MS = 3000;

const GREEN = "\u001b[32m";
const YELLOW = "\u001b[33m";
const RED = "\u001b[31m";
const RESET = "\u001b[0m";

function paint(io: Io, score: number | null, text: string): string {
  if (score === null || !io.colour) return text;
  const colour = score >= 90 ? GREEN : score >= 70 ? YELLOW : RED;
  return `${colour}${text}${RESET}`;
}

interface Listed {
  fullName: string;
  isPrivate: boolean;
  score: number | null;
  findings: number | null;
  conclusion: string | null;
  scannedAt: string | null;
  runUrl?: string;
}

/** The repository this checkout came from, so `--remote` alone works inside a clone. */
export async function remoteFromGit(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await run("git", ["remote", "get-url", "origin"], { cwd });
    const cleaned = stdout
      .trim()
      .replace(/^git@github\.com:/i, "")
      .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "");
    return /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/.test(cleaned) ? cleaned : null;
  } catch {
    return null;
  }
}

interface Latest extends Listed {
  pass: string | null;
  /** Why the last scan produced nothing, or why it covered only part of the tree. */
  scanStatus: { state: "failed" | "partial"; message: string; at: string; runUrl?: string } | null;
}

/** One repository, through the endpoint the dashboard polls: two keys, and the scan's own record. */
async function latestOf(io: Io, token: string, fullName: string): Promise<Latest | null> {
  const [owner, repo] = fullName.split("/");
  if (owner === undefined || repo === undefined) return null;
  try {
    return await apiJson<Latest>(
      apiBase(io),
      `/api/me/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/latest`,
      { token },
    );
  } catch {
    return null;
  }
}

export async function remoteScan(
  io: Io,
  cwd: string,
  target: string | undefined,
  format: string,
): Promise<number> {
  const json = format === "json";
  const credentials = await readCredentials(io);
  if (credentials === null) {
    if (json) io.out(JSON.stringify({ scanned: false, reason: "not-connected" }));
    else io.err("repo-doctor: not connected. Run `repo-doctor login`, then `repo-doctor scan --remote`.");
    return EXIT.degraded;
  }

  const fullName = target ?? (await remoteFromGit(cwd));
  if (fullName === null) {
    if (json) io.out(JSON.stringify({ scanned: false, reason: "no-target" }));
    else io.err("repo-doctor: name the repository (`repo-doctor scan --remote owner/repo`), or run this inside a clone.");
    return EXIT.usage;
  }

  const [owner, repo] = fullName.split("/");
  if (owner === undefined || repo === undefined) {
    if (json) io.out(JSON.stringify({ scanned: false, reason: "no-target" }));
    else io.err("repo-doctor: expected `owner/repo`, for example `repo-doctor scan --remote acme/api`.");
    return EXIT.usage;
  }

  /*
   * The baseline for "did anything happen": read before the request, not after it. A pass that
   * finishes inside the request would otherwise become the state we started from, and the command
   * would sit through the whole poll window waiting for a change that had already happened.
   */
  const askedAt = Date.now();
  const previous = await latestOf(io, credentials.token, fullName);
  const before = previous?.scannedAt ?? null;

  if (!json) io.out(`Asking ${apiBase(io)} to scan ${fullName}…`);

  let accepted: { queued?: boolean; branch?: string; scannedAt?: string; score?: number };
  try {
    accepted = await apiJson<{ queued?: boolean; branch?: string; scannedAt?: string; score?: number }>(
      apiBase(io),
      `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/scan`,
      { method: "POST", token: credentials.token },
    );
  } catch (error) {
    const status = error instanceof ApiFailure ? error.status : 0;
    const reason =
      status === 401
        ? "the token is no longer valid — run `repo-doctor login` again"
        : status === 404
          ? `the App is not installed on ${fullName}`
          : status === 429
            ? "too many scans this minute — try again shortly"
            : (error as Error).message;
    if (json) io.out(JSON.stringify({ scanned: false, repo: fullName, reason }));
    else io.err(`repo-doctor: ${reason}`);
    return status === 404 ? EXIT.usage : EXIT.degraded;
  }

  if (!json && accepted.queued === false) {
    io.out("Already scanned in the last couple of minutes; reading the stored result.");
  }

  /*
   * Wait for *this* scan, not for "there is a score".
   *
   * The previous loop stopped the moment the repository had any score at all, so on a repository
   * that had ever been scanned `scan --remote` printed the old number and finished before the new
   * pass had run — the flag looked like a no-op. The poll therefore remembers `scannedAt` before the
   * request and waits for it to move, and it treats a recorded failure as an answer: waiting twenty
   * rounds for a job that has already died is exactly how a broken scan looked like a slow one.
   */
  // A deduplicated request: the service reused the pass it stored moments ago, so the row read
  // before the request is already the answer. Waiting for it to change would be waiting for nothing.
  const reused = accepted.queued === false && previous !== null;

  let latest: Latest | null = previous;
  let failure: string | null = null;
  for (let attempt = 0; !reused && attempt < POLL_ATTEMPTS; attempt += 1) {
    latest = await latestOf(io, credentials.token, fullName);
    const status = latest?.scanStatus ?? null;
    const fresh = status !== null && Date.parse(status.at) >= askedAt - 2_000;
    if (fresh && status.state === "failed") {
      failure = status.message;
      break;
    }
    if (latest !== null && latest.scannedAt !== null && latest.scannedAt !== before) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }

  const stored = latest;
  const scored = failure === null && stored !== null && stored.score !== null;
  const partial = stored?.scanStatus?.state === "partial";

  if (json) {
    io.out(
      JSON.stringify(
        {
          scanned: scored,
          repo: fullName,
          branch: accepted.branch ?? null,
          reportUrl: reportUrlFor(apiBase(io), owner, repo),
          ...(failure === null ? {} : { reason: failure }),
          ...(latest ?? {}),
        },
        null,
        2,
      ),
    );
    return scored ? EXIT.ok : EXIT.degraded;
  }

  if (failure !== null) {
    io.err(`repo-doctor: the scan of ${fullName} failed: ${failure}`);
    if (stored?.scanStatus?.runUrl) io.err(`  Scan log: ${stored.scanStatus.runUrl}`);
    io.err("  The dashboard shows the same message, and the scan can be retried.");
    return EXIT.degraded;
  }

  if (!scored) {
    io.err(`repo-doctor: ${fullName} was queued but no new score appeared yet. Check repo-doctor status in a minute.`);
    return EXIT.degraded;
  }

  const findings = stored?.findings === null || stored?.findings === undefined ? "" : ` · ${stored.findings} open`;
  io.out(`${paint(io, stored?.score ?? null, String(stored?.score ?? "—"))}  ${fullName}${findings}`);
  io.out(
    stored?.conclusion === "failure"
      ? "  The pass would block a merge at this threshold."
      : "  No blocking findings.",
  );
  if (partial) {
    io.out(`  Partial scan: ${stored?.scanStatus?.message ?? "part of the tree was not read."}`);
  }
  io.out(`  Full report: ${reportUrlFor(apiBase(io), owner, repo)}`);
  if (stored?.runUrl) io.out(`  Scan log: ${stored.runUrl}`);
  return EXIT.ok;
}
