import { useState } from "react";
import { api } from "./api.ts";
import { Icon, Link, navigate } from "./ui.tsx";

const ERRORS: Record<string, string> = {
  expired: "Your login has ended. Ask the person who gave you the code for a new one.",
};

// Shared submit handling for the small forms on this page.
function useSubmit(fn: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem("");
    try { await fn(); } catch (err) { setProblem((err as Error).message); } finally { setBusy(false); }
  }
  return { busy, problem, setProblem, submit };
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main className="center">
      <div className="card signin">
        <div className="brand"><span className="brand-dots" aria-hidden="true"><i /><i /><i /></span>Switchboard</div>
        {children}
      </div>
    </main>
  );
}

const Problem = ({ text }: { text: string }) => (text ? <p className="error-text" role="alert">{text}</p> : null);

export function SignIn() {
  const error = ERRORS[new URLSearchParams(location.search).get("error") || ""];
  const [mode, setMode] = useState<"password" | "code">(error ? "code" : "password");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const done = () => (location.href = "/");
  const form = useSubmit(() =>
    (mode === "password" ? api("/api/auth/login", { body: { username, password } }) : api("/api/auth/code", { body: { code } })).then(done));
  const switchTo = (m: typeof mode) => { setMode(m); form.setProblem(""); };

  return (
    <Card>
      {error && <div className="statebox statebox-warn" role="alert">{error}</div>}
      {mode === "password" ? (
        <form onSubmit={form.submit}>
          <div className="field">
            <label htmlFor="username">Username</label>
            <input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username} onChange={(e) => setUsername(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button className="btn-primary wide" disabled={form.busy}>Sign in</button>
          <Problem text={form.problem} />
          <p className="signin-alt"><button type="button" className="linklike" onClick={() => switchTo("code")}>I have a 6-digit code</button></p>
        </form>
      ) : (
        <form onSubmit={form.submit}>
          <div className="field">
            <label htmlFor="code">Sign-in code</label>
            <input id="code" className="code-input mono" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required
              pattern="\d{6}" title="6 digits" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} autoFocus />
            <p className="muted small" style={{ margin: "6px 0 0" }}>The person who set up your temporary login has it.</p>
          </div>
          <button className="btn-primary wide" disabled={form.busy || code.length !== 6}>Sign in</button>
          <Problem text={form.problem} />
          <p className="signin-alt"><button type="button" className="linklike" onClick={() => switchTo("password")}>Use a username and password</button></p>
        </form>
      )}
    </Card>
  );
}

function NewPasswordFields({ password, confirm, onPassword, onConfirm }: { password: string; confirm: string; onPassword(v: string): void; onConfirm(v: string): void }) {
  return (
    <>
      <div className="field">
        <label htmlFor="new-password">New password</label>
        <input id="new-password" type="password" autoComplete="new-password" required minLength={8} maxLength={200} value={password} onChange={(e) => onPassword(e.target.value)} />
        <p className="muted small" style={{ margin: "6px 0 0" }}>At least 8 characters.</p>
      </div>
      <div className="field">
        <label htmlFor="confirm-password">Repeat it</label>
        <input id="confirm-password" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => onConfirm(e.target.value)} />
      </div>
    </>
  );
}

const mismatch = (a: string, b: string) => (a !== b ? Promise.reject(new Error("The two passwords don't match.")) : null);

// Opened from the link the server prints on first start.
export function Setup() {
  const token = new URLSearchParams(location.search).get("token") || "";
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const form = useSubmit(() => mismatch(password, confirm) ?? api("/api/auth/setup", { body: { token, username, password } }).then(() => (location.href = "/")));
  return (
    <Card>
      <h1 className="signin-title">Set up the owner account</h1>
      <p className="muted small" style={{ marginTop: 0 }}>You'll use these to sign in. The owner can use everything and manages who else gets in.</p>
      <form onSubmit={form.submit}>
        <div className="field">
          <label htmlFor="username">Username</label>
          <input id="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={32} value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} />
        </div>
        <NewPasswordFields password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm} />
        <button className="btn-primary wide" disabled={form.busy}>Create account</button>
        <Problem text={form.problem} />
      </form>
    </Card>
  );
}

export function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saved, setSaved] = useState(false);
  const form = useSubmit(() => mismatch(password, confirm) ?? api("/api/me/password", { body: { current, password } }).then(() => setSaved(true)));
  return (
    <Card>
      <h1 className="signin-title">Change password</h1>
      {saved ? (
        <>
          <p role="status">Password changed. Other devices signed in as you have been signed out.</p>
          <button className="btn-primary wide" onClick={() => navigate("/")}>Back to chat</button>
        </>
      ) : (
        <form onSubmit={form.submit}>
          <div className="field">
            <label htmlFor="current-password">Current password</label>
            <input id="current-password" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <NewPasswordFields password={password} confirm={confirm} onPassword={setPassword} onConfirm={setConfirm} />
          <button className="btn-primary wide" disabled={form.busy}>Change password</button>
          <Problem text={form.problem} />
          <p className="signin-alt"><Link to="/" className="back"><Icon name="back" />Back to chat</Link></p>
        </form>
      )}
    </Card>
  );
}
