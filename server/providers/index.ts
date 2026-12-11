import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { all, audit, get, run, type ProviderRow } from "../db.ts";
import { env } from "../env.ts";
import { decrypt, encrypt } from "../security.ts";
import { claudeAdapter, claudeCliAuth } from "./claude.ts";
import { chatgptAdapter, type ChatgptConfig, type ChatgptSecret } from "./chatgpt.ts";
import { llamaAdapter, type LlamaConfig } from "./llama.ts";
import type { ModelInfo, ProviderAdapter, ProviderStatus } from "./types.ts";

export interface ClaudeConfig { mode?: "cli" | "api_key"; defaultModel?: string; enabled?: boolean }
export interface LlamaFullConfig extends LlamaConfig { pollSeconds?: number }

export interface LiveProvider {
  id: string;
  kind: ProviderRow["kind"];
  label: string;
  status: ProviderStatus;
  models: ModelInfo[];
  lastSeenAt: number | null;
  checkedAt: number;
  host?: string; // llama: host:port
}

// Model lists for Claude and ChatGPT live in models.json so they can change without code edits.
export function configModels(kind: "claude" | "chatgpt"): ModelInfo[] {
  try {
    return JSON.parse(readFileSync(env.modelsFile, "utf8"))[kind] || [];
  } catch {
    return [];
  }
}

export const config = <T>(row: ProviderRow) => JSON.parse(row.config_json || "{}") as T;
export const secretOf = <T>(row: ProviderRow) => decrypt<T>(row.secret_enc);
export const providerRow = (id: string) => get<ProviderRow>("SELECT * FROM providers WHERE id = ?", id);
export const providerRows = () => all<ProviderRow>("SELECT * FROM providers ORDER BY kind = 'llama', created_at");

export function saveSecret(id: string, secret: unknown | null) {
  run("UPDATE providers SET secret_enc = ? WHERE id = ?", secret == null ? null : encrypt(secret), id);
}
export function saveConfig(id: string, cfg: unknown) {
  run("UPDATE providers SET config_json = ? WHERE id = ?", JSON.stringify(cfg), id);
}

export function ensureDefaultProviders() {
  const now = Date.now();
  run("INSERT OR IGNORE INTO providers (id, kind, label, config_json, created_at) VALUES ('claude','claude','Claude',?,?)",
    JSON.stringify({ mode: "cli", enabled: true, defaultModel: "claude-sonnet-5-5" }), now);
  run("INSERT OR IGNORE INTO providers (id, kind, label, config_json, created_at) VALUES ('chatgpt','chatgpt','ChatGPT',?,?)",
    JSON.stringify({}), now + 1);
}

export function createLlama(label: string, cfg: LlamaFullConfig, apiKey: string | null, pollEnabled: boolean): string {
  const id = `llama:${randomUUID()}`;
  run("INSERT INTO providers (id, kind, label, config_json, secret_enc, poll_enabled, created_at) VALUES (?,?,?,?,?,?,?)",
    id, "llama", label, JSON.stringify(cfg), apiKey ? encrypt({ apiKey }) : null, pollEnabled ? 1 : 0, Date.now());
  return id;
}

export function adapterFor(row: ProviderRow): ProviderAdapter {
  if (row.kind === "llama") {
    return llamaAdapter(row.id, config<LlamaConfig>(row), secretOf<{ apiKey?: string }>(row)?.apiKey || null);
  }
  if (row.kind === "claude") {
    const cfg = config<ClaudeConfig>(row);
    const key = secretOf<{ apiKey?: string }>(row)?.apiKey || env.anthropicApiKey || null;
    return claudeAdapter({ mode: cfg.mode === "api_key" ? "api_key" : "cli", apiKey: key, models: configModels("claude") });
  }
  return chatgptAdapter({
    getSecret: () => secretOf<ChatgptSecret>(providerRow("chatgpt")!),
    saveSecret: (s) => saveSecret("chatgpt", s),
    fallbackModels: configModels("chatgpt"),
  });
}

// ---- live status cache ----------------------------------------------------

const cache = new Map<string, LiveProvider>();
const inflight = new Map<string, Promise<LiveProvider>>();

export function isEnabled(row: ProviderRow) {
  return row.kind !== "claude" || config<ClaudeConfig>(row).enabled !== false;
}

function fromRow(row: ProviderRow): LiveProvider {
  const cfg = config<LlamaConfig>(row);
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    status: (row.last_status as ProviderStatus) || "offline",
    models: row.last_models_json ? JSON.parse(row.last_models_json) : [],
    lastSeenAt: row.last_seen_at,
    checkedAt: 0,
    host: row.kind === "llama" ? `${cfg.host}:${cfg.port}` : undefined,
  };
}

