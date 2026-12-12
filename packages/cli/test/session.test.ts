/**
 * The CLI's half of the connection: login by approval, the token file, and the read commands.
 *
 * The network is a stub, so these assert the contract the dashboard relies on — the exact request
 * shapes, the stored token, and what happens when the token stops being valid.
 */

import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../src/index.js";
import { memoryIo, type Io } from "../src/io.js";
import { credentialsPath, readCredentials } from "../src/session.js";

let root: string;
let config: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rd-login-"));
  config = join(root, "credentials.json");
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

type Reply = { status?: number; body: unknown };

function stubFetch(handler: (url: string, init: RequestInit) => Reply) {
  const calls: Array<{ url: string; init: RequestInit; body: unknown }> = [];
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init, body: init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const { status = 200, body } = handler(url, init);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  });
  return calls;
}

async function cli(...argv: string[]): Promise<{ code: number; io: Io & { stdout: string[]; stderr: string[] } }> {
  const io = memoryIo({ env: { REPO_DOCTOR_API: "https://rd.test", REPO_DOCTOR_CONFIG: config } });
  const code = await run(argv, io, root);
  return { code, io };
}

const DEVICE = {
  deviceCode: "device-abc",
  userCode: "BCDF-GHJK",
  verificationUri: "https://rd.test/cli",
  expiresIn: 600,
  interval: 1,
};

/** The token file as `login` leaves it: used as the starting state for the read commands. */
async function writeToken(token = "rd_secret"): Promise<void> {
  const { writeCredentials } = await import("../src/session.js");
  const io = memoryIo({ env: { REPO_DOCTOR_CONFIG: config } });
  await writeCredentials(io, { api: "https://rd.test", token, login: "jivaansh", createdAt: "2026-12-08T00:00:00.000Z" });
}

describe("login", () => {
  it("walks from a device code to a stored token", async () => {
    let polls = 0;
    stubFetch((url) => {
      if (url.endsWith("/api/cli/device")) return { body: DEVICE };
      polls += 1;
      return { body: polls < 2 ? { status: "pending" } : { status: "approved", token: "rd_secret", login: "jivaansh" } };
    });

    const { code, io } = await cli("login", "--timeout", "30");
    const out = io.stdout.join("\n");

    expect(code).toBe(0);
    // The code is printed, not hidden: a person has to type it into the browser.
    expect(out).toContain("BCDF-GHJK");
    expect(out).toContain("https://rd.test/cli");
    expect(out).toContain("Connected as jivaansh");

    const saved = await readCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }));
    expect(saved).toEqual({
      api: "https://rd.test",
      token: "rd_secret",
      login: "jivaansh",
      createdAt: expect.any(String),
    });

    const mode = (await stat(credentialsPath(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } })))).mode & 0o777;
    expect(mode).toBe(0o600);
  }, 15_000);

  it("says the deployment has no sign-in instead of hanging", async () => {
    stubFetch(() => ({ status: 501, body: { error: "sign-in is not configured" } }));
    const { code, io } = await cli("login");
    expect(code).toBe(3);
    expect(io.stderr.join("\n")).toContain("no sign-in configured");
  });

  it("fails when the code expires", async () => {
    stubFetch((url) => (url.endsWith("/api/cli/device") ? { body: DEVICE } : { body: { status: "expired" } }));
    const { code, io } = await cli("login", "--timeout", "30");
    expect(code).toBe(3);
    expect(io.stderr.join("\n")).toContain("expired");
    expect(await readCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }))).toBeNull();
  }, 15_000);

  it("prints the code and returns without waiting under --no-wait", async () => {
    stubFetch((url) => (url.endsWith("/api/cli/device") ? { body: DEVICE } : { body: { status: "pending" } }));
    const { code, io } = await cli("login", "--no-wait");
    expect(code).toBe(0);
    expect(io.stdout.join("\n")).toContain("BCDF-GHJK");
  });

  it("rejects a nonsense timeout", async () => {
    stubFetch(() => ({ body: DEVICE }));
    const { code } = await cli("login", "--timeout", "soon");
    expect(code).toBe(2);
  });
});

