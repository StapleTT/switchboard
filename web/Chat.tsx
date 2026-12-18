import { useCallback, useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  api, ApiError, fmtDate, kindOf, modelLabel, providerName, streamMessage,
  type Conversation, type ConversationSummary, type LiveProvider, type Me, type Message, type Selection,
} from "./api.ts";
import { ModelMenu } from "./ModelMenu.tsx";
import { Brand, Icon, Link, navigate, ProviderMark, useTheme, WaitDots } from "./ui.tsx";

type ModelsResponse = { providers: LiveProvider[]; defaults: { provider: string; model: string | null } };

// Keep the pick if it is still valid; follow a llama.cpp server to whatever it has loaded now.
function settle(providers: LiveProvider[], sel: Selection | null): Selection | null {
  const p = providers.find((x) => x.id === sel?.provider);
  if (p && sel) {
    if (p.kind === "llama" && p.status !== "ready") return sel;
    if (p.models.some((m) => m.id === sel.model)) return sel;
    const next = p.models.find((m) => m.state === "loaded") || p.models[0];
    if (next) return { provider: p.id, model: next.id };
  }
  const q = providers.find((x) => x.status === "ready" && x.models.length) || providers.find((x) => x.models.length);
  return q ? { provider: q.id, model: q.models[0].id } : null;
}

function Sidebar({ me, conversations, activeId, onDelete }: {
  me: Me; conversations: ConversationSummary[]; activeId: string | null; onDelete: (c: ConversationSummary) => void;
}) {
  const [theme, toggleTheme] = useTheme();
  const admin = me.role === "owner" || me.role === "admin";
  return (
    <nav className="sidebar" aria-label="Main">
      <Brand />
      <button className="btn-primary new-chat" onClick={() => navigate("/")}><Icon name="plus" />New chat</button>
      <h2 className="side-label" id="recent-label">Recent</h2>
      <ul className="recent" aria-labelledby="recent-label">
        {conversations.map((c) => (
          <li key={c.id} className="recent-item">
            <Link to={`/c/${c.id}`} className="nav-item" aria-current={c.id === activeId ? "page" : undefined}><span>{c.title}</span></Link>
            <button className="recent-delete" aria-label={`Delete ${c.title}`} title="Delete" onClick={() => onDelete(c)}><Icon name="trash" size={16} /></button>
          </li>
        ))}
        {!conversations.length && <li className="muted small" style={{ padding: "4px 10px" }}>No chats yet</li>}
      </ul>
      <div className="side-bottom">
        {me.isTemporary && me.expiresAt && <p className="muted small" style={{ margin: "0 10px 6px" }}>Guest access until {fmtDate(me.expiresAt)}</p>}
        {admin && <Link to="/users" className="nav-item"><Icon name="users" /><span>Users &amp; access</span></Link>}
        {admin && <Link to="/connections" className="nav-item"><Icon name="plug" /><span>Connections</span></Link>}
        {!me.isTemporary && <Link to="/password" className="nav-item"><Icon name="lock" /><span>Change password</span></Link>}
        <button className="nav-item" onClick={toggleTheme}><Icon name={theme === "dark" ? "sun" : "moon"} /><span>{theme === "dark" ? "Light mode" : "Dark mode"}</span></button>
        <button className="nav-item" onClick={() => api("/api/auth/logout", { body: {} }).finally(() => (location.href = "/signin"))}>
          <Icon name="logout" /><span>Sign out</span>
        </button>
      </div>
    </nav>
  );
}

