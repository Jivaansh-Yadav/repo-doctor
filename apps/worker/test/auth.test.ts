/**
 * The account layer: sign-in, the merged repository view, and the device approval that gives a
 * terminal the same view as the browser.
 *
 * Everything external is injected — GitHub is a `fetch` stub, the installation listing is a map, the
 * store is the memory store — so the tests assert the contract the dashboard and the CLI depend on
 * rather than the shape of an Octokit response.
 */

import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import type { Env } from "../src/env.js";
import { memoryStore } from "../src/store.js";
import { normaliseUserCode, makeUserCode, signSessionId, SESSION_COOKIE } from "../src/auth.js";
import type { InstallationRepo } from "../src/auth-routes.js";

function fakeKv() {
  const map = new Map<string, string>();
  return {
    map,
    kv: {
      get: async (key: string) => map.get(key) ?? null,
      put: async (key: string, value: string) => void map.set(key, value),
      delete: async (key: string) => void map.delete(key),
      list: async ({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}) => ({
        keys: [...map.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cacheStatus: null,
      }),
    } as unknown as KVNamespace,
  };
}

const SECRET = "test-session-secret";

const IDENTITY_USER = { login: "jivaansh", id: 7, name: "Jivaansh", avatar_url: "https://x/a.png" };
const INSTALLATIONS = { installations: [{ id: 11, account: { login: "Jivaansh-Yadav", type: "User" } }] };

const REPOS: Record<number, InstallationRepo[]> = {
  11: [
    { owner: "Jivaansh-Yadav", name: "repo-doctor", fullName: "Jivaansh-Yadav/repo-doctor", isPrivate: false },
    { owner: "Jivaansh-Yadav", name: "secret", fullName: "Jivaansh-Yadav/secret", isPrivate: true },
  ],
};

/** A GitHub that answers `/user` and `/user/installations` and the OAuth exchange. */
function fakeGithub(overrides: { userStatus?: number } = {}): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "https://github.com/login/oauth/access_token") {
      return new Response(JSON.stringify({ access_token: "gho_test" }), { status: 200 });
    }
    if (url.endsWith("/user/installations?per_page=100")) {
      return new Response(JSON.stringify(INSTALLATIONS), { status: 200 });
    }
    if (url.endsWith("/user")) {
      if (overrides.userStatus !== undefined && overrides.userStatus !== 200) {
        return new Response("{}", { status: overrides.userStatus });
      }
      return new Response(JSON.stringify(IDENTITY_USER), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

function harness(options: { oauth?: boolean; userStatus?: number } = {}) {
  const { kv: authKv, map } = fakeKv();
  const { kv: dataKv } = fakeKv();
  const { kv: dedupe } = fakeKv();
  const store = memoryStore();

  const env = {
    GITHUB_APP_ID: "1",
    GITHUB_PRIVATE_KEY: "key",
    GITHUB_WEBHOOK_SECRET: "whsec",
    DEDUPE: dedupe,
    AUTH: authKv,
    DATA: dataKv,
    SESSION_SECRET: SECRET,
    GITHUB_APP_SLUG: "repo-doctor-app",
    PUBLIC_ORIGIN: "https://rd.test",
    ...(options.oauth === true
      ? { GITHUB_CLIENT_ID: "client-id", GITHUB_CLIENT_SECRET: "client-secret" }
      : {}),
    REVIEW_QUEUE: { send: async () => ({}) } as unknown as Queue<never>,
  } as unknown as Env;

  const app = createApp({
    getStore: () => store,
    auth: {
      getStore: () => store,
      fetch: fakeGithub(options),
      listInstallationRepositories: async (_env, id) => REPOS[id] ?? [],
      now: () => 1_000_000,
    },
  });

  return { app, env, store, map };
}

async function signIn(app: ReturnType<typeof createApp>, env: Env, token = "ghp_test"): Promise<string> {
  const response = await app.request(
    "/api/auth/token",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) },
    env,
  );
  expect(response.status).toBe(200);
  const setCookie = response.headers.get("set-cookie") ?? "";
  return setCookie.split(";")[0]!;
}

