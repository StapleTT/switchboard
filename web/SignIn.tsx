import { useState } from "react";
import { api } from "./api.ts";

const ERRORS: Record<string, string> = {
  expired: "This link has expired. Ask the person who shared it for a new one.",
  link: "That sign-in link is invalid or was already used. Request a new one below.",
};

export function SignIn() {
  const error = ERRORS[new URLSearchParams(location.search).get("error") || ""];
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      await api("/api/auth/magic-link", { body: { email } });
      setSent(true);
    } catch (err) {
      setProblem((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center">
      <div className="card signin">
        <div className="brand"><span className="brand-dots"><i /><i /><i /></span>Switchboard</div>
        {error && <div className="statebox statebox-warn" role="alert">{error}</div>}
        {sent ? (
          <p role="status">If that address is on the list, a link is on its way.</p>
        ) : (
          <form onSubmit={submit}>
            <div className="field">
              <label htmlFor="email">Email</label>
              <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <button className="btn-primary" style={{ width: "100%" }} disabled={busy}>Send sign-in link</button>
            {problem && <p className="error-text" role="alert">{problem}</p>}
          </form>
        )}
      </div>
    </main>
  );
}
