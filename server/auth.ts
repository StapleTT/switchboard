import { Hono, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { getConnInfo } from "@hono/node-server/conninfo";
import { audit, get, run, tx, type UserRow } from "./db.ts";
import { env } from "./env.ts";
import { checkPassword, hashPassword, hashToken, newCode, newToken, passwordProblem, rateLimited, readBody, usernameProblem } from "./security.ts";

export type Env = { Variables: { user: UserRow } };

const COOKIE = "sb_session";
const DAY = 86_400_000;

export const isAdmin = (u: UserRow) => u.role === "owner" || u.role === "admin";

export function userIsLive(u: UserRow, now = Date.now()) {
  return u.status !== "disabled" && !u.revoked_at && (!u.is_temporary || (u.expires_at ?? 0) > now);
}

export function issueLoginToken(userId: string, purpose: "owner_setup" | "temp_code", expiresAt: number, token = newToken()): string {
  run("INSERT INTO login_tokens (token_hash, user_id, purpose, expires_at) VALUES (?,?,?,?)", hashToken(token), userId, purpose, expiresAt);
  return token;
}

// A fresh 6-digit code for a temporary login. Replaces any earlier code; sessions already open stay open.
export function issueTempCode(userId: string, expiresAt: number): string {
  const now = Date.now();
  run("DELETE FROM login_tokens WHERE purpose = 'temp_code' AND (user_id = ? OR expires_at <= ?)", userId, now);
  for (;;) {
    const code = newCode();
    if (!get("SELECT 1 FROM login_tokens WHERE token_hash = ?", hashToken(code))) return issueLoginToken(userId, "temp_code", expiresAt, code);
  }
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

const ip = (c: Parameters<MiddlewareHandler>[0]) => getConnInfo(c).remote.address || "unknown";
const TOO_MANY = { error: "Too many attempts. Wait a few minutes and try again." };

authRoutes.post("/api/auth/login", async (c) => {
  const b = await readBody(c);
  const username = String(b.username || "").trim().toLowerCase().slice(0, 254);
  const password = String(b.password || "").slice(0, 200);
  if (rateLimited(`login-ip:${ip(c)}`, 20, 15 * 60_000) || rateLimited(`login-user:${username}`, 10, 15 * 60_000)) return c.json(TOO_MANY, 429);
  const user = get<UserRow>("SELECT * FROM users WHERE username = ? AND is_temporary = 0", username);
  const ok = await checkPassword(password, user?.password_hash);
  if (!user || !ok || !userIsLive(user)) return c.json({ error: "Wrong username or password." }, 401);
  startSession(c, user);
  return c.json({ ok: true });
});

// ponytail: 6 digits is a small space. The global limit caps guessing at 30 tries an hour across all IPs
// (and lets someone block code sign-in for that hour). Longer codes if that ceiling matters.
authRoutes.post("/api/auth/code", async (c) => {
  const code = String((await readBody(c)).code || "").replace(/\D/g, "");
  if (code.length !== 6) return c.json({ error: "Enter the 6-digit code." }, 400);
  if (rateLimited(`code-ip:${ip(c)}`, 10, 15 * 60_000) || rateLimited("code-all", 30, 60 * 60_000)) return c.json(TOO_MANY, 429);
  const now = Date.now();
  const t = get<{ user_id: string; expires_at: number }>("SELECT user_id, expires_at FROM login_tokens WHERE token_hash = ? AND purpose = 'temp_code'", hashToken(code));
  const user = t && get<UserRow>("SELECT * FROM users WHERE id = ?", t.user_id);
  if (!t || !user) return c.json({ error: "That code isn't valid. Check it, or ask for a new one." }, 401);
  if (t.expires_at <= now || !userIsLive(user, now)) return c.json({ error: "This code has expired. Ask the person who gave it to you for a new one." }, 401);
  run("UPDATE login_tokens SET used_at = COALESCE(used_at, ?) WHERE token_hash = ?", now, hashToken(code));
  startSession(c, user);
  return c.json({ ok: true });
});

// First run (or after --reset-owner-password): the owner picks a username and password through a printed link.
authRoutes.post("/api/auth/setup", async (c) => {
  const b = await readBody(c);
  if (rateLimited(`setup-ip:${ip(c)}`, 20, 15 * 60_000)) return c.json(TOO_MANY, 429);
  const username = String(b.username || "").trim().toLowerCase();
  const problem = usernameProblem(username) || passwordProblem(b.password);
  if (problem) return c.json({ error: problem }, 400);
  const hash = await hashPassword(b.password);
  const now = Date.now();
  const result = tx(() => {
    const t = get<{ user_id: string }>(
      "SELECT user_id FROM login_tokens WHERE token_hash = ? AND purpose = 'owner_setup' AND used_at IS NULL AND expires_at > ?", hashToken(String(b.token || "")), now);
    const owner = t && get<UserRow>("SELECT * FROM users WHERE id = ? AND role = 'owner'", t.user_id);
    if (!owner) return "link";
    if (get("SELECT 1 FROM users WHERE username = ? AND id != ?", username, owner.id)) return "taken";
    run("UPDATE login_tokens SET used_at = ? WHERE purpose = 'owner_setup'", now);
    run("UPDATE users SET username = ?, password_hash = ?, display_name = CASE display_name WHEN 'Owner' THEN ? ELSE display_name END WHERE id = ?", username, hash, username, owner.id);
    return owner;
  });
  if (result === "link") return c.json({ error: "This setup link is invalid or was already used. Restart the server to print a new one." }, 400);
  if (result === "taken") return c.json({ error: "That username is taken." }, 409);
  audit(result.id, "owner.setup", result.id, { username });
  startSession(c, { ...result, username });
  return c.json({ ok: true });
});

authRoutes.post("/api/me/password", requireUser, async (c) => {
  const u = c.get("user");
  if (u.is_temporary) return c.json({ error: "Temporary logins don't have a password." }, 403);
  const b = await readBody(c);
  if (rateLimited(`pw-change:${u.id}`, 10, 15 * 60_000)) return c.json(TOO_MANY, 429);
  const problem = passwordProblem(b.password);
  if (problem) return c.json({ error: problem }, 400);
  // 400, not 401: a wrong current password must not sign the person out.
  if (!(await checkPassword(String(b.current || ""), u.password_hash))) return c.json({ error: "Your current password is wrong." }, 400);
  run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(b.password), u.id);
  run("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL", Date.now(), u.id, hashToken(getCookie(c, COOKIE)!));
  audit(u.id, "password.changed", u.id);
  return c.json({ ok: true });
});

authRoutes.post("/api/auth/logout", (c) => {
  const token = getCookie(c, COOKIE);
  if (token) run("UPDATE sessions SET revoked_at = ? WHERE id = ?", Date.now(), hashToken(token));
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ ok: true });
});

export function bootstrapOwner() {
  let owner = get<UserRow>("SELECT * FROM users WHERE role = 'owner'");
  if (owner && process.argv.includes("--reset-owner-password")) {
    run("UPDATE users SET password_hash = NULL WHERE id = ?", owner.id);
    run("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", Date.now(), owner.id);
    audit(null, "owner.password_reset", owner.id);
    owner = { ...owner, password_hash: null };
  }
  if (owner?.password_hash) return;
  let id = owner?.id;
  if (!id) {
    id = crypto.randomUUID();
    run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (?,?,?,?,?)", id, "Owner", "owner", "invited", Date.now());
  }
  run("DELETE FROM login_tokens WHERE purpose = 'owner_setup'");
  const token = issueLoginToken(id, "owner_setup", Date.now() + DAY);
  // Printed on every start until the owner has set a password.
  console.log(`\nSet up the owner account (link valid 24 hours, works once):\n  ${env.appUrl}/setup?token=${token}\n`);
}