export function cached(row: ProviderRow): LiveProvider {
  const c = cache.get(row.id);
  return c ? { ...c, label: row.label } : fromRow(row);
}

// Probe one provider now. Concurrent callers share one probe.
export function refresh(id: string, freshAuth = false): Promise<LiveProvider> {
  const existing = inflight.get(id);
  if (existing) return existing;
  const p = (async () => {
    const row = providerRow(id);
    if (!row) throw new Error("unknown provider");
    const prev = cached(row);
    let status: ProviderStatus;
    let models: ModelInfo[];
    if (row.kind === "llama") {
      const probe = await (adapterFor(row) as ReturnType<typeof llamaAdapter>).probe();
      status = probe.status;
      // Keep the last good list while offline so the UI can say what was loaded.
      models = probe.status === "ready" ? probe.models : prev.models;
    } else {
      if (row.kind === "claude" && freshAuth) await claudeCliAuth(true);
      const a = adapterFor(row);
      status = await a.status().catch(() => "error" as const);
      models = await a.listModels().catch(() => prev.models);
    }
    const now = Date.now();
    const live: LiveProvider = { ...fromRow(row), status, models, checkedAt: now, lastSeenAt: status === "ready" ? now : row.last_seen_at };
    run("UPDATE providers SET last_status = ?, last_seen_at = ?, last_models_json = ? WHERE id = ?",
      status, live.lastSeenAt, JSON.stringify(models), id);
    cache.set(id, live);
    if (row.kind === "llama" && status === "ready") detectModelChange(row, prev.models, models);
    return live;
  })().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

const idsOf = (ms: ModelInfo[], loadedOnly: boolean) =>
  ms.filter((m) => !loadedOnly || m.state === "loaded").map((m) => m.id).sort().join("\n");

function detectModelChange(row: ProviderRow, before: ModelInfo[], after: ModelInfo[]) {
  if (idsOf(before, true) === idsOf(after, true) && idsOf(before, false) === idsOf(after, false)) return;
  if (before.length) audit(null, "provider.model_changed", row.id, { before: idsOf(before, true).split("\n"), after: idsOf(after, true).split("\n") });
  insertModelNotices(row, after);
}

// A conversation whose last reply on this server came from a model the server no longer offers
// gets a notice naming what it has now. (In router mode an unloaded model still loads on demand,
// so only models that left the list count.)
export function insertModelNotices(row: ProviderRow, models: ModelInfo[]) {
  const now = models.find((m) => m.state === "loaded") || models[0];
  if (!now) return;
  const offered = new Set(models.map((m) => m.id));
  const stale = all<{ conversation_id: string; model: string; created_at: number }>(
    `SELECT m.conversation_id, m.model, m.created_at FROM messages m
     WHERE m.id = (SELECT id FROM messages WHERE conversation_id = m.conversation_id AND role = 'assistant'
                   AND provider = ? AND error IS NULL ORDER BY created_at DESC LIMIT 1)`,
    row.id,
  );
  for (const s of stale) {
    if (offered.has(s.model)) continue;
    const already = get("SELECT 1 FROM messages WHERE conversation_id = ? AND role = 'notice' AND provider = ? AND model = ? AND created_at > ?",
      s.conversation_id, row.id, now.id, s.created_at);
    if (already) continue;
    run("INSERT INTO messages (id, conversation_id, role, content, provider, model, created_at) VALUES (?,?,?,?,?,?,?)",
      randomUUID(), s.conversation_id, "notice",
      `The llama.cpp server now has ${now.label} loaded. Your next llama.cpp message will use it.`,
      row.id, now.id, Date.now());
    run("UPDATE conversations SET updated_at = ? WHERE id = ?", Date.now(), s.conversation_id);
  }
}

// Serve cached status; kick a background refresh when it's stale. Never blocks on slow backends.
export function liveStatus(maxAgeMs = 60_000): LiveProvider[] {
  return providerRows().filter(isEnabled).map((row) => {
    const c = cached(row);
    if (Date.now() - c.checkedAt > maxAgeMs) refresh(row.id).catch(() => {});
    return c;
  });
}

export function startPoller() {
  for (const row of providerRows()) if (row.kind !== "llama") refresh(row.id).catch(() => {});
  const lastPoll = new Map<string, number>();
  const tick = () => {
    for (const row of providerRows()) {
      if (row.kind !== "llama" || !row.poll_enabled) continue;
      const every = (config<LlamaFullConfig>(row).pollSeconds || 30) * 1000;
      if (Date.now() - (lastPoll.get(row.id) || 0) < every) continue;
      lastPoll.set(row.id, Date.now());
      refresh(row.id).catch(() => {});
    }
  };
  tick();
  setInterval(tick, 5000).unref();
}
