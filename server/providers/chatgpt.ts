// Sign in with ChatGPT, open-source / locally hosted flow
// (developers.openai.com/siwc/token-sharing-open-source, checked Dec 2026):
// - first sign-in registers with client_id=dynamic_agent_client + ext_agent_host_id; the callback returns the issued client_id
// - PKCE S256, no client secret, redirect must be http://127.0.0.1:<port>/auth/callback
// - access token works against https://api.openai.com/v1 (Responses API, store:false, stream:true)
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { ModelInfo, ProviderAdapter, ProviderStatus } from "./types.ts";
import { ProviderError, SYSTEM_PROMPT, sseData } from "./types.ts";

const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const RESOURCE = "https://api.openai.com/v1";
const SCOPE = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const LOOPBACK_PORT = 1455;
export const REDIRECT_URI = `http://127.0.0.1:${LOOPBACK_PORT}/auth/callback`;

export interface ChatgptSecret {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  idToken: string;
  expiresAt: number;
  email: string | null;
}

// Persistent, non-secret per-install values live in the provider's config_json.
export interface ChatgptConfig { hostId?: string; clientId?: string; defaultModel?: string; email?: string | null }

const b64url = (b: Buffer) => b.toString("base64url");

function decodeJwt(t: string): Record<string, any> {
  return JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString("utf8"));
}

interface Pending { state: string; nonce: string; verifier: string; clientId: string; createdAt: number }
let pending: Pending | null = null;
let loopback: Server | null = null;

export function startAuthorization(cfg: ChatgptConfig, idTokenHint: string | null): { url: string; hostId: string } {
  const hostId = cfg.hostId || `urn:uuid:${randomUUID()}`;
  const verifier = b64url(randomBytes(48));
  const p: Pending = {
    state: b64url(randomBytes(24)),
    nonce: b64url(randomBytes(24)),
    verifier,
    clientId: cfg.clientId || "dynamic_agent_client",
    createdAt: Date.now(),
  };
  pending = p;
  const q = new URLSearchParams({
    client_id: p.clientId,
    ext_agent_host_id: hostId,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    resource: RESOURCE,
    state: p.state,
    nonce: p.nonce,
    code_challenge_method: "S256",
    code_challenge: b64url(createHash("sha256").update(verifier).digest()),
  });
  if (!cfg.clientId) q.set("agent_name_hint", "Switchboard");
  if (cfg.clientId && idTokenHint) q.set("id_token_hint", idTokenHint);
  return { url: `${AUTHORIZE}?${q}`, hostId };
}

// Exchanges the code from a callback URL (from the loopback listener or pasted by the owner).
export async function completeAuthorization(callbackUrl: string): Promise<ChatgptSecret> {
  const p = pending;
  if (!p || Date.now() - p.createdAt > 15 * 60_000) throw new ProviderError("Sign-in expired. Start again.", false);
  let u: URL;
  try { u = new URL(callbackUrl); } catch { throw new ProviderError("That isn't a valid URL.", false); }
  const q = u.searchParams;
  if (q.get("state") !== p.state) throw new ProviderError("Sign-in state didn't match. Start again.", false);
  pending = null;
  if (q.get("error")) throw new ProviderError(`ChatGPT sign-in was not completed (${q.get("error")}).`, false);
  const issued = q.get("client_id");
  if (p.clientId !== "dynamic_agent_client" && issued && issued !== p.clientId)
    throw new ProviderError("ChatGPT returned a different client id. Start again.", false);
  const clientId = p.clientId === "dynamic_agent_client" ? issued : p.clientId;
  if (!clientId) throw new ProviderError("ChatGPT didn't return a client id.", false);
  const code = q.get("code");
  if (!code) throw new ProviderError("No authorization code in that URL.", false);

  const tok = await tokenRequest({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: p.verifier,
    redirect_uri: REDIRECT_URI,
    resource: RESOURCE,
  });
  // The ID token comes straight from the token endpoint over TLS, so we check claims without JWKS.
  const claims = decodeJwt(tok.id_token);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== ISSUER || !aud.includes(clientId) || claims.nonce !== p.nonce || claims.exp * 1000 < Date.now())
    throw new ProviderError("ChatGPT ID token failed validation.", false);
  if (!String(tok.scope || "").split(" ").includes("chatgpt.tokens.use.direct"))
    throw new ProviderError("This ChatGPT account didn't grant plan usage (chatgpt.tokens.use.direct).", false);
  return {
    clientId,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token,
    idToken: tok.id_token,
    expiresAt: Date.now() + tok.expires_in * 1000,
    email: claims.email ?? null,
  };
}

async function tokenRequest(form: Record<string, string>) {
  const r = await fetch(TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await r.json().catch(() => ({}))) as any;
  if (!r.ok) throw new ProviderError(`ChatGPT token request failed: ${body.error_description || body.error || r.status}`, false);
  return body as { access_token: string; refresh_token: string; id_token: string; expires_in: number; scope?: string };
}