describe("auth config", () => {
  it("reports that OAuth is off when no client credentials are set", async () => {
    const { app, env } = harness();
    const response = await app.request("/api/auth/config", {}, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      oauth: false,
      appSlug: "repo-doctor-app",
      installUrl: "https://github.com/apps/repo-doctor-app/installations/new",
    });
  });

  it("reports OAuth as available once the client id and secret exist", async () => {
    const { app, env } = harness({ oauth: true });
    const body = (await (await app.request("/api/auth/config", {}, env)).json()) as { oauth: boolean };
    expect(body.oauth).toBe(true);
  });

  it("refuses to start a login it cannot finish", async () => {
    const { app, env } = harness();
    expect((await app.request("/api/auth/login", {}, env)).status).toBe(501);
  });

  it("redirects to GitHub with a single-use state when OAuth is configured", async () => {
    const { app, env, map } = harness({ oauth: true });
    const response = await app.request("/api/auth/login?next=/reports", {}, env);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("client_id")).toBe("client-id");
    expect(location.searchParams.get("redirect_uri")).toBe("https://rd.test/api/auth/callback");
    const state = location.searchParams.get("state") ?? "";
    expect(map.get(`auth:state:${state}`)).toBe("/reports");
  });

  it("does not let `next` become an open redirect", async () => {
    const { app, env, map } = harness({ oauth: true });
    const response = await app.request("/api/auth/login?next=//evil.test", {}, env);
    const state = new URL(response.headers.get("location") ?? "").searchParams.get("state") ?? "";
    expect(map.get(`auth:state:${state}`)).toBe("/");
  });

  it("rejects a callback whose state this Worker never issued", async () => {
    const { app, env } = harness({ oauth: true });
    const response = await app.request("/api/auth/callback?code=abc&state=forged", {}, env);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://rd.test/connect?connect=expired");
  });

  it("rejects a callback whose browser state cookie is missing or mismatched", async () => {
    const { app, env } = harness({ oauth: true });
    const start = await app.request("/api/auth/login", {}, env);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const missingCookie = await app.request(`/api/auth/callback?code=code&state=${state}`, {}, env);
    expect(missingCookie.status).toBe(302);
    expect(missingCookie.headers.get("location")).toBe("https://rd.test/connect?connect=expired");

    const wrongCookie = await app.request(
      `/api/auth/callback?code=code&state=${state}`,
      { headers: { cookie: "rd_state=different" } },
      env,
    );
    expect(wrongCookie.status).toBe(302);
    expect(wrongCookie.headers.get("location")).toBe("https://rd.test/connect?connect=expired");
  });

  it("sends a failed exchange back to the page that can retry it", async () => {
    const { app, env } = harness({ oauth: true, userStatus: 401 });
    const start = await app.request("/api/auth/login", {}, env);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const stateCookie = (start.headers.get("set-cookie") ?? "").split(";")[0]!;
    const callback = await app.request(
      `/api/auth/callback?code=code&state=${state}`,
      { headers: { cookie: stateCookie } },
      env,
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("https://rd.test/connect?connect=failed");
  });

  it("signs a browser in through the OAuth exchange", async () => {
    const { app, env } = harness({ oauth: true });
    const start = await app.request("/api/auth/login", {}, env);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    const stateCookie = (start.headers.get("set-cookie") ?? "").split(";")[0]!;

    const callback = await app.request(
      `/api/auth/callback?code=code&state=${state}`,
      { headers: { cookie: stateCookie } },
      env,
    );
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("https://rd.test/?connect=ok");
    const setCookies = callback.headers.get("set-cookie") ?? "";
    expect(setCookies).toContain(`${SESSION_COOKIE}=`);

    const sessionPair = setCookies
      .split(",")
      .map((part) => part.trim().split(";")[0]!)
      .find((pair) => pair.startsWith(`${SESSION_COOKIE}=`))!;
    const me = await app.request("/api/me", { headers: { cookie: sessionPair } }, env);
    expect(me.status).toBe(200);
    const body = (await me.json()) as { user: { login: string }; installations: unknown[] };
    expect(body.user.login).toBe("jivaansh");
    expect(body.installations).toHaveLength(1);
  });
});

describe("token sign-in", () => {
  it("turns a pasted token into a session without storing the token", async () => {
    const { app, env, map } = harness();
    const cookie = await signIn(app, env);
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true);
    // The whole namespace is inspected: the token must not appear in any key or value.
    expect([...map.entries()].filter(([, value]) => value.includes("ghp_test"))).toHaveLength(0);
  });

  it("says no when GitHub says no", async () => {
    const { app, env } = harness({ userStatus: 401 });
    const response = await app.request(
      "/api/auth/token",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "ghp_bad_token" }) },
      env,
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects a body that is not a token", async () => {
    const { app, env } = harness();
    const response = await app.request(
      "/api/auth/token",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: 1 }) },
      env,
    );
    expect(response.status).toBe(400);
  });

  it("forgets the session on logout", async () => {
    const { app, env } = harness();
    const cookie = await signIn(app, env);
    const out = await app.request("/api/auth/logout", { method: "POST", headers: { cookie } }, env);
    expect(out.status).toBe(200);
    expect((await app.request("/api/me", { headers: { cookie } }, env)).status).toBe(401);
  });

  it("refuses a cookie whose signature was not made with the session secret", async () => {
    const { app, env } = harness();
    const forged = await signSessionId("another-secret", "session-id");
    const response = await app.request("/api/me", { headers: { cookie: `${SESSION_COOKIE}=${forged}` } }, env);
    expect(response.status).toBe(401);
  });

  it("answers 501 when the deployment has no AUTH namespace", async () => {
    const { app, env } = harness();
    const bare = { ...env, AUTH: undefined } as unknown as Env;
    expect((await app.request("/api/me", {}, bare)).status).toBe(501);
  });
});

