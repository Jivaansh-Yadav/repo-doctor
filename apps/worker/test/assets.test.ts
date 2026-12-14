import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import worker, { createApp } from "../src/index.js";
import type { Env } from "../src/env.js";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SERVER_TS = resolve(ROOT, "server.ts");

/** The smallest environment the not-found handler looks at: it only reads `ASSETS`. */
function envWith(assets?: { fetch: (request: Request) => Promise<Response> }): Env {
  return { ASSETS: assets } as unknown as Env;
}

function fakeAssets(body = "<!doctype html>", contentType = "text/html") {
  const seen: string[] = [];
  return {
    seen,
    binding: {
      fetch: async (request: Request) => {
        seen.push(new URL(request.url).pathname);
        return new Response(body, { headers: { "content-type": contentType } });
      },
    },
  };
}

const request = (path: string, init?: RequestInit) =>
  new Request(`http://app.test${path}`, init);

describe("the Cloudflare Worker and local Express runtimes serving the dashboard", () => {
  it("configures Cloudflare Worker wrangler.toml with nodejs_compat and SPA dashboard assets", () => {
    const wranglerPath = resolve(ROOT, "apps/worker/wrangler.toml");
    expect(existsSync(wranglerPath)).toBe(true);
    const toml = readFileSync(wranglerPath, "utf8");
    expect(toml).toContain('compatibility_flags = ["nodejs_compat"]');
    expect(toml).toContain('directory = "../dashboard/dist"');
    expect(toml).toContain('not_found_handling = "single-page-application"');
    expect(toml).toContain("run_worker_first = true");
  });

  it("mounts API routes before the SPA shell in server.ts for local development", () => {
    expect(existsSync(SERVER_TS)).toBe(true);
    const source = readFileSync(SERVER_TS, "utf8");
    expect(source).toContain('resolve(process.cwd(), "apps", "dashboard", "dist")');
    expect(source).toContain('app.all("/api/{*splat}"');
    expect(source).toContain('app.get("/@vite/client"');
    expect(source).toContain("ROUTE_SHELL");
  });
});

describe("the not-found handler", () => {
  it("serves the dashboard shell from the assets binding", async () => {
    const assets = fakeAssets();
    const response = await createApp().fetch(request("/"), envWith(assets.binding));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(assets.seen).toEqual(["/"]);
  });

  it("hands a URL the dashboard routes in the browser to the same shell", async () => {
    const assets = fakeAssets();
    const response = await createApp().fetch(
      request("/acme/api?range=90d"),
      envWith(assets.binding),
    );
    expect(response.status).toBe(200);
    expect(assets.seen).toEqual(["/acme/api"]);
  });

  it("hands a repository whose name has a dot to the same shell", async () => {
    const assets = fakeAssets();
    const response = await createApp().fetch(request("/r/acme/api.js"), envWith(assets.binding));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(assets.seen).toEqual(["/r/acme/api.js"]);
  });

  it("keeps an unknown API path JSON, not the shell", async () => {
    const assets = fakeAssets();
    const response = await createApp().fetch(request("/api/public/nope"), envWith(assets.binding));
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(assets.seen).toEqual([]);
  });

  it("reaches the API routes instead of the shell", async () => {
    const assets = fakeAssets();
    const webhook = await createApp().fetch(
      request("/webhook", { method: "POST" }),
      envWith(assets.binding),
    );
    expect(webhook.headers.get("content-type")).toContain("application/json");
    expect(webhook.status).toBe(401);

    const health = await createApp().fetch(request("/healthz"), envWith(assets.binding));
    expect(health.status).toBe(200);
    expect(health.headers.get("content-type")).toContain("application/json");
    expect(assets.seen).toEqual([]);
  });

  it("does not hand a write to the assets", async () => {
    const assets = fakeAssets();
    const response = await createApp().fetch(
      request("/", { method: "POST" }),
      envWith(assets.binding),
    );
    expect(response.status).toBe(404);
    expect(assets.seen).toEqual([]);
  });

  it("stays a JSON 404 when no assets are bound", async () => {
    const response = await createApp().fetch(request("/"), envWith(undefined));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });

  it("handles requests via the default Worker entrypoint without optional KV or Queue bindings", async () => {
    const assets = fakeAssets();
    const waitUntilPromises: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => void waitUntilPromises.push(p),
      passThroughOnException: () => undefined,
    } as unknown as ExecutionContext;

    const health = await worker.fetch(request("/healthz"), envWith(assets.binding), ctx);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true });

    const spa = await worker.fetch(request("/portfolio"), envWith(assets.binding), ctx);
    expect(spa.status).toBe(200);
    expect(assets.seen).toEqual(["/portfolio"]);
    await Promise.all(waitUntilPromises);
  });
});
