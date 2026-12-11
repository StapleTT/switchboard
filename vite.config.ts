import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

// Dev: open http://localhost:5173 and set APP_URL=http://localhost:5173 so cookies and CSRF checks match.
const api = "http://localhost:" + (process.env.PORT || 8787);

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "../dist", emptyOutDir: true },
  server: { proxy: { "/api/": api, "/auth/": api, "/t/": api } },
});
