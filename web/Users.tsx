import { useEffect, useMemo, useState } from "react";
import { api, fmtDate, type LiveProvider, type Me } from "./api.ts";
import { copy, Icon, Link, ProviderMark } from "./ui.tsx";

interface Access { provider: string; model: string }
interface User {
  id: string; username: string | null; hasPassword: boolean; displayName: string; role: Me["role"]; status: "active" | "invited" | "disabled";
  isTemporary: boolean; expiresAt: number | null; revokedAt: number | null; expired: boolean;
  dailyMessageCap: number | null; lastActiveAt: number | null; createdAt: number; access: Access[];
}
type Panel = { mode: "edit"; id: string } | { mode: "temp" } | { mode: "add" } | null;

const DURATIONS = [["1h", "1 hour", 3600e3], ["1d", "1 day", 86400e3], ["7d", "7 days", 7 * 86400e3], ["30d", "30 days", 30 * 86400e3]] as const;
const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member", guest: "Guest" };
const kindName = (p: LiveProvider) => (p.kind === "claude" ? "Claude" : p.kind === "chatgpt" ? "ChatGPT" : p.label);

function longDate(ms: number) {
  return new Date(ms).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).replace(/, (\d+:\d+)/, " at $1");
}

function timeLeft(ms: number) {
  const h = (ms - Date.now()) / 3600e3;
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min left`;
  if (h < 48) return `${Math.round(h)} hours left`;
  return `${Math.round(h / 24)} days left`;
}

function CanUse({ u, providers }: { u: User; providers: LiveProvider[] }) {
  if (u.role === "owner" || u.role === "admin") return <span className="chip">Everything</span>;
  if (!u.access.length) return <span className="muted small">Nothing yet</span>;
  return (
    <span className="row-wrap">
      {providers.map((p) => {
        const rows = u.access.filter((a) => a.provider === p.id);
        if (!rows.length) return null;
        const any = rows.some((r) => r.model === "*");
        const label = p.kind === "llama" || any ? kindName(p) : `${kindName(p)} ${rows.length} of ${p.models.length}`;
        return <span key={p.id} className="chip">{any && p.kind !== "llama" ? `${kindName(p)} (all)` : label}</span>;
      })}
    </span>
  );
}

function StatusCell({ u }: { u: User }) {
  if (u.isTemporary) {
    if (u.expired) return <><span className="pill pill-muted">Expired</span><div className="sub">Ended {fmtDate(u.revokedAt && u.revokedAt < (u.expiresAt ?? Infinity) ? u.revokedAt : u.expiresAt!, false)}</div></>;
    return <><span className="pill pill-time">{timeLeft(u.expiresAt!)}</span><div className="sub">Ends {fmtDate(u.expiresAt!)}</div></>;
  }
  if (u.revokedAt || u.status === "disabled") return <span className="pill pill-muted">Disabled</span>;
  if (!u.hasPassword) return <span className="pill pill-outline">No password</span>;
  if (u.status === "invited") return <span className="pill pill-outline">Not signed in yet</span>;
  return <span className="pill pill-ok">Active</span>;
}

// Toggle pills per provider. llama.cpp gets a single "Any model on the server" pill, since its models change.
function AccessPicker({ providers, value, onChange }: { providers: LiveProvider[]; value: Access[]; onChange(a: Access[]): void }) {
  const has = (provider: string, model: string) => value.some((a) => a.provider === provider && a.model === model);
  const toggle = (provider: string, model: string) =>
    onChange(has(provider, model) ? value.filter((a) => !(a.provider === provider && a.model === model)) : [...value, { provider, model }]);
  return (
    <div>
      {providers.map((p) => (
        <div key={p.id} role="group" aria-label={kindName(p)}>
          <div className="prov-head"><ProviderMark kind={p.kind} />{kindName(p)}</div>
          <div className="row-wrap">
            {p.kind === "llama" ? (
              <button type="button" className="toggle-pill" aria-pressed={has(p.id, "*")} onClick={() => toggle(p.id, "*")}>Any model on the server</button>
            ) : p.models.map((m) => (
              <button key={m.id} type="button" className="toggle-pill" aria-pressed={has(p.id, m.id) || has(p.id, "*")}
                onClick={() => (has(p.id, "*") ? onChange([...value.filter((a) => a.provider !== p.id), ...p.models.filter((x) => x.id !== m.id).map((x) => ({ provider: p.id, model: x.id }))]) : toggle(p.id, m.id))}>
                {m.label}
              </button>
            ))}
          </div>
        </div>
      ))}
      {!providers.length && <p className="muted small">No providers are connected yet. Set them up under Connections.</p>}
    </div>
  );
}

function CapField({ value, onChange }: { value: string; onChange(v: string): void }) {
  return (
    <div className="field" style={{ marginTop: 16 }}>
      <label htmlFor="cap">Daily message cap <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></label>
      <input id="cap" inputMode="numeric" value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))} placeholder="No cap" />
    </div>
  );
}

function EditPanel({ u, me, providers, onDone, onClose }: { u: User; me: Me; providers: LiveProvider[]; onDone(): void; onClose(): void }) {
  const [role, setRole] = useState(u.role);
  const [access, setAccess] = useState(u.access);
  const [cap, setCap] = useState(u.dailyMessageCap?.toString() ?? "");
  const [err, setErr] = useState("");
  const [code, setCode] = useState("");
  const [pw, setPw] = useState("");
  const [pwSaved, setPwSaved] = useState(false);
  const locked = u.role === "owner";
  const fullAccess = role === "admin" || role === "owner";

  async function save() {
    setErr("");
    try {
      await api(`/api/users/${u.id}`, { method: "PATCH", body: { role: locked ? undefined : role, dailyMessageCap: cap || null } });
      if (!locked) await api(`/api/users/${u.id}/access`, { method: "PUT", body: access });
      onDone();
    } catch (e) { setErr((e as Error).message); }
  }
  async function remove() {
    const msg = u.isTemporary && !u.expired ? `Revoke ${u.displayName}'s login now? Their open sessions stop immediately.` : `Remove ${u.displayName}? This deletes their chats too.`;
    if (!confirm(msg)) return;
    try {
      await (u.isTemporary && !u.expired ? api(`/api/users/${u.id}/revoke`, { body: {} }) : api(`/api/users/${u.id}`, { method: "DELETE" }));
      onDone();
      if (!u.isTemporary || u.expired) onClose();
    } catch (e) { setErr((e as Error).message); }
  }
  async function newCode() {
    if (!confirm(`Make a new code for ${u.displayName}? The old code stops working. Devices already signed in stay signed in.`)) return;
    try { setCode((await api<{ code: string }>(`/api/users/${u.id}/code`, { body: {} })).code); } catch (e) { setErr((e as Error).message); }
  }
  async function setPassword(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    try {
      await api(`/api/users/${u.id}/password`, { body: { password: pw } });
      setPw("");
      setPwSaved(true);
      onDone();
    } catch (e) { setErr((e as Error).message); }
  }

  return (
    <aside className="card panel" aria-labelledby="panel-h">
      <h2 id="panel-h">{u.displayName}</h2>
      <p className="muted small" style={{ margin: "4px 0 16px" }}>
        {u.username ?? "Temporary code"} · {u.lastActiveAt ? `last active ${fmtDate(u.lastActiveAt)}` : "never signed in"}
      </p>
      {!locked && !u.isTemporary && (
        <div className="field">
          <label htmlFor="role">Role</label>
          <select id="role" value={role} onChange={(e) => setRole(e.target.value as Me["role"])} disabled={u.id === me.id}>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
            <option value="guest">Guest</option>
          </select>
        </div>
      )}
      <div className="section-label">Providers and models</div>
      {fullAccess ? <p className="muted small">{ROLE_LABEL[role]}s can use every provider and model.</p>
        : <AccessPicker providers={providers} value={access} onChange={setAccess} />}
      {!locked && <CapField value={cap} onChange={setCap} />}
      {err && <p className="error-text" role="alert">{err}</p>}
      {!locked && !u.isTemporary && (
        <form onSubmit={setPassword}>
          <div className="field" style={{ marginTop: 16 }}>
            <label htmlFor="setpw">{u.hasPassword ? "New password" : "Password"}</label>
            <div className="row" style={{ gap: 8 }}>
              <input id="setpw" type="password" autoComplete="new-password" minLength={8} maxLength={200} required value={pw}
                onChange={(e) => { setPw(e.target.value); setPwSaved(false); }} />
              <button disabled={pw.length < 8}>Set</button>
            </div>
            <p className="muted small" role="status" style={{ margin: "6px 0 0" }}>
              {pwSaved ? "Password set. They've been signed out everywhere; give them the new one." : "At least 8 characters. Signs them out everywhere."}
            </p>
          </div>
        </form>
      )}
      {code && (
        <div className="result" role="status" style={{ marginTop: 12 }}>
          New code:<span className="code-big mono">{code}</span>
          <button className="btn-small" onClick={() => copy(code)}>Copy</button>
        </div>
      )}
      <div className="card-actions">
        {!locked && <button className="btn-primary" onClick={save}>Save</button>}
        {u.isTemporary && !u.expired && !u.revokedAt && <button onClick={newCode}>New code</button>}
        {!locked && u.id !== me.id && <button className="btn-danger" onClick={remove}>{u.isTemporary && !u.expired ? "Revoke now" : "Remove user"}</button>}
        <span className="spacer" />
        <button className="btn-ghost" onClick={onClose}>Close</button>
      </div>
    </aside>
  );
}

