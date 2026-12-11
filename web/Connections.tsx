import { useEffect, useState } from "react";
import { ago, api, type ModelInfo, type Status } from "./api.ts";
import { Icon, Link, ProviderMark } from "./ui.tsx";

interface Base { id: string; label: string; status: Status; models: ModelInfo[]; lastSeenAt: number | null }
interface ClaudeView extends Base {
  kind: "claude"; enabled: boolean; mode: "cli" | "api_key"; defaultModel: string | null; plan: string | null;
  cliInstalled: boolean; cliSignedIn: boolean; hasApiKey: boolean; envApiKey: boolean; command: string;
}
interface ChatgptView extends Base { kind: "chatgpt"; defaultModel: string | null; email: string | null; signedIn: boolean }
interface LlamaView extends Base { kind: "llama"; host: string; port: number; pollEnabled: boolean; pollSeconds: number; hasApiKey: boolean }
type View = ClaudeView | ChatgptView | LlamaView;

function StatusPill({ status, kind }: { status: Status; kind: View["kind"] }) {
  if (status === "ready") return <span className="pill pill-ok">{kind === "chatgpt" ? "Signed in" : "Ready"}</span>;
  if (status === "loading") return <span className="pill pill-warn">Loading model</span>;
  if (status === "signed_out") return <span className="pill pill-err">{kind === "chatgpt" ? "Signed out" : "Not signed in"}</span>;
  if (status === "offline") return <span className="pill pill-err">Offline</span>;
  return <span className="pill pill-err">Error</span>;
}

function DefaultModel({ v, onChange }: { v: ClaudeView | ChatgptView; onChange(model: string): void }) {
  const id = `default-${v.id}`;
  return (
    <div className="field">
      <label htmlFor={id}>Default model</label>
      <select id={id} value={v.defaultModel || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled>Pick a model</option>
        {v.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
    </div>
  );
}

function ClaudeCard({ v, update }: { v: ClaudeView; update(body: object, path?: string): Promise<void> }) {
  const [key, setKey] = useState("");
  if (!v.enabled) {
    return (
      <section className="card" aria-labelledby="claude-h">
        <div className="card-head"><ProviderMark kind="claude" large /><h2 id="claude-h">Claude</h2><span className="pill pill-muted">Disconnected</span></div>
        <p className="muted">Claude is hidden from everyone's model menu.</p>
        <button className="btn-primary" onClick={() => update({ enabled: true })}>Connect</button>
      </section>
    );
  }
  const api = v.mode === "api_key";
  return (
    <section className="card" aria-labelledby="claude-h">
      <div className="card-head"><ProviderMark kind="claude" large /><h2 id="claude-h">Claude</h2><StatusPill status={v.status} kind="claude" /></div>
      <dl className="kv">
        <dt>Connected via</dt>
        <dd>{api ? "Anthropic API key" : `Claude Code CLI, headless${v.plan ? ` · ${v.plan[0].toUpperCase()}${v.plan.slice(1)}` : ""}`}</dd>
        {!api && <><dt>Runs</dt><dd><pre className="codebox mono">{v.command}</pre></dd></>}
      </dl>
      {!api && !v.cliInstalled && (
        <div className="statebox statebox-err">
          The Claude Code CLI isn't installed here. Install it on this machine (see the README), then press Test.
        </div>
      )}
      {!api && v.cliInstalled && !v.cliSignedIn && (
        <div className="statebox statebox-warn">
          Not signed in. Open a terminal on this machine, run <code className="mono">claude</code> once and sign in with your Claude account, then press Test.
        </div>
      )}
      {api ? (
        <>
          <div className="field">
            <label htmlFor="claude-key">API key</label>
            <input id="claude-key" type="password" className="mono" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)}
              placeholder={v.hasApiKey ? "Saved (enter a new one to replace)" : v.envApiKey ? "Using ANTHROPIC_API_KEY from .env" : "sk-ant-…"} />
          </div>
          <p className="small muted">
            Billed to your Anthropic API account. <button className="linklike" onClick={() => update({ mode: "cli" })}>Use the Claude Code CLI instead</button>
          </p>
        </>
      ) : (
        <p className="small muted">
          Uses your plan's separate credit for programmatic use. <button className="linklike" onClick={() => update({ mode: "api_key" })}>Use an API key instead</button>
        </p>
      )}
      <DefaultModel v={v} onChange={(m) => update({ defaultModel: m })} />
      <div className="card-actions">
        {api && key && <button className="btn-primary" onClick={() => update({ apiKey: key }).then(() => setKey(""))}>Save key</button>}
        <button onClick={() => update({}, "test")}>Test</button>
        <button className="btn-danger" onClick={() => confirm("Disconnect Claude? It disappears from everyone's model menu.") && update({ enabled: false })}>Disconnect</button>
      </div>
    </section>
  );
}