describe("/api/me", () => {
  it("lists the installation's repositories and their scores", async () => {
    const { app, env, store } = harness();
    const cookie = await signIn(app, env);

    await store.upsertRepository({
      id: 42,
      owner: "Jivaansh-Yadav",
      name: "repo-doctor",
      fullName: "Jivaansh-Yadav/repo-doctor",
      installationId: 11,
      isPrivate: false,
      isPublic: true,
    });
    await store.saveReview({
      repositoryId: 42,
      installationId: 11,
      owner: "Jivaansh-Yadav",
      repo: "repo-doctor",
      pullNumber: null,
      headSha: "abc",
      pass: "scheduled",
      ref: "refs/heads/main",
      commitSha: "abc",
      agentAuthored: false,
      score: 91,
      conclusion: "success",
      counts: { critical: 0, high: 0, medium: 1, low: 0, info: 0 },
      findings: [{ id: "f1", rule: "DOC-001", severity: "medium", path: "README.md", line: 3, title: "Missing scope" }],
      createdAt: "2026-12-08T10:00:00.000Z",
    });

    const body = (await (await app.request("/api/me", { headers: { cookie } }, env)).json()) as {
      installations: Array<{ account: string; repositories: Array<{ fullName: string; score: number | null; findings: number | null }> }>;
      totals: { repositories: number; scanned: number; findings: number };
    };

    expect(body.installations[0]!.account).toBe("Jivaansh-Yadav");
    const scored = body.installations[0]!.repositories.find((repo) => repo.fullName === "Jivaansh-Yadav/repo-doctor")!;
    expect(scored.score).toBe(91);
    expect(scored.findings).toBe(1);
    const unscanned = body.installations[0]!.repositories.find((repo) => repo.fullName === "Jivaansh-Yadav/secret")!;
    expect(unscanned.score).toBeNull();
    expect(body.totals).toEqual({ repositories: 2, scanned: 1, findings: 1 });
  });

  it("keeps a broken installation from blanking the rest", async () => {
    const { app, env } = harness();
    const cookie = await signIn(app, env);
    const broken = createApp({
      getStore: () => memoryStore(),
      auth: {
        fetch: fakeGithub(),
        listInstallationRepositories: async () => {
          throw new Error("installation suspended");
        },
      },
    });
    const response = await broken.request("/api/me", { headers: { cookie } }, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { installations: Array<{ repositories: unknown[] }> };
    expect(body.installations[0]!.repositories).toEqual([]);
  });
});

describe("CLI device flow", () => {
  it("walks a terminal from a code to a token to the same repository list", async () => {
    const { app, env } = harness();

    const start = await app.request("/api/cli/device", { method: "POST" }, env);
    expect(start.status).toBe(200);
    const device = (await start.json()) as {
      deviceCode: string;
      userCode: string;
      verificationUri: string;
      interval: number;
    };
    expect(device.verificationUri).toBe("https://rd.test/cli");
    expect(device.interval).toBeGreaterThan(0);

    // Nothing is redeemable before a human approves it.
    const pending = await app.request(
      "/api/cli/device/poll",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceCode: device.deviceCode }) },
      env,
    );
    expect(await pending.json()).toEqual({ status: "pending" });

    // Approval needs a signed-in browser.
    const anonymous = await app.request(
      "/api/cli/approve",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userCode: device.userCode }) },
      env,
    );
    expect(anonymous.status).toBe(401);

    const cookie = await signIn(app, env);
    const approved = await app.request(
      "/api/cli/approve",
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ userCode: device.userCode.toLowerCase(), label: "laptop" }),
      },
      env,
    );
    expect(approved.status).toBe(200);

    const polled = await app.request(
      "/api/cli/device/poll",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceCode: device.deviceCode }) },
      env,
    );
    const result = (await polled.json()) as { status: string; token: string; login: string };
    expect(result.status).toBe("approved");
    expect(result.token.startsWith("rd_")).toBe(true);
    expect(result.login).toBe("jivaansh");

    const repos = await app.request("/api/cli/repos", { headers: { authorization: `Bearer ${result.token}` } }, env);
    expect(repos.status).toBe(200);
    const body = (await repos.json()) as { login: string; installations: Array<{ repositories: unknown[] }> };
    expect(body.login).toBe("jivaansh");
    expect(body.installations[0]!.repositories).toHaveLength(2);

    // The device code is spent, and so is the token after logout.
    const again = await app.request(
      "/api/cli/device/poll",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceCode: device.deviceCode }) },
      env,
    );
    expect(await again.json()).toEqual({ status: "expired" });

    await app.request("/api/cli/logout", { method: "POST", headers: { authorization: `Bearer ${result.token}` } }, env);
    expect((await app.request("/api/cli/repos", { headers: { authorization: `Bearer ${result.token}` } }, env)).status).toBe(401);
  });

  it("refuses an expired approval code", async () => {
    const { app, env } = harness();
    const cookie = await signIn(app, env);
    const response = await app.request(
      "/api/cli/approve",
      { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ userCode: "BCDF-GHJK" }) },
      env,
    );
    expect(response.status).toBe(404);
  });

  it("does not let a CLI token mint another CLI token", async () => {
    const { app, env } = harness();
    const start = await app.request("/api/cli/device", { method: "POST" }, env);
    const device = (await start.json()) as { deviceCode: string; userCode: string };
    const cookie = await signIn(app, env);
    await app.request(
      "/api/cli/approve",
      { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ userCode: device.userCode }) },
      env,
    );
    const polled = await app.request(
      "/api/cli/device/poll",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceCode: device.deviceCode }) },
      env,
    );
    const { token } = (await polled.json()) as { token: string };

    const second = await app.request("/api/cli/device", { method: "POST" }, env);
    const next = (await second.json()) as { userCode: string };
    const attempt = await app.request(
      "/api/cli/approve",
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ userCode: next.userCode }),
      },
      env,
    );
    // Approval is a browser act: a machine credential cannot mint another machine credential.
    expect(attempt.status).toBe(403);
  });
});

