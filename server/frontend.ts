import { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { requireUser, type Env } from "./auth.ts";

type Chunk = { file: string; imports?: string[]; css?: string[]; assets?: string[] };
type Manifest = Record<string, Chunk>;
const files = (chunk: Chunk) => [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])];

// Only the cover and sign-in dependencies are public. Everything else emitted by the build
// requires the existing server session, even when someone knows a chunk's exact URL.
export function frontendRoutes(root: string) {
  const manifest: Manifest = JSON.parse(readFileSync(join(root, ".vite/manifest.json"), "utf8"));
  const publicFiles = new Set<string>(["theme.js"]);
  const visited = new Set<string>();
  const visit = (key: string) => {
    if (visited.has(key)) return;
    const chunk = manifest[key];
    if (!chunk) throw new Error(`Missing frontend entry ${key}. Run npm run build.`);
    visited.add(key);
    files(chunk).forEach((file) => publicFiles.add(file));
    chunk.imports?.forEach(visit);
  };
  visit("index.html");
  visit("App.tsx");
  const workspace = manifest["Workspace.tsx"];
  if (!workspace || publicFiles.has(workspace.file)) throw new Error("Workspace must be a separate private chunk. Run npm run build.");

  const allFiles = new Set<string>([...publicFiles, ...Object.values(manifest).flatMap(files)]);
  for (const folder of ["securly", "logos"]) {
    for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = `${folder}/${entry.name}`;
      allFiles.add(file);
      if (folder === "securly") publicFiles.add(file);
    }
  }

  const routes = new Hono<Env>();
  for (const file of allFiles) {
    if (file.endsWith(".map")) continue;
    const serve = serveStatic<Env>({ root, path: file });
    if (publicFiles.has(file)) routes.get(`/${file}`, serve);
    else routes.get(`/${file}`, async (c, next) => {
      c.header("Cache-Control", "private, no-store");
      c.header("Vary", "Cookie");
      return requireUser(c, next);
    }, serve);
  }

  const index = readFileSync(join(root, "index.html"), "utf8");
  routes.get("*", (c) => {
    // Do not expose build metadata, source files, stale chunks, or source maps via the SPA fallback.
    if (c.req.path.startsWith("/assets/") || c.req.path.startsWith("/logos/") || /(?:^|\/)\.|\.(?:js|css|map|json|tsx?|env)$/.test(c.req.path)) return c.notFound();
    return c.html(index);
  });
  return routes;
}
