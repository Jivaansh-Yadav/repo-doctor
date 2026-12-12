/**
 * `repo-doctor scan --remote`: the terminal's side of the on-demand scan.
 *
 * The command must do three things a script can rely on: refuse when not connected, name the
 * repository when it cannot work it out, and report the score that was actually stored rather than
 * the fact that a job was accepted.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/index.js";
import { memoryIo } from "../src/io.js";
import { writeCredentials } from "../src/session.js";

let root = "";
let config = "";

async function workspace() {
  root = await mkdtemp(join(tmpdir(), "rd-remote-"));
  config = join(root, "credentials.json");
  return root;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  if (root !== "") await rm(root, { recursive: true, force: true });
});

type Reply = { status?: number; body: unknown };

function stubFetch(handler: (url: string, init: RequestInit) => Reply) {
  const calls: Array<{ url: string; method: string; token: string }> = [];
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ url, method: init.method ?? "GET", token: headers.authorization ?? "" });
    const { status = 200, body } = handler(url, init);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
  return calls;
}

async function cli(cwd: string, ...argv: string[]) {
  const io = memoryIo({ env: { REPO_DOCTOR_API: "https://rd.test", REPO_DOCTOR_CONFIG: config } });
  const code = await run(argv, io, cwd);
  return { code, io, out: io.stdout.join("\n"), err: io.stderr.join("\n") };
}

/**
 * The dashboard's own endpoint: one repository, plus whatever the last scan recorded about itself.
 * `scanStatus` is null on a clean scan, so a test only names it when the point is a bad one.
 */
function latest(overrides: Record<string, unknown> = {}) {
  return {
    body: {
      id: 1,
      fullName: "acme/api",
      isPrivate: false,
      score: null,
      findings: null,
      conclusion: null,
      scannedAt: null,
      pass: null,
      scanStatus: null,
      ...overrides,
    },
  };
}

const CONNECTED = { api: "https://rd.test", token: "rd_secret", login: "jivaansh", createdAt: "2026-12-08T00:00:00.000Z" };