function AssistantMessage({ m, providers, streaming, onRetry }: { m: Message; providers: LiveProvider[]; streaming?: boolean; onRetry?: () => void }) {
  const p = providers.find((x) => x.id === m.provider);
  const kind = kindOf(m.provider);
  const timing = kind === "llama" && m.tokens_per_sec ? `${Math.round(m.tokens_per_sec)} tok/s` : m.latency_ms ? `${(m.latency_ms / 1000).toFixed(1)}s` : "";
  return (
    <article className={`msg-assistant${streaming ? " enter" : ""}`} aria-label={`Reply from ${providerName(p, m.provider)}`}>
      <div className="msg-label">
        <ProviderMark kind={kind} />
        <b>{providerName(p, m.provider)}</b>
        <span className={`muted${kind === "llama" ? " mono small" : ""}`}>{modelLabel(providers, m.provider, m.model)}</span>
        {timing && <span className="muted">· {timing}</span>}
      </div>
      {m.content && (
        <div className={`msg-body${streaming ? " cursor" : ""}`}>
          <Markdown>{m.content}</Markdown>
        </div>
      )}
      {streaming && !m.content && <div className="msg-body waiting"><WaitDots label="Waiting for reply" /></div>}
      {m.error && (
        <div className="msg-error" role="alert">
          <span>{m.error}</span>
          {onRetry && <button className="btn-small" onClick={onRetry}><Icon name="refresh" size={14} />Retry</button>}
        </div>
      )}
    </article>
  );
}

