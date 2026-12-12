import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/index.js";
import type { Env } from "../src/env.js";

const WORKER_DIR = dirname(fileURLToPath(new URL("../wrangler.toml", import.meta.url)));
const WRANGLER = fileURLToPath(new URL("../wrangler.toml", import.meta.url));

/**
 * The `[assets]` table, read as key/value pairs. Only the subset this file uses — no arrays, no
 * multi-line strings — so the test shows exactly what it depends on instead of adding a TOML
 * parser for four lines.
 */
function assetsTable(toml = readFileSync(WRANGLER, "utf8")): Record<string, string> {
  const start = toml.indexOf("[assets]");
  if (start === -1) return {};
  const rows: Record<string, string> = {};
  for (const rawLine of toml.slice(start + "[assets]".length).split("\n")) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (line === "") continue;
    if (line.startsWith("[")) break; // the next table
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    rows[line.slice(0, eq).trim()] = line
      .slice(eq + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1");
  }
  return rows;
}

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
  new Request(`http://worker.test${path}`, init);

describe("the wrangler configuration that serves the dashboard", () => {
  it("declares the dashboard build the Worker bundles", () => {
    const assets = assetsTable();
    const directory = assets.directory ?? "";
    expect(directory).toBe("../dashboard/dist");
    expect(resolve(WORKER_DIR, directory)).toBe(resolve(WORKER_DIR, "../../apps/dashboard/dist"));
    expect(assets.binding).toBe("ASSETS");
  });

  it("answers a deep link with the single page shell", () => {
    expect(assetsTable().not_found_handling).toBe("single-page-application");
  });

  /**
   * Without this, `/api/public/repos` — a path with no asset behind it — is answered by the SPA
   * fallback with `index.html` and a 200, and the dashboard parses HTML as JSON.
   */
  it("runs the Worker before the assets", () => {
    expect(assetsTable().run_worker_first).toBe("true");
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
    // `/r/acme/api.js` is a page, not a file. The asset layer's SPA fallback only answers requests
    // that match no file, and nothing in `dist/` is called `api.js`, so this reaches the shell.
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
});
