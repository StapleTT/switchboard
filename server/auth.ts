import { Hono, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { getConnInfo } from "@hono/node-server/conninfo";
import nodemailer from "nodemailer";
import { get, run, tx, type UserRow } from "./db.ts";
import { env } from "./env.ts";
import { hashToken, newToken, rateLimited, readBody } from "./security.ts";

export type Env = { Variables: { user: UserRow } };

const COOKIE = "sb_session";
const DAY = 86_400_000;
const MAGIC_TTL = 15 * 60_000;

export const isAdmin = (u: UserRow) => u.role === "owner" || u.role === "admin";

export function userIsLive(u: UserRow, now = Date.now()) {
  return u.status !== "disabled" && !u.revoked_at && (!u.is_temporary || (u.expires_at ?? 0) > now);
}

export function issueLoginToken(userId: string, purpose: "magic_link" | "temp_login", expiresAt: number): string {
  const token = newToken();
  run("INSERT INTO login_tokens (token_hash, user_id, purpose, expires_at) VALUES (?,?,?,?)", hashToken(token), userId, purpose, expiresAt);
  return token;
}

export const magicLinkUrl = (userId: string) =>
  `${env.appUrl}/auth/callback?token=${issueLoginToken(userId, "magic_link", Date.now() + MAGIC_TTL)}`;

const mailer = env.smtp
  ? nodemailer.createTransport({
      host: env.smtp.host,
      port: env.smtp.port,
      secure: env.smtp.port === 465,
      auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
    })
  : null;

// Returns false when SMTP isn't configured; the admin copies the link from the Users screen instead.
export async function sendSignInEmail(to: string, url: string, invite: boolean): Promise<boolean> {
  if (!mailer) return false;
  const intro = invite ? "You've been invited to Switchboard." : "Here is your Switchboard sign-in link.";
  await mailer.sendMail({
    from: env.smtp!.from,
    to,
    subject: invite ? "You're invited to Switchboard" : "Sign in to Switchboard",
    text: `${intro}\n\n${url}\n\nThe link works once and expires in 15 minutes.`,
  });
  return true;
}

function startSession(c: Parameters<MiddlewareHandler>[0], user: UserRow) {
  const token = newToken();
  const now = Date.now();
  // Temporary logins never outlive their end time.
  const expiresAt = user.is_temporary ? Math.min(user.expires_at!, now + 30 * DAY) : now + 30 * DAY;
  run("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?,?,?,?)", hashToken(token), user.id, now, expiresAt);
  run("UPDATE users SET last_active_at = ?, status = CASE status WHEN 'invited' THEN 'active' ELSE status END WHERE id = ?", now, user.id);
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: env.secureCookies,
    sameSite: "Lax",
    path: "/",
    expires: new Date(expiresAt),
  });
}

export const requireUser: MiddlewareHandler<Env> = async (c, next) => {
  const token = getCookie(c, COOKIE);
  if (!token) return c.json({ error: "Not signed in", code: "signed_out" }, 401);
  const row = get<UserRow & { s_expires: number; s_revoked: number | null }>(
    `SELECT u.*, s.expires_at AS s_expires, s.revoked_at AS s_revoked
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
    hashToken(token),
  );
  const now = Date.now();
  if (row && row.is_temporary && !userIsLive(row, now)) return c.json({ error: "This login has expired.", code: "expired" }, 401);
  if (!row || row.s_revoked || row.s_expires <= now || !userIsLive(row, now)) return c.json({ error: "Not signed in", code: "signed_out" }, 401);
  if (!row.last_active_at || now - row.last_active_at > 60_000) run("UPDATE users SET last_active_at = ? WHERE id = ?", now, row.id);
  const { s_expires: _a, s_revoked: _b, ...user } = row;
  c.set("user", user as UserRow);
  await next();
};

export const requireAdmin: MiddlewareHandler<Env> = async (c, next) => {
  if (!isAdmin(c.get("user"))) return c.json({ error: "Owner or admin only" }, 403);
  await next();
};

export const authRoutes = new Hono<Env>();

authRoutes.post("/api/auth/magic-link", async (c) => {
  const body = await readBody(c);
  const email = String(body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return c.json({ error: "Enter a valid email address." }, 400);
  const ip = getConnInfo(c).remote.address || "unknown";
  if (rateLimited(`ml-ip:${ip}`, 20, 15 * 60_000) || rateLimited(`ml-email:${email}`, 5, 15 * 60_000))
    return c.json({ error: "Too many requests. Wait a few minutes and try again." }, 429);
  const user = get<UserRow>("SELECT * FROM users WHERE email = ? AND is_temporary = 0", email);
  if (user && userIsLive(user)) {
    await sendSignInEmail(email, magicLinkUrl(user.id), false).catch((e) => console.error("SMTP send failed:", e.message));
  }
  // Same answer either way, so the form doesn't reveal who is listed.
  return c.json({ ok: true });
});

function consume(token: string, purpose: "magic_link" | "temp_login") {
  const now = Date.now();
  return tx(() => {
    const t = get<{ user_id: string; expires_at: number; used_at: number | null }>(
      "SELECT user_id, expires_at, used_at FROM login_tokens WHERE token_hash = ? AND purpose = ?", hashToken(token), purpose);
    if (!t || t.expires_at <= now || (purpose === "magic_link" && t.used_at)) return null;
    // Magic links work once; temporary-login links work on several devices until they expire.
    run("UPDATE login_tokens SET used_at = COALESCE(used_at, ?) WHERE token_hash = ?", now, hashToken(token));
    const user = get<UserRow>("SELECT * FROM users WHERE id = ?", t.user_id);
    return user && userIsLive(user, now) ? user : null;
  });
}

authRoutes.get("/auth/callback", (c) => {
  const user = consume(c.req.query("token") || "", "magic_link");
  if (!user || user.is_temporary) return c.redirect("/signin?error=link");
  startSession(c, user);
  return c.redirect("/");
});

authRoutes.get("/t/:token", (c) => {
  const user = consume(c.req.param("token"), "temp_login");
  if (!user) return c.redirect("/signin?error=expired");
  startSession(c, user);
  return c.redirect("/");
});

authRoutes.post("/api/auth/logout", (c) => {
  const token = getCookie(c, COOKIE);
  if (token) run("UPDATE sessions SET revoked_at = ? WHERE id = ?", Date.now(), hashToken(token));
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ ok: true });
});

export function bootstrapOwner() {
  const owner = get<UserRow>("SELECT * FROM users WHERE role = 'owner'");
  if (owner && owner.status !== "invited") return;
  let id = owner?.id;
  if (!id) {
    id = crypto.randomUUID();
    run(
      "INSERT INTO users (id, email, display_name, role, status, created_at) VALUES (?,?,?,?,?,?)",
      id, env.ownerEmail, env.ownerEmail.split("@")[0], "owner", "invited", Date.now(),
    );
  }
  // Printed on every start until the owner has signed in once.
  console.log(`\nOwner sign-in link (valid 15 minutes, works once):\n  ${magicLinkUrl(id)}\n`);
}
