export type Kind = "claude" | "chatgpt" | "llama";
export type Status = "ready" | "loading" | "offline" | "signed_out" | "error";
export interface ModelInfo { id: string; label: string; state?: "loaded" | "unloaded" | "loading" }
export interface LiveProvider {
  id: string; kind: Kind; label: string; status: Status; models: ModelInfo[];
  lastSeenAt: number | null; checkedAt: number; host?: string;
}
export interface Me {
  id: string; username: string | null; displayName: string; role: "owner" | "admin" | "member" | "guest";
  isTemporary: boolean; expiresAt: number | null; prefs: { theme?: string };
}
export interface Message {
  id: string; conversation_id: string; role: "user" | "assistant" | "notice"; content: string;
  provider: string | null; model: string | null; latency_ms: number | null; tokens_per_sec: number | null;
  error: string | null; created_at: number;
}
export interface ConversationSummary { id: string; title: string; updated_at: number }
export interface Conversation extends ConversationSummary {
  messages: Message[]; selection: { provider: string; model: string } | null;
}
export interface Selection { provider: string; model: string }

export class ApiError extends Error {
  status: number; code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function onUnauthorized(code?: string) {
  if (location.pathname !== "/signin") location.href = code === "expired" ? "/signin?error=expired" : "/signin";
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(path, {
    method: opts.method || (opts.body !== undefined ? "POST" : "GET"),
    headers: opts.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) onUnauthorized(data.code);
  if (!r.ok) throw new ApiError(data.error || `Request failed (${r.status})`, r.status, data.code);
  return data as T;
}

// POSTs a message and reads the SSE reply. Events: delta, done, error, notice.
export async function streamMessage(
  conversationId: string,
  body: { content?: string; provider: string; model: string; retry?: boolean },
  on: { delta(text: string): void; done(msg: Message): void; error(message: string, retryable: boolean): void },
  signal: AbortSignal,
) {
  const r = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok || !r.body) {
    const data = await r.json().catch(() => ({}));
    if (r.status === 401) onUnauthorized(data.code);
    throw new ApiError(data.error || `Request failed (${r.status})`, r.status, data.code);
  }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (!data) continue;
      const d = JSON.parse(data);
      if (event === "delta") on.delta(d.text);
      else if (event === "done") on.done(d.message);
      else if (event === "error") on.error(d.message, d.retryable);
    }
  }
}

export const providerName = (p: { kind: Kind; label: string } | undefined, id?: string | null) =>
  p ? (p.kind === "llama" ? p.label : p.kind === "claude" ? "Claude" : "ChatGPT") : id?.startsWith("llama:") ? "llama.cpp" : id === "chatgpt" ? "ChatGPT" : "Claude";

export const kindOf = (id: string | null | undefined): Kind => (id?.startsWith("llama:") ? "llama" : id === "chatgpt" ? "chatgpt" : "claude");

export const modelLabel = (providers: LiveProvider[], provider: string | null, model: string | null) => {
  const m = providers.find((p) => p.id === provider)?.models.find((x) => x.id === model);
  if (m) return m.label;
  return model ? (kindOf(provider) === "llama" ? model.split(/[\\/]/).pop()!.replace(/\.gguf$/i, "") : model) : "";
};

export function fmtDate(ms: number, withTime = true) {
  return new Date(ms).toLocaleString(undefined, {
    month: "short", day: "numeric", ...(withTime ? { hour: "numeric", minute: "2-digit" } : {}),
  });
}

export function ago(ms: number | null) {
  if (!ms) return "never";
  const s = (Date.now() - ms) / 1000;
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`;
  if (s < 129600) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago`;
}
