import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { randomUUID } from "node:crypto";
import { all, audit, get, run, type MessageRow, type UserRow } from "./db.ts";
import { isAdmin, requireUser, type Env } from "./auth.ts";
import { rateLimited, readBody } from "./security.ts";
import { adapterFor, config, insertModelNotices, isEnabled, liveStatus, providerRow, providerRows, refresh, type ClaudeConfig, type LiveProvider } from "./providers/index.ts";
import { ProviderError, type ChatMessage, type SendStats } from "./providers/types.ts";
import { flagged, WITHHELD } from "./moderation.ts";

// ---- access ---------------------------------------------------------------

export type Access = { provider: string; model: string }[];

export const accessOf = (userId: string) =>
  all<{ provider: string; model: string }>("SELECT provider, model FROM user_model_access WHERE user_id = ? ORDER BY provider, model", userId);

export function canUse(user: UserRow, provider: string, model: string): boolean {
  if (isAdmin(user)) return true;
  return !!get("SELECT 1 FROM user_model_access WHERE user_id = ? AND provider = ? AND (model = ? OR model = '*')", user.id, provider, model);
}

// What this user may pick right now, merged with live provider status.
export function modelsFor(user: UserRow): LiveProvider[] {
  const live = liveStatus();
  if (isAdmin(user)) return live;
  const access = accessOf(user.id);
  return live.flatMap((p) => {
    const rows = access.filter((a) => a.provider === p.id);
    if (!rows.length) return [];
    if (rows.some((r) => r.model === "*")) return [p];
    const allowed = new Set(rows.map((r) => r.model));
    return [{ ...p, models: p.models.filter((m) => allowed.has(m.id)) }];
  });
}

// ---- active streams (so revoke/expiry can cut them) -----------------------

const streams = new Map<string, Map<string, AbortController>>(); // userId -> conversationId -> ctrl

export function cutStreams(userId: string) {
  for (const ctrl of streams.get(userId)?.values() || []) ctrl.abort("revoked");
}

// ---- limits ---------------------------------------------------------------

// A model stuck in a loop must not run forever: these end any reply, from any provider.
export const MAX_REPLY_CHARS = 200_000;
const MAX_REPLY_MS = 10 * 60_000;
const MAX_STREAMS_PER_USER = 2;

// ---- helpers --------------------------------------------------------------

const prefs = (u: UserRow) => JSON.parse(u.prefs_json || "{}") as { theme?: string; provider?: string; model?: string };

function ownConversation(user: UserRow, id: string) {
  return get<{ id: string; title: string; created_at: number; updated_at: number }>(
    "SELECT id, title, created_at, updated_at FROM conversations WHERE id = ? AND user_id = ?", id, user.id);
}

// User/assistant turns only, failed replies dropped, consecutive same-role turns merged
// (some llama.cpp chat templates reject non-alternating roles).
// For Claude and ChatGPT (`screen`), turns that fail the abuse screen are replaced with a placeholder.
export function buildHistory(rows: Pick<MessageRow, "role" | "content" | "error">[], screen = false): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const row of rows) {
    if (row.role === "notice" || row.error || !row.content) continue;
    const content = screen && flagged(row.content, row.role === "user" ? "person" : "reply") ? WITHHELD : row.content;
    const last = out[out.length - 1];
    if (last && last.role === row.role) last.content += `\n\n${content}`;
    else out.push({ role: row.role, content });
  }
  return out;
}

function localMidnight() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// ---- routes ---------------------------------------------------------------

export const chatRoutes = new Hono<Env>();
chatRoutes.use("/api/*", requireUser);

chatRoutes.get("/api/me", (c) => {
  const u = c.get("user");
  return c.json({
    id: u.id, username: u.username, displayName: u.display_name, role: u.role,
    isTemporary: !!u.is_temporary, expiresAt: u.expires_at, prefs: prefs(u),
  });
});

chatRoutes.patch("/api/me", async (c) => {
  const u = c.get("user");
  const body = await readBody(c);
  const p = prefs(u);
  if (body.theme === "light" || body.theme === "dark") p.theme = body.theme;
  run("UPDATE users SET prefs_json = ? WHERE id = ?", JSON.stringify(p), u.id);
  return c.json({ ok: true });
});

chatRoutes.get("/api/models", (c) => {
  const u = c.get("user");
  const p = prefs(u);
  const claude = providerRow("claude");
  return c.json({
    providers: modelsFor(u),
    defaults: { provider: p.provider ?? "claude", model: p.model ?? (claude ? config<ClaudeConfig>(claude).defaultModel : null) },
  });
});

chatRoutes.post("/api/models/refresh", async (c) => {
  const u = c.get("user");
  if (rateLimited(`refresh:${u.id}`, 20, 60_000)) return c.json({ providers: modelsFor(u) });
  const body = await readBody(c);
  const visible = new Set(modelsFor(u).map((p) => p.id));
  const ids = providerRows().filter((r) => isEnabled(r) && visible.has(r.id) && (!body.provider || body.provider === r.id)).map((r) => r.id);
  await Promise.all(ids.map((id) => refresh(id).catch(() => {})));
  return c.json({ providers: modelsFor(u) });
});

