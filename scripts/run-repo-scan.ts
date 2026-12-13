/**
 * GitHub Actions scan runner for `repo-doctor`.
 *
 * Modes:
 *   --discover   Lists every GitHub App installation and all accessible repositories, writing a
 *                matrix JSON array to `$GITHUB_OUTPUT` for the scheduled fleet scan.
 *   (default)    Clones one target repository shallowly with an installation token, runs the full
 *                deterministic rule suite (with `allowExec: false`), updates the Repo Health Report
 *                issue, writes structured JSON + Markdown scan logs for GitHub Actions storage,
 *                and posts metadata-only results back to the Worker (`POST /api/ingest/scan`).
 */

import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  HEALTH_MARKER,
  countBySeverity,
  createLlmClient,
  createOsvClient,
  createRegistryClient,
  loadConfig,
  parseBaselineOrNull,
  parseHealthSnapshot,
  renderHealthReport,
  runPass,
  snapshotOf,
  type Finding,
  type RuleClients,
} from "../packages/core/src/index.js";
import {
  ISSUE_LABEL,
  createIssue,
  createOctokitClient,
  getAppOctokit,
  getInstallationOctokit,
  getInstallationToken,
  updateIssue,
  withRetry,
  type GhClient,
} from "../packages/github/src/index.js";
import { fsView, scanFiles } from "../packages/node/src/index.js";
import { RULES } from "../packages/rules/src/index.js";
import {
  buildCompletedIngestPayload,
  buildCompletedLog,
  buildFailedIngestPayload,
  buildFailedLog,
  buildReportUrl,
  gitAuthHeader,
  isSafeSegment,
  parseScanEnv,
  redactSecrets,
  renderStepSummary,
  sanitizeArtifactName,
  type ScanLogRecord,
} from "./scan-runner-lib.js";

const execFileAsync = promisify(execFile);

interface DiscoveredTarget {
  owner: string;
  repo: string;
  repository_id: number;
  installation_id: number;
  is_private: boolean;
}

function maskSecret(value: string | null | undefined): void {
  if (value && value.length > 0) {
    console.log(`::add-mask::${value}`);
  }
}

async function setOutput(name: string, value: string): Promise<void> {
  const path = process.env.GITHUB_OUTPUT;
  if (!path) return;
  const singleLine = value.replace(/[\r\n]+/g, " ");
  await appendFile(path, `${name}=${singleLine}\n`, "utf8");
}

async function appendSummary(markdown: string): Promise<void> {
  const path = process.env.GITHUB_STEP_SUMMARY;
  if (!path) return;
  await appendFile(path, `${markdown}\n`, "utf8");
}