function ChatgptCard({ v, update, reload }: { v: ChatgptView; update(body: object, path?: string): Promise<void>; reload(): void }) {
  const [pending, setPending] = useState(false);
  const [pasted, setPasted] = useState("");
  const [err, setErr] = useState(new URLSearchParams(location.search).get("chatgpt_error") || "");

  // The loopback listener may finish sign-in on its own; watch for it.
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(reload, 3000);
    return () => clearInterval(t);
  }, [pending, reload]);
  useEffect(() => { if (v.signedIn) setPending(false); }, [v.signedIn]);

  async function start() {
    setErr("");
    const { url } = await api<{ url: string }>("/api/providers/chatgpt/oauth/start");
    setPending(true);
    window.open(url, "_blank", "noopener");
  }
  async function finish() {
    try {
      await api("/api/providers/chatgpt/oauth/callback", { body: { url: pasted } });
      setPending(false);
      setPasted("");
      reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <section className="card" aria-labelledby="chatgpt-h">
      <div className="card-head"><ProviderMark kind="chatgpt" large /><h2 id="chatgpt-h">ChatGPT</h2><StatusPill status={v.signedIn ? v.status : "signed_out"} kind="chatgpt" /></div>
      <dl className="kv">
        {v.email && <><dt>Account</dt><dd>{v.email}</dd></>}
        <dt>Connected via</dt>
        <dd className="row" style={{ gap: 6 }}><Icon name="lock" size={14} />Sign in with ChatGPT (OAuth)</dd>
      </dl>
      <p className="small muted">Draws from your plan's included usage. Set a cap in ChatGPT settings.</p>
      {pending && (
        <div className="statebox statebox-warn">
          <p style={{ marginTop: 0 }}>Finish signing in in the new tab. If this app runs on another machine, the last page (an address starting with <span className="mono">http://127.0.0.1:1455</span>) won't load. Copy that full address and paste it here:</p>
          <label htmlFor="chatgpt-paste" className="sr-only">Callback address</label>
          <input id="chatgpt-paste" className="mono" value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder="http://127.0.0.1:1455/auth/callback?code=…" />
          <div className="card-actions"><button className="btn-primary" disabled={!pasted} onClick={finish}>Finish sign-in</button><button onClick={() => setPending(false)}>Cancel</button></div>
        </div>
      )}
      {err && <p className="error-text" role="alert">{err}</p>}
      <DefaultModel v={v} onChange={(m) => update({ defaultModel: m })} />
      <div className="card-actions">
        <button onClick={() => update({}, "test")}>Test</button>
        {v.signedIn
          ? <button className="btn-danger" onClick={() => confirm("Sign out of ChatGPT? Everyone loses access to ChatGPT models.") && update({}, "signout")}>Sign out</button>
          : <button className="btn-primary" onClick={start}>Sign in with ChatGPT</button>}
      </div>
    </section>
  );
}

function LlamaCard({ v, onSaved, onRemove }: { v: LlamaView | null; onSaved(): void; onRemove(): void }) {
  const [host, setHost] = useState(v?.host ?? "");
  const [port, setPort] = useState(String(v?.port ?? 8080));
  const [label, setLabel] = useState(v?.label ?? "llama.cpp");
  const [poll, setPoll] = useState(v?.pollEnabled ?? true);
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const idp = v?.id.replace(/\W/g, "") || "new";

  async function save() {
    setErr("");
    setBusy(true);
    try {
      const body: Record<string, unknown> = { label, host: host.trim(), port: Number(port), pollEnabled: poll };
      if (key) body.apiKey = key;
      await api(v ? `/api/providers/${encodeURIComponent(v.id)}` : "/api/providers", { method: v ? "PATCH" : "POST", body });
      setKey("");
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function test() {
    if (!v) return save();
    setBusy(true);
    await api(`/api/providers/${encodeURIComponent(v.id)}/test`, { body: {} }).catch(() => {});
    setBusy(false);
    onSaved();
  }

  const lastModel = v?.models.find((m) => m.state === "loaded")?.label;
  return (
    <section className="card" aria-labelledby={`h-${idp}`}>
      <div className="card-head">
        <ProviderMark kind="llama" large />
        <h2 id={`h-${idp}`}>{v?.label || "New llama.cpp server"}</h2>
        {v ? <StatusPill status={v.status} kind="llama" /> : <span className="pill pill-muted">Not saved</span>}
      </div>
      <div className="field">
        <label htmlFor={`label-${idp}`}>Name in the menu</label>
        <input id={`label-${idp}`} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
      </div>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div className="field" style={{ flex: 2 }}>
          <label htmlFor={`host-${idp}`}>Host or IP</label>
          <input id={`host-${idp}`} className="mono" value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.40" spellCheck={false} />
        </div>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor={`port-${idp}`}>Port</label>
          <input id={`port-${idp}`} className="mono" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
        </div>
      </div>
      {v && v.status === "ready" && (
        <>
          <div className="row" style={{ marginBottom: 6 }}><span className="section-label" style={{ margin: 0 }}>Models on the server</span><span className="spacer" />
            <button className="btn-small" onClick={test} disabled={busy}><Icon name="refresh" size={14} />Refresh</button></div>
          <ul className="model-list">
            {v.models.map((m) => <li key={m.id}><span className="mono">{m.label}</span><span className="state">{m.state === "loaded" ? "loaded" : m.state === "loading" ? "loading…" : "loads on use"}</span></li>)}
            {!v.models.length && <li className="muted">The server lists no models.</li>}
          </ul>
        </>
      )}
      {v && v.status === "loading" && (
        <div className="statebox statebox-warn">{v.host}:{v.port} is up and loading a model. It shows up here when it's ready.</div>
      )}
      {v && (v.status === "offline" || v.status === "error") && (
        <div className="statebox statebox-err">
          No answer from <span className="mono">{v.host}:{v.port}</span>.
          {v.lastSeenAt ? ` Last seen ${ago(v.lastSeenAt)}${lastModel ? ` with ${lastModel} loaded` : ""}.` : " It hasn't answered yet."} Chats keep working with Claude and ChatGPT.
        </div>
      )}
      <div className="row field">
        <input type="checkbox" id={`poll-${idp}`} checked={poll} onChange={(e) => setPoll(e.target.checked)} />
        <label htmlFor={`poll-${idp}`} style={{ margin: 0, fontWeight: 450 }}>Check /health every {v?.pollSeconds ?? 30}s and refresh the model list</label>
      </div>
      <div className="field">
        <label htmlFor={`key-${idp}`}>API key <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></label>
        <input id={`key-${idp}`} type="password" className="mono" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)}
          placeholder={v?.hasApiKey ? "Saved (enter a new one to replace)" : "Only if llama-server runs with --api-key"} />
      </div>
      {err && <p className="error-text" role="alert">{err}</p>}
      <div className="card-actions">
        <button onClick={test} disabled={busy}>Test connection</button>
        <button className="btn-primary" onClick={save} disabled={busy}>Save</button>
        <span className="spacer" />
        <button className="btn-ghost btn-danger" onClick={() => (!v || confirm(`Remove ${v.label}? People lose access to its models.`)) && onRemove()}>Remove</button>
      </div>
    </section>
  );
}

export function Connections() {
  const [views, setViews] = useState<View[]>([]);
  const [drafts, setDrafts] = useState<number[]>([]);
  const [testing, setTesting] = useState(false);
  const reload = () => api<View[]>("/api/providers").then(setViews).catch(() => {});
  useEffect(() => { reload(); }, []);

  const update = (id: string) => async (body: object, path?: string) => {
    const base = `/api/providers/${encodeURIComponent(id)}`;
    await (path ? api(`${base}/${path}`, { body }) : api(base, { method: "PATCH", body }))
      .catch((e) => alert(e.message));
    reload();
  };

  async function testAll() {
    setTesting(true);
    await Promise.all(views.map((v) => api(`/api/providers/${encodeURIComponent(v.id)}/test`, { body: {} }).catch(() => {})));
    await reload();
    setTesting(false);
  }

  return (
    <main className="page">
      <div className="page-inner">
        <Link to="/" className="back"><Icon name="back" />Back to chat</Link>
        <div className="page-head">
          <div>
            <h1>Connections</h1>
            <p>ChatGPT signs in with OAuth. Claude runs through the official Claude Code CLI on this machine, since Anthropic doesn't allow Claude.ai login in other apps. Local models connect over HTTP.</p>
          </div>
          <span className="spacer" />
          <button onClick={testAll} disabled={testing}>{testing ? "Testing…" : "Test all"}</button>
        </div>
        <div className="cards">
          {views.map((v) =>
            v.kind === "claude" ? <ClaudeCard key={v.id} v={v} update={update(v.id)} />
            : v.kind === "chatgpt" ? <ChatgptCard key={v.id} v={v} update={update(v.id)} reload={reload} />
            : <LlamaCard key={v.id} v={v} onSaved={reload} onRemove={() => api(`/api/providers/${encodeURIComponent(v.id)}`, { method: "DELETE" }).then(reload)} />,
          )}
          {drafts.map((d) => (
            <LlamaCard key={`draft-${d}`} v={null}
              onSaved={() => { setDrafts((x) => x.filter((y) => y !== d)); reload(); }}
              onRemove={() => setDrafts((x) => x.filter((y) => y !== d))} />
          ))}
        </div>
        <button className="add-server" onClick={() => setDrafts((x) => [...x, Date.now()])}><Icon name="plus" />Add another llama.cpp server</button>
      </div>
    </main>
  );
}
