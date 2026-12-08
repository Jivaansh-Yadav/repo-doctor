import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The dashboard only ever calls same-origin `/api/*`; the Worker serves those routes in production.
// In development they are proxied, and the target is the deployed Worker by default so the preview
// shows the real account (OAuth sign-in, installations, scores) instead of a page with no API behind
// it. Point it at a local `wrangler dev` with REPO_DOCTOR_WORKER=http://127.0.0.1:8787.
const apiTarget = process.env.REPO_DOCTOR_WORKER ?? "https://repo-doctor.jivaanshyadav.workers.dev";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    host: "0.0.0.0",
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
    strictPort: true,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    target: "es2022",
  },
});