async function discoverFleet(): Promise<void> {
  const appId = (process.env.GITHUB_APP_ID ?? "").trim();
  const privateKey = (process.env.GITHUB_PRIVATE_KEY ?? "").trim();
  if (!appId || !privateKey) {
    throw new Error("GITHUB_APP_ID and GITHUB_PRIVATE_KEY are required for fleet discovery");
  }

  const appSetup = { appId, privateKey };
  const appOctokit = await getAppOctokit(appSetup);
  const targets: DiscoveredTarget[] = [];
  const seen = new Set<string>();

  for (let page = 1; page <= 20; page += 1) {
    const response = await appOctokit.request("GET /app/installations", {
      per_page: 100,
      page,
    });
    const installations = response.data as Array<{ id?: number; suspended_at?: string | null }>;
    if (!Array.isArray(installations) || installations.length === 0) break;

    for (const installation of installations) {
      if (typeof installation.id !== "number" || installation.suspended_at) continue;

      try {
        const instOctokit = await getInstallationOctokit(appSetup, installation.id);
        for (let repoPage = 1; repoPage <= 20; repoPage += 1) {
          const repoRes = await instOctokit.request("GET /installation/repositories", {
            per_page: 100,
            page: repoPage,
          });
          const repos = (repoRes.data as {
            repositories?: Array<{
              id?: number;
              name?: string;
              owner?: { login?: string };
              private?: boolean;
              archived?: boolean;
              disabled?: boolean;
            }>;
          }).repositories;

          if (!Array.isArray(repos) || repos.length === 0) break;

          for (const repo of repos) {
            if (repo.archived || repo.disabled) continue;
            const owner = repo.owner?.login ?? "";
            const name = repo.name ?? "";
            if (!isSafeSegment(owner) || !isSafeSegment(name) || typeof repo.id !== "number") {
              continue;
            }
            const key = `${owner}/${name}`.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            targets.push({
              owner,
              repo: name,
              repository_id: repo.id,
              installation_id: installation.id,
              is_private: repo.private === true,
            });
          }

          if (repos.length < 100) break;
        }
      } catch (error) {
        console.warn(
          `[discover] skipping installation ${installation.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (installations.length < 100) break;
  }

  console.log(`[discover] found ${targets.length} active repository target(s) across installations`);
  for (const target of targets) {
    console.log(
      `  - ${target.owner}/${target.repo} (id=${target.repository_id}, installation=${target.installation_id}, private=${target.is_private})`,
    );
  }

  await setOutput("targets", JSON.stringify(targets));
  await setOutput("count", String(targets.length));

  const summary = [
    `## Repo Doctor fleet discovery`,
    "",
    `Discovered **${targets.length}** active repository target(s) to scan.`,
    "",
    ...targets.map((t) => `- \`${t.owner}/${t.repo}\` (${t.is_private ? "private" : "public"})`),
    "",
  ].join("\n");
  await appendSummary(summary);
}

async function publishTargetHealthIssue(
  client: GhClient,
  input: {
    owner: string;
    repo: string;
    sha: string;
    score: number;
    conclusion: "success" | "failure" | "neutral";
    findings: readonly Finding[];
    notes: readonly string[];
    openIssue: boolean;
    reportUrl: string | null;
    runUrl: string | null;
  },
): Promise<string | null> {
  if (!input.openIssue) return null;

  try {
    const response = await client.request<unknown>("GET /repos/{owner}/{repo}/issues", {
      owner: input.owner,
      repo: input.repo,
      labels: ISSUE_LABEL,
      state: "open",
      per_page: 100,
    });
    if (response.status !== 200 || !Array.isArray(response.data)) {
      return `The health report issue could not be read (HTTP ${response.status}).`;
    }

    const issues: Array<{ number: number; body: string }> = [];
    for (const entry of response.data) {
      if (typeof entry !== "object" || entry === null) continue;
      const rec = entry as Record<string, unknown>;
      if (rec.pull_request !== undefined) continue;
      if (typeof rec.number !== "number" || typeof rec.body !== "string") continue;
      if (!rec.body.includes(HEALTH_MARKER)) continue;
      issues.push({ number: rec.number, body: rec.body });
    }
    issues.sort((a, b) => a.number - b.number);

    const [existing, ...duplicates] = issues;
    for (const dup of duplicates) {
      await updateIssue(client, {
        owner: input.owner,
        repo: input.repo,
        issueNumber: dup.number,
        state: "closed",
      });
    }

    const clean = input.findings.length === 0 && input.score >= 100;
    if (clean && existing === undefined) return null;

    const previous = existing === undefined ? null : parseHealthSnapshot(existing.body);
    const report = renderHealthReport({
      snapshot: snapshotOf({
        score: input.score,
        conclusion: input.conclusion,
        findings: input.findings,
        headSha: input.sha,
        at: new Date(),
      }),
      findings: input.findings,
      previous,
      notes: input.notes,
      source: "the repo-doctor GitHub Actions scan runner",
      ...(input.reportUrl === null ? {} : { reportUrl: input.reportUrl }),
      ...(input.runUrl === null ? {} : { runUrl: input.runUrl }),
    });

    if (existing === undefined) {
      await createIssue(client, {
        owner: input.owner,
        repo: input.repo,
        title: report.title,
        body: report.body,
        labels: [ISSUE_LABEL],
      });
      console.log(`[health-issue] opened report on ${input.owner}/${input.repo}`);
      return null;
    }

    await updateIssue(client, {
      owner: input.owner,
      repo: input.repo,
      issueNumber: existing.number,
      title: report.title,
      body: report.body,
      ...(clean ? { state: "closed" as const } : {}),
    });
    console.log(
      `[health-issue] ${clean ? "resolved" : "updated"} #${existing.number} on ${input.owner}/${input.repo}`,
    );
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[health-issue] skipped on ${input.owner}/${input.repo}: ${message}`);
    return `The health report issue could not be updated: ${message}`;
  }
}

async function postIngest(
  ingestUrl: string | null,
  ingestSecret: string | null,
  payload: unknown,
): Promise<void> {
  if (!ingestUrl || !ingestSecret) {
    console.log("[ingest] SCAN_INGEST_URL or INGEST_SECRET not configured; skipping Worker ingest");
    return;
  }

  const response = await fetch(`${ingestUrl}/api/ingest/scan`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${ingestSecret}`,
      "content-type": "application/json",
      "user-agent": "repo-doctor-actions-runner",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    throw new Error(`Worker ingest failed (HTTP ${response.status}): ${detail}`);
  }

  console.log(`[ingest] posted scan result to ${ingestUrl}/api/ingest/scan`);
}

async function writeLogFiles(logDir: string, record: ScanLogRecord): Promise<void> {
  await mkdir(logDir, { recursive: true });
  await writeFile(join(logDir, "scan-log.json"), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  await writeFile(join(logDir, "summary.md"), renderStepSummary(record), "utf8");
}

async function runSingleScan(): Promise<void> {
  const startedAt = Date.now();
  const cfg = parseScanEnv(process.env);
  maskSecret(cfg.ingestSecret);
  maskSecret(cfg.llmApiKey);

  await setOutput("artifact_name", sanitizeArtifactName(cfg.owner, cfg.repo));

  const appSetup = { appId: cfg.appId, privateKey: cfg.privateKey };
  const secretsToRedact: Array<string | null> = [cfg.ingestSecret, cfg.llmApiKey];
  let cloneDir: string | null = null;
  let repositoryId = cfg.repositoryId;
  let canonicalOwner = cfg.owner;
  let canonicalRepo = cfg.repo;
  let isPrivate = false;

  try {
    const token = await getInstallationToken(appSetup, cfg.installationId);
    maskSecret(token);
    secretsToRedact.push(token);

    const octokit = await getInstallationOctokit(appSetup, cfg.installationId);
    const client = withRetry(createOctokitClient(octokit));

    const repoResponse = await client.request<{
      id?: number;
      name?: string;
      owner?: { login?: string };
      private?: boolean;
      default_branch?: string;
    }>("GET /repos/{owner}/{repo}", { owner: cfg.owner, repo: cfg.repo });

    if (repoResponse.status !== 200 || typeof repoResponse.data?.id !== "number") {
      throw new Error(`Could not read repository metadata (HTTP ${repoResponse.status})`);
    }

    repositoryId = repoResponse.data.id;
    canonicalOwner = repoResponse.data.owner?.login ?? cfg.owner;
    canonicalRepo = repoResponse.data.name ?? cfg.repo;
    isPrivate = repoResponse.data.private === true;
    const defaultBranch = repoResponse.data.default_branch ?? "main";

    const commitResponse = await client.request<{ sha?: string }>(
      "GET /repos/{owner}/{repo}/commits/{ref}",
      { owner: canonicalOwner, repo: canonicalRepo, ref: defaultBranch },
    );
    if (commitResponse.status !== 200 || typeof commitResponse.data?.sha !== "string") {
      throw new Error(
        `Could not resolve head commit on branch "${defaultBranch}" (HTTP ${commitResponse.status})`,
      );
    }
    const commitSha = commitResponse.data.sha;

    console.log(
      `[scan] cloning ${canonicalOwner}/${canonicalRepo}@${defaultBranch} (${commitSha.slice(0, 7)})`,
    );

    cloneDir = await mkdtemp(join(tmpdir(), "repo-doctor-scan-"));
    await execFileAsync(
      "git",
      [
        "-c",
        `http.https://github.com/.extraheader=${gitAuthHeader(token)}`,
        "clone",
        "--depth",
        "1",
        "--single-branch",
        "--branch",
        defaultBranch,
        `https://github.com/${canonicalOwner}/${canonicalRepo}.git`,
        cloneDir,
      ],
      {
        timeout: 120_000,
        maxBuffer: 10 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
    );

    const readInRepo = async (relPath: string): Promise<string | null> => {
      try {
        return await readFile(join(cloneDir!, relPath), "utf8");
      } catch {
        return null;
      }
    };

    const parsedConfig = await loadConfig(readInRepo);
    const baseline = parseBaselineOrNull(await readInRepo(parsedConfig.config.baseline));

    const files = await scanFiles(cloneDir, { includeUntracked: false });
    // Never execute untrusted target repository code inside the shared scan runner.
    const view = await fsView({ root: cloneDir, files, allowExec: false });

    console.log(`[scan] scanning ${files.length} file(s) with ${RULES.length} rules`);

    const clients: RuleClients = {
      osv: createOsvClient({ timeoutMs: 10_000 }),
      registry: createRegistryClient({ timeoutMs: 10_000 }),
      ...(cfg.llmApiKey
        ? {
            llm: createLlmClient({
              apiKey: cfg.llmApiKey,
              model: cfg.llmModel,
              ...(cfg.llmBaseUrl ? { baseUrl: cfg.llmBaseUrl } : {}),
            }),
          }
        : {}),
    };

    const result = await runPass({
      pass: cfg.pass,
      view: view.view,
      config: parsedConfig.config,
      rules: RULES,
      clients,
      baseline,
    });

    const notes = [...parsedConfig.warnings, ...view.notes, ...result.notes];
    const reportUrl = buildReportUrl(cfg.dashboardOrigin, canonicalOwner, canonicalRepo);

    const healthNote = await publishTargetHealthIssue(client, {
      owner: canonicalOwner,
      repo: canonicalRepo,
      sha: commitSha,
      score: result.score,
      conclusion: result.conclusion,
      findings: result.fresh,
      notes,
      openIssue: parsedConfig.config.passes.scheduled.openIssue,
      reportUrl,
      runUrl: cfg.runUrl,
    });
    if (healthNote !== null) notes.push(healthNote);

    const counts = countBySeverity(result.fresh);
    const durationMs = Date.now() - startedAt;
    const scannedAt = new Date().toISOString();

    const logRecord = buildCompletedLog({
      owner: canonicalOwner,
      repo: canonicalRepo,
      repositoryId,
      installationId: cfg.installationId,
      isPrivate,
      pass: cfg.pass,
      requestedBy: cfg.requestedBy,
      ref: `refs/heads/${defaultBranch}`,
      commitSha,
      score: result.score,
      conclusion: result.conclusion,
      counts,
      findings: result.fresh,
      filesScanned: files.length,
      rulesRun: result.ran.length,
      durationMs,
      notes,
      runUrl: cfg.runUrl,
      reportUrl,
      scannedAt,
    });

    await writeLogFiles(cfg.logDir, logRecord);
    await appendSummary(renderStepSummary(logRecord));

    console.log(
      `[scan] completed ${canonicalOwner}/${canonicalRepo}: score=${logRecord.score}/100 findings=${logRecord.findings.length} duration=${(durationMs / 1000).toFixed(1)}s`,
    );

    await postIngest(cfg.ingestUrl, cfg.ingestSecret, buildCompletedIngestPayload(logRecord, null));
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const safeMessage = redactSecrets(rawMessage, secretsToRedact);
    const durationMs = Date.now() - startedAt;
    const reportUrl = buildReportUrl(cfg.dashboardOrigin, canonicalOwner, canonicalRepo);

    const failedLog = buildFailedLog({
      owner: canonicalOwner,
      repo: canonicalRepo,
      repositoryId,
      installationId: cfg.installationId,
      isPrivate,
      pass: cfg.pass,
      requestedBy: cfg.requestedBy,
      durationMs,
      error: safeMessage,
      runUrl: cfg.runUrl,
      reportUrl,
      scannedAt: new Date().toISOString(),
    });

    await writeLogFiles(cfg.logDir, failedLog).catch(() => undefined);
    await appendSummary(renderStepSummary(failedLog)).catch(() => undefined);

    if (repositoryId > 0) {
      await postIngest(cfg.ingestUrl, cfg.ingestSecret, buildFailedIngestPayload(failedLog)).catch(
        (ingestErr) => {
          console.warn(
            `[ingest] failed to report scan error: ${ingestErr instanceof Error ? ingestErr.message : String(ingestErr)}`,
          );
        },
      );
    }

    console.error(`[scan] failed for ${canonicalOwner}/${canonicalRepo}: ${safeMessage}`);
    process.exitCode = 1;
  } finally {
    if (cloneDir !== null) {
      await rm(cloneDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function main(): Promise<void> {
  if (process.argv.includes("--discover")) {
    await discoverFleet();
  } else {
    await runSingleScan();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