chatRoutes.get("/api/conversations", (c) =>
  c.json(all("SELECT id, title, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200", c.get("user").id)),
);

chatRoutes.post("/api/conversations", async (c) => {
  const body = await readBody(c);
  const id = randomUUID();
  const now = Date.now();
  const title = String(body.title || "New chat").trim().slice(0, 120) || "New chat";
  run("INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?,?,?,?,?)", id, c.get("user").id, title, now, now);
  return c.json({ id, title, updated_at: now });
});

chatRoutes.get("/api/conversations/:id", (c) => {
  const conv = ownConversation(c.get("user"), c.req.param("id"));
  if (!conv) return c.json({ error: "Not found" }, 404);
  const messages = all<MessageRow>("SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid", conv.id);
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  return c.json({ ...conv, messages, selection: lastUser ? { provider: lastUser.provider, model: lastUser.model } : null });
});

chatRoutes.patch("/api/conversations/:id", async (c) => {
  const conv = ownConversation(c.get("user"), c.req.param("id"));
  if (!conv) return c.json({ error: "Not found" }, 404);
  const title = String((await readBody(c)).title || "").trim().slice(0, 120);
  if (!title) return c.json({ error: "Title can't be empty" }, 400);
  run("UPDATE conversations SET title = ? WHERE id = ?", title, conv.id);
  return c.json({ ok: true });
});

chatRoutes.delete("/api/conversations/:id", (c) => {
  const conv = ownConversation(c.get("user"), c.req.param("id"));
  if (!conv) return c.json({ error: "Not found" }, 404);
  streams.get(c.get("user").id)?.get(conv.id)?.abort("deleted");
  run("DELETE FROM conversations WHERE id = ?", conv.id);
  return c.json({ ok: true });
});

chatRoutes.post("/api/conversations/:id/stop", (c) => {
  streams.get(c.get("user").id)?.get(c.req.param("id"))?.abort("stopped");
  return c.json({ ok: true });
});