describe("user codes", () => {
  it("formats as two readable groups", () => {
    expect(makeUserCode()).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  });

  it("accepts what a person retypes", () => {
    expect(normaliseUserCode("bcdf ghjk")).toBe("BCDF-GHJK");
    expect(normaliseUserCode("BCDF-GHJK")).toBe("BCDF-GHJK");
    expect(normaliseUserCode("BCDFGHJK")).toBe("BCDF-GHJK");
  });

  it("rejects anything that is not a code from this alphabet", () => {
    expect(normaliseUserCode("ABCD-EFGH")).toBeNull(); // A, E and I are not in the alphabet
    expect(normaliseUserCode("BCDF")).toBeNull();
  });
});

describe("private repo owner access & public search", () => {
  it("restricts private repository access to the signed-in owner and keeps private repos out of public search", async () => {
    const { app, env, store } = harness();
    await store.upsertRepository({
      id: 101,
      owner: "Jivaansh-Yadav",
      name: "repo-doctor",
      fullName: "Jivaansh-Yadav/repo-doctor",
      installationId: 11,
      isPrivate: false,
      isPublic: true,
    });
    await store.upsertRepository({
      id: 102,
      owner: "other-org",
      name: "private-vault",
      fullName: "other-org/private-vault",
      installationId: 11,
      isPrivate: true,
      isPublic: false,
    });

    // Public search returns only matching public repos and never leaks private repos
    const searchRes = await app.request("/api/public/repos/search?q=vault", {}, env);
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as { repositories: Array<{ fullName: string }> };
    expect(searchBody.repositories).toHaveLength(0);

    const publicRes = await app.request("/api/public/repos/search?q=doctor", {}, env);
    expect(publicRes.status).toBe(200);
    const publicBody = (await publicRes.json()) as { repositories: Array<{ fullName: string }> };
    expect(publicBody.repositories.map((r) => r.fullName)).toEqual(["Jivaansh-Yadav/repo-doctor"]);

    // Signed-in user jivaansh (installation account Jivaansh-Yadav) cannot inspect other-org's private repo
    const cookie = await signIn(app, env);
    const denied = await app.request("/api/me/repos/other-org/private-vault/report", { headers: { cookie } }, env);
    expect(denied.status).toBe(404);
  });
});

