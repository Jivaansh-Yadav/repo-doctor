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

    let polls = 0;
    const calls = stubFetch((url) => {
      if (url === "https://rd.test/api/repos/acme/api/scan") return { body: { queued: true, branch: "main" } };
      if (url === "https://rd.test/api/cli/repos") {
        polls += 1;
        return {
          body: {
            installations: [
              {
                id: 1,
                account: "acme",
                type: "User",
                repositories: [
                  {
                    fullName: "acme/api",
                    isPrivate: true,
                    score: polls < 2 ? null : 88,
                    findings: polls < 2 ? null : 4,
                    conclusion: polls < 2 ? null : "success",
                    scannedAt: polls < 2 ? null : "2026-12-08T10:00:00.000Z",
                  },
                ],
              },
            ],
          },
        };
      }
      return { status: 404, body: { error: "not found" } };
    });

    const { code, out } = await cli(root, "scan", "--remote", "acme/api");
    expect(code).toBe(0);
    expect(out).toContain("Asking https://rd.test to scan acme/api");
    expect(out).toContain("88");
    expect(out).toContain("4 open");

    const post = calls.find((call) => call.url.endsWith("/scan"));
    expect(post?.method).toBe("POST");
    // The token travels as a bearer header, never in the path or a query string.
    expect(post?.token).toBe("Bearer rd_secret");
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
      if (url === "https://rd.test/api/repos/acme/api/scan") return { body: { queued: false, scannedAt: "2026-12-08T09:59:00.000Z", score: 95 } };
      return {
        body: {
          installations: [
            {
              id: 1,
              account: "acme",
              type: "User",
              repositories: [
                { fullName: "acme/api", isPrivate: false, score: 95, findings: 1, conclusion: "success", scannedAt: "2026-12-08T09:59:00.000Z" },
              ],
            },
          ],
        },
      };
    });

    const { code, out } = await cli(root, "scan", "--remote", "acme/api", "--format", "json");
    expect(code).toBe(0);
    const parsed = JSON.parse(out) as { scanned: boolean; repo: string; score: number };
    expect(parsed.scanned).toBe(true);
    expect(parsed.repo).toBe("acme/api");
    expect(parsed.score).toBe(95);
  }, 30_000);
});