function TempPanel({ providers, onDone, onClose }: { providers: LiveProvider[]; onDone(): void; onClose(): void }) {
  const [label, setLabel] = useState("");
  const [duration, setDuration] = useState<string>("1d");
  const [access, setAccess] = useState<Access[]>([]);
  const [cap, setCap] = useState("");
  const [err, setErr] = useState("");
  const [result, setResult] = useState<{ code: string; expiresAt: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const ends = now + DURATIONS.find((d) => d[0] === duration)![2];

  async function create() {
    setErr("");
    try {
      const r = await api<{ code: string; expiresAt: number }>("/api/users/temporary", { body: { label, duration, access, dailyMessageCap: cap || null } });
      setResult(r);
      onDone();
    } catch (e) { setErr((e as Error).message); }
  }

  return (
    <aside className="card panel" aria-labelledby="panel-h">
      <h2 id="panel-h">New temporary login</h2>
      <p className="muted small" style={{ margin: "4px 0 16px" }}>A 6-digit sign-in code that stops working on its own.</p>
      <div className="field">
        <label htmlFor="tlabel">Label</label>
        <input id="tlabel" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Sam's laptop" disabled={!!result} maxLength={100} />
      </div>
      <div className="section-label" id="lasts">Lasts for</div>
      <div className="row-wrap" role="group" aria-labelledby="lasts">
        {DURATIONS.map(([id, text]) => (
          <button key={id} type="button" className="toggle-pill" aria-pressed={duration === id} onClick={() => setDuration(id)} disabled={!!result}>{text}</button>
        ))}
      </div>
      <p className="muted small" style={{ margin: "8px 0 0" }}>Ends {longDate(result?.expiresAt ?? ends)}</p>
      <div className="section-label">Providers and models</div>
      <AccessPicker providers={providers} value={access} onChange={setAccess} />
      <CapField value={cap} onChange={setCap} />
      {err && <p className="error-text" role="alert">{err}</p>}
      {result ? (
        <div className="result" role="status">
          <b>Login created. Share this code:</b>
          <span className="code-big mono">{result.code}</span>
          <button className="btn-small" onClick={() => copy(result.code).then(setCopied)}>{copied ? "Copied" : "Copy"}</button>
          <p className="small" style={{ marginBottom: 0 }}>
            They enter it on the sign-in page under "I have a 6-digit code". It works on more than one device until {longDate(result.expiresAt)}.
            It's shown only now; you can make a new one from the list. Revoke it any time.
          </p>
        </div>
      ) : (
        <div className="card-actions">
          <button className="btn-primary" onClick={create} disabled={!label.trim()}>Create login</button>
          <button onClick={onClose}>Cancel</button>
        </div>
      )}
      {result && <div className="card-actions"><button onClick={onClose}>Done</button></div>}
    </aside>
  );
}

function AddPanel({ providers, onDone, onClose }: { providers: LiveProvider[]; onDone(): void; onClose(): void }) {
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("member");
  const [access, setAccess] = useState<Access[]>([]);
  const [cap, setCap] = useState("");
  const [err, setErr] = useState("");
  const [added, setAdded] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    try {
      await api("/api/users", { body: { username, displayName: name, password, role, access, dailyMessageCap: cap || null } });
      setAdded(true);
      onDone();
    } catch (e) { setErr((e as Error).message); }
  }

  if (added) {
    return (
      <aside className="card panel" aria-labelledby="panel-h">
        <h2 id="panel-h">{name || username} added</h2>
        <div className="result" role="status" style={{ marginTop: 12 }}>
          Give them their username, <b className="mono">{username}</b>, and the password you chose. They can change the password after signing in.
        </div>
        <div className="card-actions"><button onClick={onClose}>Done</button></div>
      </aside>
    );
  }

  return (
    <form className="card panel" aria-labelledby="panel-h" onSubmit={add}>
      <h2 id="panel-h">Add user</h2>
      <p className="muted small" style={{ margin: "4px 0 16px" }}>They sign in with the username and password you set here.</p>
      <div className="field">
        <label htmlFor="ausername">Username</label>
        <input id="ausername" required autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={32} value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} />
      </div>
      <div className="field"><label htmlFor="aname">Name <span className="muted" style={{ fontWeight: 400 }}>(optional)</span></label><input id="aname" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></div>
      <div className="field">
        <label htmlFor="apassword">Password</label>
        <input id="apassword" type="password" autoComplete="new-password" required minLength={8} maxLength={200} value={password} onChange={(e) => setPassword(e.target.value)} />
        <p className="muted small" style={{ margin: "6px 0 0" }}>At least 8 characters.</p>
      </div>
      <div className="field">
        <label htmlFor="arole">Role</label>
        <select id="arole" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="member">Member</option><option value="admin">Admin</option><option value="guest">Guest</option>
        </select>
      </div>
      <div className="section-label">Providers and models</div>
      {role === "admin" ? <p className="muted small">Admins can use every provider and model.</p> : <AccessPicker providers={providers} value={access} onChange={setAccess} />}
      <CapField value={cap} onChange={setCap} />
      {err && <p className="error-text" role="alert">{err}</p>}
      <div className="card-actions"><button className="btn-primary">Add user</button><button type="button" onClick={onClose}>Cancel</button></div>
    </form>
  );
}