// Listens on 127.0.0.1:1455 while a sign-in is pending. Works when the owner's browser is on this machine;
// otherwise the owner pastes the callback URL into the Connections card.
export function listenForCallback(onUrl: (url: string) => Promise<void>, appUrl: string) {
  loopback?.close();
  const srv = createServer(async (req, res) => {
    if (!req.url?.startsWith("/auth/callback")) return res.writeHead(404).end();
    try {
      await onUrl(`http://127.0.0.1:${LOOPBACK_PORT}${req.url}`);
      res.writeHead(302, { location: `${appUrl}/connections?chatgpt=connected` }).end();
    } catch (e) {
      res.writeHead(302, { location: `${appUrl}/connections?chatgpt_error=${encodeURIComponent((e as Error).message)}` }).end();
    }
    srv.close();
  });
  srv.on("error", () => {}); // port busy: paste fallback still works
  // In Docker set OAUTH_LISTEN_HOST=0.0.0.0 and publish 127.0.0.1:1455:1455 so the host's browser can reach it.
  srv.listen(LOOPBACK_PORT, process.env.OAUTH_LISTEN_HOST || "127.0.0.1");
  setTimeout(() => srv.close(), 15 * 60_000).unref();
  loopback = srv;
}

export async function revoke(secret: ChatgptSecret) {
  try {
    const disc = (await (await fetch(`${ISSUER}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(8000) })).json()) as any;
    if (!disc.revocation_endpoint) return;
    await fetch(disc.revocation_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: secret.refreshToken, token_type_hint: "refresh_token", client_id: secret.clientId }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    // Best effort; local tokens are deleted regardless.
  }
}

export function chatgptAdapter(opts: {
  getSecret: () => ChatgptSecret | null;
  saveSecret: (s: ChatgptSecret | null) => void;
  fallbackModels: ModelInfo[];
}): ProviderAdapter {
  let refreshing: Promise<ChatgptSecret | null> | null = null;

  // Refresh tokens rotate, so refreshes are serialized.
  async function accessToken(): Promise<string | null> {
    const s = opts.getSecret();
    if (!s) return null;
    if (s.expiresAt - 60_000 > Date.now()) return s.accessToken;
    refreshing ??= (async () => {
      try {
        const tok = await tokenRequest({
          grant_type: "refresh_token",
          client_id: s.clientId,
          refresh_token: s.refreshToken,
          resource: RESOURCE,
        });
        const next = {
          ...s,
          accessToken: tok.access_token,
          refreshToken: tok.refresh_token || s.refreshToken,
          idToken: tok.id_token || s.idToken,
          expiresAt: Date.now() + tok.expires_in * 1000,
        };
        opts.saveSecret(next);
        return next;
      } catch {
        opts.saveSecret(null);
        return null;
      } finally {
        refreshing = null;
      }
    })();
    return (await refreshing)?.accessToken ?? null;
  }

  return {
    id: "chatgpt",
    async status(): Promise<ProviderStatus> {
      return (await accessToken()) ? "ready" : "signed_out";
    },
    async listModels() {
      const token = await accessToken();
      if (!token) return opts.fallbackModels;
      try {
        const r = await fetch(`${RESOURCE}/models`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) });
        const body = (await r.json()) as { models?: { slug: string; display_name?: string; visibility?: string }[] };
        const list = (body.models || []).filter((m) => m.visibility === "list").map((m) => ({ id: m.slug, label: m.display_name || m.slug }));
        return list.length ? list : opts.fallbackModels;
      } catch {
        return opts.fallbackModels;
      }
    },
    async *send({ history, model, signal, report }) {
      const token = await accessToken();
      if (!token) throw new ProviderError("ChatGPT is signed out. Ask the owner to sign in again under Connections.", false);
      let r: Response;
      try {
        r = await fetch(`${RESOURCE}/responses`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          signal,
          body: JSON.stringify({
            model,
            instructions: SYSTEM_PROMPT,
            input: history.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content })),
            store: false,
            stream: true,
          }),
        });
      } catch {
        if (signal.aborted) return;
        throw new ProviderError("Can't reach the OpenAI API.");
      }
      if (!r.ok || !r.body) {
        const text = await r.text().catch(() => "");
        throw new ProviderError(`OpenAI error ${r.status}: ${text.slice(0, 300)}`, r.status >= 500 || r.status === 429);
      }
      for await (const { event, data } of sseData(r.body)) {
        const ev = JSON.parse(data);
        const type = ev.type || event;
        if (type === "response.output_text.delta") yield ev.delta as string;
        else if (type === "response.completed") {
          if (ev.response?.usage?.output_tokens) report?.({ outputTokens: ev.response.usage.output_tokens });
          return;
        } else if (type === "response.failed" || type === "error") {
          const err = ev.response?.error || ev.error || ev;
          const code = err?.code || "";
          if (String(code).startsWith("subscription_sharing_usage"))
            throw new ProviderError("The ChatGPT plan's included usage is used up or unavailable right now.", false);
          throw new ProviderError(`ChatGPT error: ${err?.message || code || "request failed"}`);
        } else if (type === "response.incomplete") {
          throw new ProviderError(`ChatGPT stopped early (${ev.response?.incomplete_details?.reason || "incomplete"}).`);
        }
      }
    },
  };
}
