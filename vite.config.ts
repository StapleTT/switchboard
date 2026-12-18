import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

// Dev: open http://localhost:5173 and set APP_URL=http://localhost:5173 so cookies and CSRF checks match.
const api = "http://127.0.0.1:" + (process.env.PORT || 8787);

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: {
    outDir: "../dist", emptyOutDir: true, manifest: true, sourcemap: false,
    rolldownOptions: {
      output: {
        entryFileNames: "assets/[hash].js",
        chunkFileNames: "assets/[hash].js",
        assetFileNames: "assets/[hash][extname]",
      },
    },
  },
  server: { host: "0.0.0.0", proxy: { "/api/": api } },
});
