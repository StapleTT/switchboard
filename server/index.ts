import { env } from "./env.ts";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { existsSync, readFileSync } from "node:fs";
import { authRoutes, bootstrapOwner, type Env } from "./auth.ts";
import { chatRoutes } from "./chat.ts";
import { userRoutes } from "./users.ts";
import { connectionRoutes } from "./connections.ts";
import { ensureDefaultProviders, startPoller } from "./providers/index.ts";

const app = new Hono<Env>();

app.use(secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"],
    imgSrc: ["'self'", "data:"],
    fontSrc: ["'self'", "data:"],
    styleSrc: ["'self'", "'unsafe-inline'"],
    connectSrc: ["'self'"],
    objectSrc: ["'none'"],
    frameAncestors: ["'none'"],
  },
}));
// CSRF: mutating requests from a browser must come from our own origin (plus SameSite=Lax cookies).
app.use("/api/*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    const site = c.req.header("sec-fetch-site");
    if ((origin && origin !== env.appUrl) || (site && site !== "same-origin")) return c.json({ error: "Cross-site request blocked" }, 403);
  }
  await next();
});

app.route("/", authRoutes);
app.route("/", userRoutes);
app.route("/", connectionRoutes);
app.route("/", chatRoutes);
app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

// Built frontend; every other path is the single-page app.
if (existsSync("dist/index.html")) {
  const index = readFileSync("dist/index.html", "utf8");
  app.use("/*", serveStatic({ root: "./dist" }));
  app.get("*", (c) => c.html(index));
}

ensureDefaultProviders();
bootstrapOwner();
// Run beside a live server (e.g. `docker compose exec`): print the setup link and leave.
if (process.argv.includes("--reset-owner-password")) process.exit(0);
startPoller();

serve({ fetch: app.fetch, port: env.port, hostname: "0.0.0.0" }, () => console.log(`Switchboard listening on 0.0.0.0:${env.port} (public URL ${env.appUrl})`))
  .on("error", (e: NodeJS.ErrnoException) => {
    console.error(e.code === "EADDRINUSE" ? `Port ${env.port} is already in use. Set PORT in .env to a free port.` : e);
    process.exit(1);
  });
