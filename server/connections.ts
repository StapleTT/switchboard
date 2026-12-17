import { Hono } from "hono";
import { audit, run, type ProviderRow } from "./db.ts";
import { requireAdmin, requireUser, type Env } from "./auth.ts";
import { env } from "./env.ts";
import { readBody, validHost, validPort } from "./security.ts";
import { claudeCliArgs, claudeCliAuth } from "./providers/claude.ts";
import { completeAuthorization, listenForCallback, revoke, startAuthorization, type ChatgptConfig, type ChatgptSecret } from "./providers/chatgpt.ts";
import { cached, config, createLlama, providerRow, providerRows, refresh, saveConfig, saveSecret, secretOf, type ClaudeConfig, type LlamaFullConfig } from "./providers/index.ts";

// Everything the Connections screen shows. Secrets are reduced to booleans; they never reach the browser.
async function view(row: ProviderRow) {
  const live = cached(row);
  const base = { id: row.id, kind: row.kind, label: row.label, status: live.status, models: live.models, lastSeenAt: live.lastSeenAt, checkedAt: live.checkedAt };
  if (row.kind === "claude") {
    const cfg = config<ClaudeConfig>(row);
    const auth = await claudeCliAuth();
    return {
      ...base,
      enabled: cfg.enabled !== false,
      mode: cfg.mode === "api_key" ? "api_key" : "cli",
      defaultModel: cfg.defaultModel ?? null,
      plan: auth.plan,
      cliInstalled: auth.detail !== "not_installed",
      cliSignedIn: auth.status === "ready",
      hasApiKey: !!secretOf<{ apiKey?: string }>(row)?.apiKey,
      envApiKey: !!env.anthropicApiKey,
      command: ["claude", ...claudeCliArgs(cfg.defaultModel || "<model>")].map((a) => (a === "" || /\s/.test(a) ? JSON.stringify(a) : a)).join(" "),
    };
  }
  if (row.kind === "chatgpt") {
    const cfg = config<ChatgptConfig>(row);
    return { ...base, defaultModel: cfg.defaultModel ?? null, email: cfg.email ?? null, signedIn: !!row.secret_enc };
  }
  const cfg = config<LlamaFullConfig>(row);
  return {
    ...base, host: cfg.host, port: cfg.port, pollEnabled: !!row.poll_enabled, pollSeconds: cfg.pollSeconds || 30,
    hasApiKey: !!secretOf<{ apiKey?: string }>(row)?.apiKey,
  };
}

function parseLlama(b: any, partial: boolean): { cfg?: LlamaFullConfig; error?: string } {
  const host = String(b.host ?? "").trim();
  const port = Number(b.port);
  if (partial && b.host === undefined && b.port === undefined) return {};
  if (!validHost(host)) return { error: "Host must be a hostname or IP address only (no http://, no path)." };
  if (!validPort(port)) return { error: "Port must be a number from 1 to 65535." };
  return { cfg: { host, port } };
}

export const connectionRoutes = new Hono<Env>();
connectionRoutes.use("/api/providers/*", requireUser, requireAdmin);
connectionRoutes.use("/api/providers", requireUser, requireAdmin);

connectionRoutes.get("/api/providers", async (c) => c.json(await Promise.all(providerRows().map(view))));

connectionRoutes.post("/api/providers", async (c) => {
  const b = await readBody(c);
  const { cfg, error } = parseLlama(b, false);
  if (error || !cfg) return c.json({ error }, 400);
  const label = String(b.label || "llama.cpp").trim().slice(0, 60) || "llama.cpp";
  const apiKey = b.apiKey ? String(b.apiKey).slice(0, 500) : null;
  const id = createLlama(label, cfg, apiKey, b.pollEnabled !== false);
  audit(c.get("user").id, "provider.connected", id, { kind: "llama", host: cfg.host, port: cfg.port });
  await refresh(id).catch(() => {});
  return c.json(await view(providerRow(id)!));
});