export function Users({ me }: { me: Me }) {
  const [users, setUsers] = useState<User[]>([]);
  const [providers, setProviders] = useState<LiveProvider[]>([]);
  const [panel, setPanel] = useState<Panel>(null);
  const reload = () => api<{ users: User[] }>("/api/users").then((r) => setUsers(r.users)).catch(() => {});
  useEffect(() => {
    reload();
    api<{ providers: LiveProvider[] }>("/api/models").then((r) => setProviders(r.providers)).catch(() => {});
    const t = setInterval(reload, 60_000); // expiry flips to Expired without a reload
    return () => clearInterval(t);
  }, []);

  const temps = users.filter((u) => u.isTemporary).length;
  const editing = panel?.mode === "edit" ? users.find((u) => u.id === panel.id) : undefined;
  const sorted = useMemo(() => [...users].sort((a, b) => Number(a.expired) - Number(b.expired)), [users]);

  return (
    <main className="page">
      <div className="page-inner">
        <Link to="/" className="back"><Icon name="back" />Back to chat</Link>
        <div className="page-head">
          <div>
            <h1>Users &amp; access</h1>
            <p>Only people listed here can sign in. Each person sees just the providers and models you allow.</p>
          </div>
          <span className="spacer" />
          <button onClick={() => setPanel({ mode: "temp" })}><Icon name="clock" />Temporary login</button>
          <button className="btn-primary" onClick={() => setPanel({ mode: "add" })}><Icon name="plus" />Add user</button>
        </div>
        <p className="reminder">Everyone here uses your own Claude, ChatGPT and llama.cpp connections, so their messages count against your plans.</p>
        <div className="users-layout" style={panel ? undefined : { gridTemplateColumns: "1fr" }}>
          <div>
            <p className="muted small" style={{ marginTop: 0 }}>
              {users.length} {users.length === 1 ? "person" : "people"} · {temps} temporary {temps === 1 ? "login" : "logins"}
            </p>
            <table className="users">
              <thead><tr><th scope="col">Person</th><th scope="col">Can use</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {sorted.map((u) => (
                  <tr key={u.id} className={`${u.expired || u.revokedAt ? "dim" : ""}${panel?.mode === "edit" && panel.id === u.id ? " selected" : ""}`}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{u.displayName}</div>
                      <div className="sub">{u.isTemporary ? "Temporary code · Guest" : `${u.username ?? "no username"} · ${ROLE_LABEL[u.role]}`}</div>
                    </td>
                    <td><CanUse u={u} providers={providers} /></td>
                    <td><StatusCell u={u} /></td>
                    <td style={{ textAlign: "right" }}>
                      {u.role !== "owner" && (
                        <span className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
                          <button className="btn-small" aria-label={`Edit ${u.displayName}`} onClick={() => setPanel({ mode: "edit", id: u.id })}>Edit</button>
                          {u.expired && (
                            <button className="btn-small btn-danger" aria-label={`Delete ${u.displayName}`}
                              onClick={() => confirm(`Delete ${u.displayName} from the list?`) && api(`/api/users/${u.id}`, { method: "DELETE" }).then(reload)}>Delete</button>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {editing && <EditPanel key={editing.id + editing.revokedAt} u={editing} me={me} providers={providers} onDone={reload} onClose={() => setPanel(null)} />}
          {panel?.mode === "temp" && <TempPanel providers={providers} onDone={reload} onClose={() => setPanel(null)} />}
          {panel?.mode === "add" && <AddPanel providers={providers} onDone={reload} onClose={() => setPanel(null)} />}
        </div>
      </div>
    </main>
  );
}