chatRoutes.post("/api/conversations/:id/messages", async (c) => {
  const user = c.get("user");
  const conv = ownConversation(user, c.req.param("id"));
  if (!conv) return c.json({ error: "Not found" }, 404);
  const body = await readBody(c);
  const provider = String(body.provider || "");
  const model = String(body.model || "");
  const retry = body.retry === true;
  const content = String(body.content || "").trim();
  if (!retry && !content) return c.json({ error: "Message is empty" }, 400);
  if (content.length > 100_000) return c.json({ error: "Message is too long" }, 400);

  // Authorization is checked here on every send; the client's menu is never trusted.
  if (!canUse(user, provider, model)) return c.json({ error: "You don't have access to that model." }, 403);
  const row = providerRow(provider);
  if (!row || !isEnabled(row)) return c.json({ error: "That provider isn't connected." }, 409);
  if (streams.get(user.id)?.has(conv.id)) return c.json({ error: "A reply is already streaming in this chat." }, 409);
  if ((streams.get(user.id)?.size ?? 0) >= MAX_STREAMS_PER_USER)
    return c.json({ error: `Wait for your other chats to finish: at most ${MAX_STREAMS_PER_USER} replies at a time.` }, 429);
  // Claude and ChatGPT run on the owner's accounts; their usage policies apply.
  const cloud = row.kind !== "llama";
  if (cloud && content && flagged(content, "person")) {
    audit(user.id, "message.blocked", provider, { conversation: conv.id });
    return c.json({ error: `Not sent: this message contains a slur, which ${row.kind === "claude" ? "Claude" : "ChatGPT"}'s usage policy doesn't allow. Local models aren't filtered.`, code: "blocked" }, 400);
  }

  if (rateLimited(`send:${user.id}`, 30, 5 * 60_000)) return c.json({ error: "Slow down: 30 messages per 5 minutes." }, 429);
  if (user.daily_message_cap != null && !retry) {
    const n = get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.user_id = ? AND m.role = 'user' AND m.created_at >= ?`, user.id, localMidnight())!.n;
    if (n >= user.daily_message_cap)
      return c.json({ error: `You've reached your limit of ${user.daily_message_cap} messages today. It resets at midnight.`, code: "cap" }, 429);
  }

  if (row.kind === "llama") {
    const live = await refresh(provider).catch(() => null);
    const host = live?.host || "the server";
    if (!live || live.status === "offline" || live.status === "error")
      return c.json({ error: `llama.cpp at ${host} isn't responding.`, code: "offline" }, 409);
    if (live.status === "loading") return c.json({ error: "The server is loading a model.", code: "loading" }, 409);
    if (!live.models.some((m) => m.id === model)) {
      insertModelNotices(row, live.models);
      return c.json({ error: "That model is no longer on the server.", code: "model_gone" }, 409);
    }
  }

  const now = Date.now();
  if (retry) {
    const last = get<MessageRow>("SELECT * FROM messages WHERE conversation_id = ? AND role != 'notice' ORDER BY created_at DESC, rowid DESC LIMIT 1", conv.id);
    if (last?.role === "assistant" && last.error) run("DELETE FROM messages WHERE id = ?", last.id);
    else if (last?.role !== "user") return c.json({ error: "Nothing to retry." }, 400);
  } else {
    run("INSERT INTO messages (id, conversation_id, role, content, provider, model, created_at) VALUES (?,?,?,?,?,?,?)",
      randomUUID(), conv.id, "user", content, provider, model, now);
    const isFirst = get<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND role = 'user'", conv.id)!.n === 1;
    if (isFirst && conv.title === "New chat") run("UPDATE conversations SET title = ? WHERE id = ?", content.replace(/\s+/g, " ").slice(0, 60), conv.id);
  }
  run("UPDATE conversations SET updated_at = ? WHERE id = ?", now, conv.id);
  run("UPDATE users SET prefs_json = json_set(prefs_json, '$.provider', ?, '$.model', ?) WHERE id = ?", provider, model, user.id);

  const history = buildHistory(all<MessageRow>("SELECT role, content, error FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid", conv.id), cloud);
  const ctrl = new AbortController();
  const mine = streams.get(user.id) ?? new Map();
  streams.set(user.id, mine);
  mine.set(conv.id, ctrl);
  // A temporary login's stream is cut the moment the login ends.
  const expiryTimer = user.is_temporary ? setTimeout(() => ctrl.abort("expired"), Math.max(0, user.expires_at! - Date.now())) : null;
  const slowTimer = setTimeout(() => ctrl.abort("too_slow"), MAX_REPLY_MS);

  return streamSSE(c, async (sse) => {
    sse.onAbort(() => ctrl.abort("client"));
    const started = Date.now();
    let firstAt = 0;
    let text = "";
    const stats: SendStats = {};
    let error: ProviderError | null = null;
    try {
      for await (const chunk of adapterFor(row).send({ history, model, signal: ctrl.signal, report: (s) => Object.assign(stats, s) })) {
        if (ctrl.signal.aborted) break;
        firstAt ||= Date.now();
        text += chunk;
        if (text.length > MAX_REPLY_CHARS) { ctrl.abort("too_long"); break; }
        await sse.writeSSE({ event: "delta", data: JSON.stringify({ text: chunk }) });
      }
    } catch (e) {
      error = e instanceof ProviderError ? e : new ProviderError((e as Error).message || "Unknown error");
    } finally {
      if (expiryTimer) clearTimeout(expiryTimer);
      clearTimeout(slowTimer);
      mine.delete(conv.id);
    }

    const reason = ctrl.signal.aborted ? String(ctrl.signal.reason) : null;
    if (reason === "expired" || reason === "revoked") error = new ProviderError("Your login has ended.", false);
    // Cut-off replies are saved with an error, so they stay out of the history sent to the next model.
    if (reason === "too_long") error = new ProviderError(`Stopped: the reply passed ${MAX_REPLY_CHARS.toLocaleString("en-US")} characters. The model may be stuck in a loop.`, false);
    if (reason === "too_slow") error = new ProviderError(`Stopped: the reply ran longer than ${MAX_REPLY_MS / 60_000} minutes.`, false);
    if (!error && !text && !reason) error = new ProviderError("The model returned an empty reply.");
    if (!text && reason && !error) return; // stopped before anything arrived: nothing to keep
    if (!get("SELECT 1 FROM conversations WHERE id = ?", conv.id)) return; // chat deleted mid-reply

    const end = Date.now();
    const genSecs = firstAt ? (end - firstAt) / 1000 : 0;
    const tps = stats.tokensPerSec ?? (stats.outputTokens && genSecs > 0.2 ? stats.outputTokens / genSecs : null);
    const msg: MessageRow = {
      id: randomUUID(), conversation_id: conv.id, role: "assistant", content: text, provider, model,
      latency_ms: end - started, tokens_per_sec: tps ? Math.round(tps * 10) / 10 : null,
      error: error?.message ?? null, created_at: end,
    };
    run("INSERT INTO messages (id, conversation_id, role, content, provider, model, latency_ms, tokens_per_sec, error, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      msg.id, msg.conversation_id, msg.role, msg.content, msg.provider, msg.model, msg.latency_ms, msg.tokens_per_sec, msg.error, msg.created_at);
    run("UPDATE conversations SET updated_at = ? WHERE id = ?", end, conv.id);
    if (sse.aborted) return;
    if (error) await sse.writeSSE({ event: "error", data: JSON.stringify({ message: error.message, retryable: error.retryable, saved: msg }) });
    else await sse.writeSSE({ event: "done", data: JSON.stringify({ message: msg }) });
  });
});