connectionRoutes.patch("/api/providers/:id", async (c) => {
  const row = providerRow(c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  const b = await readBody(c);
  const actor = c.get("user").id;

  if (row.kind === "llama") {
    const { cfg, error } = parseLlama(b, true);
    if (error) return c.json({ error }, 400);
    const next = { ...config<LlamaFullConfig>(row), ...cfg };
    if (b.pollSeconds !== undefined) next.pollSeconds = Math.min(3600, Math.max(5, Number(b.pollSeconds) || 30));
    saveConfig(row.id, next);
    if (b.label) run("UPDATE providers SET label = ? WHERE id = ?", String(b.label).trim().slice(0, 60), row.id);
    if (b.pollEnabled !== undefined) run("UPDATE providers SET poll_enabled = ? WHERE id = ?", b.pollEnabled ? 1 : 0, row.id);
    if (b.apiKey !== undefined) saveSecret(row.id, b.apiKey ? { apiKey: String(b.apiKey).slice(0, 500) } : null);
    audit(actor, "provider.updated", row.id, { host: next.host, port: next.port, pollEnabled: b.pollEnabled });
  } else if (row.kind === "claude") {
    const cfg = config<ClaudeConfig>(row);
    if (b.mode === "cli" || b.mode === "api_key") cfg.mode = b.mode;
    if (typeof b.defaultModel === "string") cfg.defaultModel = b.defaultModel;
    if (typeof b.enabled === "boolean") {
      cfg.enabled = b.enabled;
      audit(actor, b.enabled ? "provider.connected" : "provider.disconnected", row.id);
    }
    if (b.apiKey !== undefined) saveSecret(row.id, b.apiKey ? { apiKey: String(b.apiKey).slice(0, 500) } : null);
    saveConfig(row.id, cfg);
  } else {
    const cfg = config<ChatgptConfig>(row);
    if (typeof b.defaultModel === "string") cfg.defaultModel = b.defaultModel;
    saveConfig(row.id, cfg);
  }
  await refresh(row.id, true).catch(() => {});
  return c.json(await view(providerRow(row.id)!));
});

connectionRoutes.delete("/api/providers/:id", async (c) => {
  const row = providerRow(c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  if (row.kind !== "llama") return c.json({ error: "Claude and ChatGPT can be disconnected, not deleted." }, 400);
  run("DELETE FROM providers WHERE id = ?", row.id);
  run("DELETE FROM user_model_access WHERE provider = ?", row.id);
  audit(c.get("user").id, "provider.disconnected", row.id, { kind: "llama", label: row.label });
  return c.json({ ok: true });
});

connectionRoutes.post("/api/providers/:id/test", async (c) => {
  const row = providerRow(c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  await refresh(row.id, true).catch(() => {});
  return c.json(await view(providerRow(row.id)!));
});

// ---- ChatGPT sign-in ------------------------------------------------------

async function finishChatgpt(callbackUrl: string, actorId: string) {
  const secret = await completeAuthorization(callbackUrl);
  const row = providerRow("chatgpt")!;
  saveConfig("chatgpt", { ...config<ChatgptConfig>(row), clientId: secret.clientId, email: secret.email });
  saveSecret("chatgpt", secret);
  audit(actorId, "provider.connected", "chatgpt", { email: secret.email });
  await refresh("chatgpt").catch(() => {});
}

connectionRoutes.get("/api/providers/chatgpt/oauth/start", (c) => {
  const row = providerRow("chatgpt")!;
  const cfg = config<ChatgptConfig>(row);
  const old = secretOf<ChatgptSecret>(row);
  const { url, hostId } = startAuthorization(cfg, old?.idToken ?? null);
  if (!cfg.hostId) saveConfig("chatgpt", { ...cfg, hostId });
  const actorId = c.get("user").id;
  // Send the browser back to the address the owner is actually using, not APP_URL.
  // (Referer keeps the https scheme behind a TLS proxy; the request URL is the fallback.)
  listenForCallback((u) => finishChatgpt(u, actorId), new URL(c.req.header("referer") || c.req.url).origin);
  return c.json({ url });
});

// Fallback when the browser isn't on this machine: the owner pastes the 127.0.0.1 URL it landed on.
connectionRoutes.post("/api/providers/chatgpt/oauth/callback", async (c) => {
  const b = await readBody(c);
  try {
    await finishChatgpt(String(b.url || ""), c.get("user").id);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
  return c.json(await view(providerRow("chatgpt")!));
});

connectionRoutes.post("/api/providers/chatgpt/signout", async (c) => {
  const row = providerRow("chatgpt")!;
  const secret = secretOf<ChatgptSecret>(row);
  if (secret) await revoke(secret);
  saveSecret("chatgpt", null);
  audit(c.get("user").id, "provider.disconnected", "chatgpt");
  await refresh("chatgpt").catch(() => {});
  return c.json(await view(providerRow("chatgpt")!));
});