describe("whoami", () => {
  it("explains that the machine is not connected", async () => {
    const { code, io } = await cli("whoami");
    expect(code).toBe(3);
    expect(io.stderr.join("\n")).toContain("repo-doctor login");
  });

  it("prints the account and the installations", async () => {
    await writeToken();
    stubFetch(() => ({
      body: {
        login: "jivaansh",
        avatarUrl: "https://x/a.png",
        installations: [{ id: 11, account: "Jivaansh-Yadav", type: "User" }],
        token: { label: "laptop", createdAt: Date.parse("2026-12-08T00:00:00Z") },
      },
    }));

    const { code, io } = await cli("whoami");
    const out = io.stdout.join("\n");
    expect(code).toBe(0);
    expect(out).toContain("Connected as jivaansh");
    expect(out).toContain("Jivaansh-Yadav");
    expect(out).toContain("laptop");
  });

  it("names where to install the App when nothing is installed", async () => {
    await writeToken();
    stubFetch(() => ({ body: { login: "jivaansh", avatarUrl: "x", installations: [], token: null } }));
    const { io } = await cli("whoami");
    // "install it from the dashboard" was an instruction with no address attached.
    expect(io.stdout.join("\n")).toContain("https://rd.test/connect");
  });

  it("offers JSON for a script", async () => {
    await writeToken();
    stubFetch(() => ({ body: { login: "jivaansh", avatarUrl: "x", installations: [], token: null } }));
    const { code, io } = await cli("whoami", "--format", "json");
    expect(code).toBe(0);
    expect(JSON.parse(io.stdout.join("\n")).connected).toBe(true);
  });
});

describe("status", () => {
  const REPOS = {
    login: "jivaansh",
    installations: [
      {
        id: 11,
        account: "Jivaansh-Yadav",
        type: "User",
        repositories: [
          {
            fullName: "Jivaansh-Yadav/repo-doctor",
            isPrivate: false,
            score: 94,
            findings: 2,
            conclusion: "success",
            pass: "scheduled",
            scannedAt: "2026-12-08T10:00:00.000Z",
          },
          { fullName: "Jivaansh-Yadav/secret", isPrivate: true, score: null, findings: null, conclusion: null, pass: null, scannedAt: null },
        ],
      },
    ],
  };

  it("prints one line per repository, scored or not", async () => {
    await writeToken();
    stubFetch(() => ({ body: REPOS }));

    const { code, io } = await cli("status");
    const out = io.stdout.join("\n");
    expect(code).toBe(0);
    expect(out).toContain("Jivaansh-Yadav — 2 repositories");
    expect(out).toContain("94");
    expect(out).toContain("healthy");
    expect(out).toContain("2 open");
    expect(out).toContain("unscanned");
    // The estate has an address too: a terminal user should not have to guess the site name.
    expect(out).toContain("https://rd.test/repositories");
  });

  it("sends the machine token, not a cookie", async () => {
    await writeToken();
    const calls = stubFetch(() => ({ body: REPOS }));
    await cli("status");
    expect((calls.at(-1)!.init.headers as Record<string, string>).authorization).toBe("Bearer rd_secret");
  });

  it("offers JSON for a script", async () => {
    await writeToken();
    stubFetch(() => ({ body: { login: "jivaansh", installations: [] } }));
    const { io } = await cli("status", "--format", "json");
    expect(JSON.parse(io.stdout.join("\n"))).toEqual({ login: "jivaansh", installations: [] });
  });

  it("treats a revoked token as a reason to log in again", async () => {
    await writeToken();
    stubFetch(() => ({ status: 401, body: { error: "not signed in" } }));
    const { code, io } = await cli("status");
    expect(code).toBe(3);
    expect(io.stderr.join("\n")).toContain("no longer valid");
  });
});

describe("logout", () => {
  it("revokes the token and deletes the file", async () => {
    await writeToken();
    const calls = stubFetch(() => ({ body: { ok: true } }));

    const { code, io } = await cli("logout");
    expect(code).toBe(0);
    expect(calls.at(-1)!.url).toBe("https://rd.test/api/cli/logout");
    expect((calls.at(-1)!.init.headers as Record<string, string>).authorization).toBe("Bearer rd_secret");
    expect(io.stdout.join("\n")).toContain("Disconnected");
    await expect(readFile(config, "utf8")).rejects.toThrow();
  });

  it("is a no-op when nothing is connected", async () => {
    const { code, io } = await cli("logout");
    expect(code).toBe(0);
    expect(io.stdout.join("\n")).toContain("not connected");
  });

  it("keeps the file when the service cannot be reached, so the user can retry", async () => {
    await writeToken();
    stubFetch(() => ({ status: 500, body: { error: "internal error" } }));
    const { code } = await cli("logout");
    expect(code).toBe(3);
    expect(await readCredentials(memoryIo({ env: { REPO_DOCTOR_CONFIG: config } }))).not.toBeNull();
  });
});
