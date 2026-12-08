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
import { ApiFailure, apiBase, apiJson, readCredentials } from "../session.js";

const run = promisify(execFile);

const POLL_ATTEMPTS = 20;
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

async function scoreOf(io: Io, token: string, fullName: string): Promise<Listed | null> {
  const body = await apiJson<{ installations: Array<{ repositories: Listed[] }> }>(apiBase(io), "/api/cli/repos", {
    token,
  });
  const repositories = body.installations.flatMap((installation) => installation.repositories);
  const wanted = fullName.toLowerCase();
  return repositories.find((repository) => repository.fullName.toLowerCase() === wanted) ?? null;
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

  // Wait for the stored score. A queued job is not an answer, and the row is what the dashboard
  // shows. Read first, sleep after: a repository scanned moments ago answers in one round trip.
  let latest: Listed | null = null;
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt += 1) {
    try {
      latest = await scoreOf(io, credentials.token, fullName);
    } catch {
      latest = null;
    }
    if (latest !== null && latest.score !== null) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }

  if (json) {
    io.out(
      JSON.stringify(
        {
          scanned: latest?.score !== null && latest !== null,
          repo: fullName,
          branch: accepted.branch ?? null,
          ...(latest ?? {}),
        },
        null,
        2,
      ),
    );
    return latest?.score === null || latest === null ? EXIT.degraded : EXIT.ok;
  }

  if (latest === null || latest.score === null) {
    io.err(`repo-doctor: ${fullName} was queued but no score appeared yet. Check \`repo-doctor status\` in a minute.`);
    return EXIT.degraded;
  }

  const findings = latest.findings === null ? "" : ` · ${latest.findings} open`;
  io.out(`${paint(io, latest.score, String(latest.score))}  ${fullName}${findings}`);
  io.out(latest.conclusion === "failure" ? "  The pass would block a merge at this threshold." : "  No blocking findings.");
  return EXIT.ok;
}