describe("scan --remote", () => {
  it("refuses when the machine is not connected, and says how to fix that", async () => {
    await workspace();
    stubFetch(() => ({ body: {} }));

    const { code, err } = await cli(root, "scan", "--remote", "acme/api");
    expect(code).toBe(3);
    expect(err).toContain("repo-doctor login");
  });

  it("asks the Worker for a scan and prints the stored score", async () => {
    await workspace();
    await writeCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }), CONNECTED);

    // The answer arrives only once the scan has been accepted — before that the repository has
    // never been scanned, which is the state the poll has to wait out.
    let queued = false;
    const calls = stubFetch((url) => {
      if (url === "https://rd.test/api/repos/acme/api/scan") {
        queued = true;
        return { body: { queued: true, branch: "main" } };
      }
      if (url === "https://rd.test/api/me/repos/acme/api/latest") {
        return queued
          ? latest({ score: 88, findings: 4, conclusion: "success", scannedAt: "2026-12-08T10:00:00.000Z", pass: "p1" })
          : latest();
      }
      return { status: 404, body: { error: "not found" } };
    });

    const { code, out } = await cli(root, "scan", "--remote", "acme/api");
    expect(code).toBe(0);
    expect(out).toContain("Asking https://rd.test to scan acme/api");
    expect(out).toContain("88");
    expect(out).toContain("4 open");
    // The terminal's answer ends where the browser's does: one clickable address for the same report.
    expect(out).toContain("https://rd.test/r/acme/api");

    const post = calls.find((call) => call.url.endsWith("/scan"));
    expect(post?.method).toBe("POST");
    // The token travels as a bearer header, never in the path or a query string.
    expect(post?.token).toBe("Bearer rd_secret");
  }, 30_000);

  /*
   * The regression that made --remote look useless: a repository that had been scanned before
   * already carried a score, so the old poll broke on the first read and printed yesterday's
   * number while the fresh pass was still queued. The command must wait for a *newer* pass.
   */
  it("waits for a newer pass instead of printing the score it already had", async () => {
    await workspace();
    await writeCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }), CONNECTED);

    const old = "2026-12-01T09:00:00.000Z";
    let queued = false;
    stubFetch((url) => {
      if (url === "https://rd.test/api/repos/acme/api/scan") {
        queued = true;
        return { body: { queued: true, branch: "main" } };
      }
      if (url === "https://rd.test/api/me/repos/acme/api/latest") {
        return queued
          ? latest({ score: 92, findings: 1, conclusion: "success", scannedAt: "2026-12-08T10:00:00.000Z", pass: "p2" })
          : latest({ score: 41, findings: 9, conclusion: "failure", scannedAt: old, pass: "p1" });
      }
      return { status: 404, body: { error: "not found" } };
    });

    const { code, out } = await cli(root, "scan", "--remote", "acme/api");
    expect(code).toBe(0);
    expect(out).toContain("92");
    expect(out).not.toContain("41");
  }, 30_000);

  /* A scan that dies must be an answer, not twenty rounds of silence. */
  it("reports a failed scan as degraded instead of waiting it out", async () => {
    await workspace();
    await writeCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }), CONNECTED);

    const now = new Date().toISOString();
    stubFetch((url) => {
      if (url === "https://rd.test/api/repos/acme/api/scan") return { body: { queued: true, branch: "main" } };
      if (url === "https://rd.test/api/me/repos/acme/api/latest") {
        return latest({
          score: 41,
          findings: 9,
          conclusion: "failure",
          scannedAt: "2026-12-01T09:00:00.000Z",
          pass: "p1",
          scanStatus: { state: "failed", message: "the scan ran out of subrequests", at: now },
        });
      }
      return { status: 404, body: { error: "not found" } };
    });

    const { code, err } = await cli(root, "scan", "--remote", "acme/api");
    expect(code).toBe(3);
    expect(err).toContain("ran out of subrequests");
  }, 30_000);

  /* A partial scan still produced a score, so it passes — with the caveat printed, not hidden. */
  it("prints the caveat when only part of the tree could be read", async () => {
    await workspace();
    await writeCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }), CONNECTED);

    const now = new Date().toISOString();
    let queued = false;
    stubFetch((url) => {
      if (url === "https://rd.test/api/repos/acme/api/scan") {
        queued = true;
        return { body: { queued: true, branch: "main" } };
      }
      if (url === "https://rd.test/api/me/repos/acme/api/latest") {
        return queued
          ? latest({
              score: 79,
              findings: 2,
              conclusion: "success",
              scannedAt: "2026-12-08T10:00:00.000Z",
              pass: "p2",
              scanStatus: { state: "partial", message: "Read the first 40 of 210 files", at: now },
            })
          : latest();
      }
      return { status: 404, body: { error: "not found" } };
    });

    const { code, out } = await cli(root, "scan", "--remote", "acme/api");
    expect(code).toBe(0);
    expect(out).toContain("Partial scan: Read the first 40 of 210 files");
  }, 30_000);

  it("explains that the App is not installed, and exits as a usage mistake", async () => {
    await workspace();
    await writeCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }), CONNECTED);
    stubFetch(() => ({ status: 404, body: { error: "the App is not installed on acme/api" } }));

    const { code, err } = await cli(root, "scan", "--remote", "acme/api");
    expect(code).toBe(2);
    expect(err).toContain("not installed on acme/api");
  });

  it("refuses a bare repository name without --remote, instead of scanning the wrong directory", async () => {
    await workspace();
    const { code, err } = await cli(root, "scan", "acme/api");
    expect(code).toBe(2);
    expect(err).toContain("--remote");
  });

  it("prints JSON a script can read", async () => {
    await workspace();
    await writeCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }), CONNECTED);
    stubFetch((url) => {
      if (url === "https://rd.test/api/repos/acme/api/scan") {
        return { body: { queued: false, scannedAt: "2026-12-08T09:59:00.000Z", score: 95 } };
      }
      if (url === "https://rd.test/api/me/repos/acme/api/latest") {
        return latest({ score: 95, findings: 1, conclusion: "success", scannedAt: "2026-12-08T09:59:00.000Z", pass: "p1" });
      }
      return { status: 404, body: { error: "not found" } };
    });

    const { code, out } = await cli(root, "scan", "--remote", "acme/api", "--format", "json");
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { scanned: boolean; repo: string; score: number };
    expect(parsed.scanned).toBe(true);
    expect(parsed.repo).toBe("acme/api");
    expect(parsed.score).toBe(95);
  }, 30_000);
});
