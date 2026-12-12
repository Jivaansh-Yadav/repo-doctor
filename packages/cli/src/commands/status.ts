/**
 * `repo-doctor whoami` and `repo-doctor status`: the terminal's half of the dashboard.
 *
 * Both read the same `/api/cli/*` view the site renders, so a number a developer saw in the browser
 * and a number printed here are the same number — which is the entire point of connecting the CLI
 * to the service rather than reimplementing a summary locally.
 */

import { parseArgs, type CommandSpec } from "../args.js";
import { EXIT, type RunContext, type Io } from "../io.js";
import { ApiFailure, apiBase, apiJson, readCredentials } from "../session.js";

const GREEN = "\u001b[32m";
const YELLOW = "\u001b[33m";
const RED = "\u001b[31m";
const RESET = "\u001b[0m";

/** The same bands the dashboard paints: two surfaces, one vocabulary. */
function bandOf(score: number): { label: string; colour: string } {
  if (score >= 90) return { label: "healthy", colour: GREEN };
  if (score >= 70) return { label: "watch", colour: YELLOW };
  if (score >= 50) return { label: "at risk", colour: YELLOW };
  return { label: "critical", colour: RED };
}

function paint(io: Io, score: number | null, text: string): string {
  if (score === null || !io.colour) return text;
  return `${bandOf(score).colour}${text}${RESET}`;
}

export const WHOAMI_SPEC: CommandSpec = {
  name: "whoami",
  summary: "Show the account this machine is connected as.",
  usage: "repo-doctor whoami [--format text|json]",
  values: ["format"],
};

export const STATUS_SPEC: CommandSpec = {
  name: "status",
  summary: "List the repositories the GitHub App watches, with their latest score.",
  usage: "repo-doctor status [--format text|json]",
  values: ["format"],
};

interface Installation {
  id: number;
  account: string;
  type: string;
  repositories: Array<{
    fullName: string;
    isPrivate: boolean;
    score: number | null;
    findings: number | null;
    conclusion: string | null;
    pass: string | null;
    scannedAt: string | null;
  }>;
}

interface WhoAmI {
  login: string;
  avatarUrl: string;
  installations: Array<{ id: number; account: string; type: string }>;
  token: { label: string; createdAt: number } | null;
}

const NOT_SIGNED_IN =
  "repo-doctor: not connected. Run `repo-doctor login` and approve the code in your browser.";

export async function whoamiCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const { flags } = parseArgs(argv, WHOAMI_SPEC);
  const { io } = ctx;
  const json = flags.get("format") === "json";

  const credentials = await readCredentials(io);
  if (credentials === null) {
    if (json) io.out(JSON.stringify({ connected: false }));
    else io.err(NOT_SIGNED_IN);
    return EXIT.degraded;
  }

  let me: WhoAmI;
  try {
    me = await apiJson<WhoAmI>(apiBase(io), "/api/cli/whoami", { token: credentials.token });
  } catch (error) {
    const expired = error instanceof ApiFailure && error.status === 401;
    if (json) io.out(JSON.stringify({ connected: false, reason: expired ? "expired" : "unreachable" }));
    else io.err(expired ? "repo-doctor: the token is no longer valid. Run `repo-doctor login` again." : `repo-doctor: ${(error as Error).message}`);
    return EXIT.degraded;
  }

  if (json) {
    io.out(JSON.stringify({ connected: true, ...me }, null, 2));
    return EXIT.ok;
  }

  io.out(`Connected as ${me.login}`);
  if (me.token !== null) {
    io.out(`  token    ${me.token.label}, created ${new Date(me.token.createdAt).toISOString().slice(0, 10)}`);
  }
  if (me.installations.length === 0) {
    io.out(`  app      no installations yet — install it from ${apiBase(io)}/connect`);
  }
  for (const installation of me.installations) {
    io.out(`  app      installed on ${installation.account} (${installation.type.toLowerCase()})`);
  }
  return EXIT.ok;
}

export async function statusCommand(ctx: RunContext, argv: readonly string[]): Promise<number> {
  const { flags } = parseArgs(argv, STATUS_SPEC);
  const { io } = ctx;
  const json = flags.get("format") === "json";

  const credentials = await readCredentials(io);
  if (credentials === null) {
    if (json) io.out(JSON.stringify({ connected: false }));
    else io.err(NOT_SIGNED_IN);
    return EXIT.degraded;
  }

  let body: { login: string; installations: Installation[] };
  try {
    body = await apiJson<{ login: string; installations: Installation[] }>(apiBase(io), "/api/cli/repos", {
      token: credentials.token,
    });
  } catch (error) {
    const expired = error instanceof ApiFailure && error.status === 401;
    if (json) io.out(JSON.stringify({ connected: false, reason: expired ? "expired" : "unreachable" }));
    else io.err(expired ? "repo-doctor: the token is no longer valid. Run `repo-doctor login` again." : `repo-doctor: ${(error as Error).message}`);
    return EXIT.degraded;
  }

  if (json) {
    io.out(JSON.stringify(body, null, 2));
    return EXIT.ok;
  }

  if (body.installations.length === 0) {
    io.out(`${body.login} has no installations. Install the GitHub App, then run this again.`);
    io.out(`Full reports: ${apiBase(io)}/repositories`);
    return EXIT.ok;
  }

  for (const installation of body.installations) {
    io.out(`${installation.account} — ${installation.repositories.length} repositories`);
    if (installation.repositories.length === 0) {
      io.out("  (none granted: the installation has no repositories selected)");
      continue;
    }
    const width = Math.max(...installation.repositories.map((repository) => repository.fullName.length));
    for (const repository of installation.repositories) {
      const score = repository.score === null ? "  —" : String(repository.score).padStart(3);
      const grade = repository.score === null ? "unscanned" : bandOf(repository.score).label;
      const when = repository.scannedAt === null ? "" : `  ${repository.scannedAt.slice(0, 16).replace("T", " ")}`;
      const findings = repository.findings === null ? "" : ` · ${repository.findings} open`;
      const line = `  ${repository.fullName.padEnd(width)}  ${score}  ${grade}${findings}${when}`;
      io.out(paint(io, repository.score, line));
    }
  }
  io.out("");
  io.out(
    "A repository with no score has not been scanned yet: run `repo-doctor scan --remote <owner/repo>` to scan it here, or open a pull request.",
  );
  io.out(`Full reports: ${apiBase(io)}/repositories`);
  return EXIT.ok;
}
