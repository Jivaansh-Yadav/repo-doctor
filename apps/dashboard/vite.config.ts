import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// The dashboard only ever calls same-origin `/api/*`; the Worker serves those routes in production.
// In development they are proxied, and the target is the deployed Worker by default so the preview
// shows the real account (OAuth sign-in, installations, scores) instead of a page with no API behind
// it. Point it at a local `wrangler dev` with REPO_DOCTOR_WORKER=http://127.0.0.1:8787.
const apiTarget = process.env.REPO_DOCTOR_WORKER ?? "https://repo-doctor.jivaanshyadav.workers.dev";

/**
 * Routes whose last segment may contain a dot.
 *
 * `/r/acme/api.js` is a repository called `api.js`, not a file. Vite's own SPA fallback
 * (`connect-history-api-fallback`) deliberately skips a path whose last segment looks like a
 * filename, so in development that URL — and `/r/acme/next.config`, and every other repository with
 * a dot in its name — would answer 404 while production serves `index.html` for it. Rewriting the
 * request to `/index.html` before the file middleware runs keeps the two the same.
 */
const ROUTE_SHELL = /^\/(?:r\/[^/]+\/[^/]+|repositories|connect|cli)\/?$/;

function routeShellInDev(): Plugin {
  const serveShell = (
    req: { url?: string | undefined },
    _res: unknown,
    next: () => void,
  ): void => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    if (!ROUTE_SHELL.test(path)) return next();
    req.url = "/index.html";
    next();
  };
  return {
    name: "repo-doctor-route-shell",
    configureServer(server) {
      server.middlewares.use(serveShell);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveShell);
    },
  };
}

export default defineConfig({
  plugins: [react(), routeShellInDev()],
  server: {
    port: 3000,
    host: "0.0.0.0",
    allowedHosts: true,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
        secure: true,
      },
    },
  },
  preview: {
    port: 3000,
    host: "0.0.0.0",
    allowedHosts: true,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
  },
});