export function Chat({ me, conversationId }: { me: Me; conversationId: string | null }) {
  const [providers, setProviders] = useState<LiveProvider[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [conv, setConv] = useState<Conversation | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [text, setText] = useState("");
  const [streaming, setStreaming] = useState<Message | null>(null);
  const [barError, setBarError] = useState("");
  const [queued, setQueued] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  const skipLoad = useRef<string | null>(null);
  const defaults = useRef<Selection | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  const loadConversations = useCallback(() => api<ConversationSummary[]>("/api/conversations").then(setConversations).catch(() => {}), []);
  const loadConv = useCallback(async (id: string) => {
    const c = await api<Conversation>(`/api/conversations/${id}`);
    setConv(c);
    return c;
  }, []);

  const applyModels = useCallback((r: { providers: LiveProvider[] }) => {
    setProviders(r.providers);
    setSelection((sel) => {
      const next = settle(r.providers, sel ?? defaults.current);
      // The server noticed a model swap: pull in the notice it added to this chat.
      if (sel && next && next.model !== sel.model && conversationIdRef.current) loadConv(conversationIdRef.current).catch(() => {});
      return next;
    });
  }, [loadConv]);
  const conversationIdRef = useRef(conversationId);
  conversationIdRef.current = conversationId;

  const refreshModels = useCallback((provider?: string) =>
    api<{ providers: LiveProvider[] }>("/api/models/refresh", { body: { provider } }).then(applyModels).catch(() => {}), [applyModels]);

  // Initial load + cached status every 30 s (the server polls llama.cpp itself).
  useEffect(() => {
    loadConversations();
    const get = () => api<ModelsResponse>("/api/models").then((r) => {
      if (r.defaults.model) defaults.current = { provider: r.defaults.provider, model: r.defaults.model };
      applyModels(r);
    }).catch(() => {});
    get();
    const t = setInterval(get, 30_000);
    return () => clearInterval(t);
  }, [applyModels, loadConversations]);

  // Open conversation.
  useEffect(() => {
    setBarError("");
    setEditingTitle(false);
    if (!conversationId) { setConv(null); return; }
    if (skipLoad.current === conversationId) { skipLoad.current = null; return; }
    loadConv(conversationId)
      .then((c) => { if (c.selection) setSelection((s) => (providers.length ? settle(providers, c.selection) : c.selection) ?? s); })
      .catch(() => navigate("/"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, loadConv]);

  const current = providers.find((p) => p.id === selection?.provider);
  const blocked = current?.kind === "llama" && current.status !== "ready";
  const loading = current?.kind === "llama" && current.status === "loading";

  // While the selected llama.cpp server is loading, check every 5 s.
  useEffect(() => {
    if (!loading || !current) return;
    const t = setInterval(() => refreshModels(current.id), 5000);
    return () => clearInterval(t);
  }, [loading, current?.id, refreshModels]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the view pinned to the bottom while text streams in.
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 200) el.scrollTop = el.scrollHeight;
  }, [conv?.messages.length, streaming?.content]);

  async function run(body: { content?: string; retry?: boolean }, sel: Selection) {
    setBarError("");
    let c = conv;
    if (!c) {
      const created = await api<ConversationSummary>("/api/conversations", { body: {} });
      c = { ...created, messages: [], selection: null };
      skipLoad.current = created.id;
      navigate(`/c/${created.id}`);
    }
    const id = c.id;
    const optimistic: Message | null = body.content
      ? { id: `tmp-${Date.now()}`, conversation_id: id, role: "user", content: body.content, provider: sel.provider, model: sel.model, latency_ms: null, tokens_per_sec: null, error: null, created_at: Date.now() }
      : null;
    const base = c.messages.filter((m) => !(body.retry && m === c!.messages[c!.messages.length - 1] && m.error));
    setConv({ ...c, messages: optimistic ? [...base, optimistic] : base });
    const pending: Message = { id: "streaming", conversation_id: id, role: "assistant", content: "", provider: sel.provider, model: sel.model, latency_ms: null, tokens_per_sec: null, error: null, created_at: Date.now() };
    setStreaming(pending);
    const ac = new AbortController();
    ctrl.current = ac;
    let acc = "";
    let frame = 0; // re-render at most once per frame: a fast model sends far more chunks than that
    try {
      await streamMessage(id, { ...body, ...sel }, {
        delta: (t) => {
          acc += t;
          frame ||= requestAnimationFrame(() => { frame = 0; setStreaming({ ...pending, content: acc }); });
        },
        done: (msg) => setConv((cv) => cv && { ...cv, messages: [...cv.messages, msg] }),
        error: (message, _r) => setConv((cv) => cv && { ...cv, messages: [...cv.messages, { ...pending, id: `err-${Date.now()}`, content: acc, error: message }] }),
      }, ac.signal);
    } catch (e) {
      if (ac.signal.aborted) {
        await loadConv(id).catch(() => {});
      } else {
        // Rejected before anything was saved: put the text back and explain in the bar.
        setConv((cv) => cv && { ...cv, messages: cv.messages.filter((m) => m !== optimistic) });
        if (body.content) setText(body.content);
        setBarError((e as Error).message);
        if (e instanceof ApiError && ["offline", "loading", "model_gone"].includes(e.code || "")) {
          refreshModels(sel.provider);
          loadConv(id).catch(() => {});
        }
      }
    } finally {
      cancelAnimationFrame(frame);
      ctrl.current = null;
      setStreaming(null);
      loadConversations();
    }
  }

  function send() {
    const content = text.trim();
    if (!content || !selection || streaming) return;
    if (loading) { setQueued(content); setText(""); return; }
    if (blocked) return;
    setText("");
    run({ content }, selection);
  }

  // Queued while the server was loading: send as soon as it reports ready.
  useEffect(() => {
    if (queued && current?.status === "ready" && selection && !streaming) {
      const q = queued;
      setQueued(null);
      run({ content: q }, selection);
    }
  }, [queued, current?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  function stop() {
    if (conv) api(`/api/conversations/${conv.id}/stop`, { body: {} }).catch(() => {});
    ctrl.current?.abort();
  }

  async function saveTitle(title: string) {
    setEditingTitle(false);
    if (!conv || !title.trim() || title === conv.title) return;
    setConv({ ...conv, title });
    await api(`/api/conversations/${conv.id}`, { method: "PATCH", body: { title } }).catch(() => {});
    loadConversations();
  }

  async function deleteConversation(c: ConversationSummary) {
    try {
      await api(`/api/conversations/${c.id}`, { method: "DELETE" });
    } catch (e) {
      alert((e as Error).message);
      return;
    }
    if (c.id === conversationId) {
      ctrl.current?.abort();
      navigate("/");
    }
    loadConversations();
  }

  const messages = conv?.messages || [];
  const last = messages[messages.length - 1];
  const placeholder = `Message ${current ? providerName(current) : ""}…`.replace("  ", " ");

  return (
    <div className="shell">
      <Sidebar me={me} conversations={conversations} activeId={conversationId} onDelete={deleteConversation} />
      <main className="main">
        <header className="chat-header">
          {conv && editingTitle ? (
            <input
              className="chat-title" aria-label="Conversation title" defaultValue={conv.title} autoFocus maxLength={120}
              onBlur={(e) => saveTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditingTitle(false); }}
            />
          ) : (
            <button className="chat-title" disabled={!conv} onClick={() => setEditingTitle(true)} title={conv ? "Rename" : undefined}>
              <h1 style={{ fontSize: 15, fontWeight: 600 }}>{conv?.title || "New chat"}</h1>
            </button>
          )}
          {conv && (
            <button className="btn-ghost btn-danger chat-delete" aria-label="Delete chat" title="Delete chat" onClick={() => deleteConversation(conv)}>
              <Icon name="trash" size={16} />
            </button>
          )}
        </header>

        <div className="scroll" ref={scroller}>
          <div className="column">
            {!messages.length && !streaming ? (
              <div className="empty">
                <h1>What's on your mind?</h1>
                <p>Pick any model below. You can switch for every message.</p>
              </div>
            ) : (
              <div className="msgs" aria-live="polite" aria-busy={!!streaming}>
                {messages.map((m) =>
                  m.role === "user" ? <div key={m.id} className={`msg-user${m.id.startsWith("tmp-") ? " enter" : ""}`}>{m.content}</div>
                  : m.role === "notice" ? <div key={m.id} className="notice" role="status"><Icon name="refresh" size={14} />{m.content}</div>
                  : <AssistantMessage key={m.id} m={m} providers={providers}
                      onRetry={m === last && m.error && !streaming && m.provider && m.model ? () => run({ retry: true }, { provider: m.provider!, model: m.model! }) : undefined} />,
                )}
                {streaming && <AssistantMessage m={streaming} providers={providers} streaming />}
              </div>
            )}
          </div>
        </div>

        <div className="composer-wrap">
          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
            {current?.kind === "llama" && (current.status === "offline" || current.status === "error") && (
              <div className="banner banner-err" role="alert">
                <span>llama.cpp at <span className="mono">{current.host}</span> isn't responding. Start the server or pick another model.</span>
                <button type="button" className="linklike" onClick={() => refreshModels(current.id)}>Retry</button>
              </div>
            )}
            {loading && (
              <div className="banner banner-warn" role="status">
                <WaitDots />
                {queued ? "Your message is queued and will send when the model is ready." : "The server is loading a model. Your message will send when it is ready."}
                {queued && <button type="button" className="linklike" onClick={() => { setText(queued); setQueued(null); }}>Cancel</button>}
              </div>
            )}
            {current && current.kind !== "llama" && current.status !== "ready" && (
              <div className="banner banner-info" role="status">
                {current.kind === "claude" ? "Claude isn't connected on this machine." : "ChatGPT is signed out."} Pick another model, or ask the owner to fix it under Connections.
              </div>
            )}
            {barError && <div className="banner banner-err" role="alert">{barError}</div>}
            <label htmlFor="composer" className="sr-only">Message</label>
            <textarea
              id="composer" ref={textarea} rows={2} placeholder={placeholder} value={text}
              onChange={(e) => {
                setText(e.target.value);
                const el = e.target;
                el.style.height = "auto";
                el.style.height = `${Math.min(el.scrollHeight, 8 * 21 + 20)}px`;
              }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
            />
            <div className="composer-bar">
              <ModelMenu
                providers={providers}
                selection={selection}
                onSelect={(s) => { setSelection(s); setBarError(""); textarea.current?.focus(); }}
                onOpen={() => refreshModels()}
                onRefresh={(id) => refreshModels(id)}
              />
              {streaming ? (
                <button type="button" className="stop" aria-label="Stop" onClick={stop}><Icon name="stop" /></button>
              ) : (
                <button type="submit" className="send" aria-label="Send"
                  disabled={!text.trim() || !selection || (blocked && !loading) || (!!current && current.status !== "ready" && !loading) || !!queued}>
                  <Icon name="up" />
                </button>
              )}
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
