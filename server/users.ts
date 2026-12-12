import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { all, audit, get, run, tx, type UserRow } from "./db.ts";
import { issueTempCode, requireAdmin, requireUser, userIsLive, type Env } from "./auth.ts";
import { accessOf, cutStreams, type Access } from "./chat.ts";
import { hashPassword, passwordProblem, readBody, usernameProblem } from "./security.ts";
import { providerRow } from "./providers/index.ts";

const HOUR = 3_600_000;
const DURATIONS: Record<string, number> = { "1h": HOUR, "1d": 24 * HOUR, "7d": 7 * 24 * HOUR, "30d": 30 * 24 * HOUR };
const ROLES = ["admin", "member", "guest"] as const;

function view(u: UserRow) {
  return {
    id: u.id, username: u.username, hasPassword: !!u.password_hash, displayName: u.display_name, role: u.role, status: u.status,
    isTemporary: !!u.is_temporary, expiresAt: u.expires_at, revokedAt: u.revoked_at,
    expired: !!u.is_temporary && !userIsLive(u), dailyMessageCap: u.daily_message_cap,
    lastActiveAt: u.last_active_at, createdAt: u.created_at, access: accessOf(u.id),
  };
}

function parseAccess(raw: unknown): Access | string {
  if (!Array.isArray(raw) || raw.length > 500) return "Access must be a list.";
  const out: Access = [];
  for (const a of raw) {
    const provider = String(a?.provider || "");
    const model = String(a?.model || "");
    if (!providerRow(provider)) return `Unknown provider ${provider}.`;
    if (!model || model.length > 200) return "Each access entry needs a model.";
    out.push({ provider, model });
  }
  return out;
}

function parseCap(raw: unknown): number | null | string {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n <= 100_000 ? n : "Daily cap must be a positive whole number.";
}

function setAccess(userId: string, access: Access) {
  run("DELETE FROM user_model_access WHERE user_id = ?", userId);
  for (const a of access) run("INSERT OR IGNORE INTO user_model_access (user_id, provider, model) VALUES (?,?,?)", userId, a.provider, a.model);
}

function revokeSessions(userId: string) {
  run("UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", Date.now(), userId);
  cutStreams(userId);
}

const target = (id: string) => get<UserRow>("SELECT * FROM users WHERE id = ?", id);

export const userRoutes = new Hono<Env>();
userRoutes.use("/api/users/*", requireUser, requireAdmin);
userRoutes.use("/api/users", requireUser, requireAdmin);

userRoutes.get("/api/users", (c) =>
  c.json({
    users: all<UserRow>("SELECT * FROM users ORDER BY role = 'owner' DESC, is_temporary, created_at").map(view),
  }),
);

userRoutes.post("/api/users", async (c) => {
  const actor = c.get("user");
  const b = await readBody(c);
  const username = String(b.username || "").trim().toLowerCase();
  const name = String(b.displayName || "").trim().slice(0, 100) || username;
  const role = ROLES.includes(b.role) ? b.role : "member";
  const problem = usernameProblem(username) || passwordProblem(b.password);
  if (problem) return c.json({ error: problem }, 400);
  if (get("SELECT 1 FROM users WHERE username = ?", username)) return c.json({ error: "That username is taken." }, 409);
  const access = parseAccess(b.access ?? []);
  if (typeof access === "string") return c.json({ error: access }, 400);
  const cap = parseCap(b.dailyMessageCap);
  if (typeof cap === "string") return c.json({ error: cap }, 400);

  const id = randomUUID();
  const hash = await hashPassword(b.password);
  tx(() => {
    run("INSERT INTO users (id, username, password_hash, display_name, role, status, daily_message_cap, created_at) VALUES (?,?,?,?,?,?,?,?)",
      id, username, hash, name, role, "invited", cap, Date.now());
    setAccess(id, access);
  });
  audit(actor.id, "user.added", id, { username, role, access });
  return c.json({ user: view(target(id)!) });
});

userRoutes.patch("/api/users/:id", async (c) => {
  const actor = c.get("user");
  const u = target(c.req.param("id"));
  if (!u) return c.json({ error: "Not found" }, 404);
  if (u.role === "owner" && actor.role !== "owner") return c.json({ error: "Only the owner can edit the owner." }, 403);
  const b = await readBody(c);
  const name = b.displayName === undefined ? u.display_name : String(b.displayName).trim().slice(0, 100);
  if (!name) return c.json({ error: "Enter a name." }, 400);
  let role = u.role;
  if (b.role !== undefined && u.role !== "owner") {
    if (!ROLES.includes(b.role)) return c.json({ error: "Unknown role." }, 400);
    if (u.is_temporary && b.role !== "guest") return c.json({ error: "Temporary logins are always guests." }, 400);
    role = b.role;
  }
  const cap = b.dailyMessageCap === undefined ? u.daily_message_cap : parseCap(b.dailyMessageCap);
  if (typeof cap === "string") return c.json({ error: cap }, 400);
  run("UPDATE users SET display_name = ?, role = ?, daily_message_cap = ? WHERE id = ?", name, role, cap, u.id);
  audit(actor.id, "user.updated", u.id, { displayName: name, role, dailyMessageCap: cap });
  return c.json({ user: view(target(u.id)!) });
});

userRoutes.put("/api/users/:id/access", async (c) => {
  const u = target(c.req.param("id"));
  if (!u) return c.json({ error: "Not found" }, 404);
  if (u.role === "owner") return c.json({ error: "The owner always has access to everything." }, 400);
  const access = parseAccess(await readBody(c));
  if (typeof access === "string") return c.json({ error: access }, 400);
  setAccess(u.id, access);
  audit(c.get("user").id, "access.changed", u.id, { access });
  return c.json({ user: view(target(u.id)!) });
});

userRoutes.delete("/api/users/:id", (c) => {
  const actor = c.get("user");
  const u = target(c.req.param("id"));
  if (!u) return c.json({ error: "Not found" }, 404);
  if (u.role === "owner") return c.json({ error: "The owner can't be removed." }, 403);
  if (u.id === actor.id) return c.json({ error: "You can't remove yourself." }, 400);
  revokeSessions(u.id);
  run("DELETE FROM users WHERE id = ?", u.id);
  audit(actor.id, "user.removed", u.id, { username: u.username, name: u.display_name, temporary: !!u.is_temporary });
  return c.json({ ok: true });
});

userRoutes.post("/api/users/temporary", async (c) => {
  const actor = c.get("user");
  const b = await readBody(c);
  const label = String(b.label || "").trim().slice(0, 100);
  if (!label) return c.json({ error: "Give the login a label." }, 400);
  let expiresAt: number;
  if (DURATIONS[b.duration]) expiresAt = Date.now() + DURATIONS[b.duration];
  else if (Number.isFinite(b.expiresAt) && b.expiresAt > Date.now() && b.expiresAt < Date.now() + 366 * 24 * HOUR) expiresAt = b.expiresAt;
  else return c.json({ error: "Pick how long the login lasts." }, 400);
  const access = parseAccess(b.access ?? []);
  if (typeof access === "string") return c.json({ error: access }, 400);
  const cap = parseCap(b.dailyMessageCap);
  if (typeof cap === "string") return c.json({ error: cap }, 400);

  const id = randomUUID();
  const code = tx(() => {
    run(`INSERT INTO users (id, email, display_name, role, status, is_temporary, expires_at, daily_message_cap, created_at)
         VALUES (?, NULL, ?, 'guest', 'active', 1, ?, ?, ?)`, id, label, expiresAt, cap, Date.now());
    setAccess(id, access);
    return issueTempCode(id, expiresAt);
  });
  audit(actor.id, "temp_login.created", id, { label, expiresAt, access });
  return c.json({ user: view(target(id)!), code, expiresAt });
});

userRoutes.post("/api/users/:id/revoke", (c) => {
  const u = target(c.req.param("id"));
  if (!u) return c.json({ error: "Not found" }, 404);
  if (u.role === "owner") return c.json({ error: "The owner can't be revoked." }, 403);
  run("UPDATE users SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?", Date.now(), u.id);
  revokeSessions(u.id);
  audit(c.get("user").id, u.is_temporary ? "temp_login.revoked" : "user.revoked", u.id);
  return c.json({ user: view(target(u.id)!) });
});

// Admin sets a person's password (new users, or a forgotten one). Their open sessions end.
userRoutes.post("/api/users/:id/password", async (c) => {
  const u = target(c.req.param("id"));
  if (!u) return c.json({ error: "Not found" }, 404);
  if (u.is_temporary) return c.json({ error: "Temporary logins use a code, not a password." }, 400);
  if (u.role === "owner") return c.json({ error: "The owner changes their own password." }, 403);
  const b = await readBody(c);
  const problem = passwordProblem(b.password);
  if (problem) return c.json({ error: problem }, 400);
  run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(b.password), u.id);
  revokeSessions(u.id);
  audit(c.get("user").id, "password.set", u.id);
  return c.json({ user: view(target(u.id)!) });
});

// A new code for a temporary login, when the first was lost. The old code stops working.
userRoutes.post("/api/users/:id/code", (c) => {
  const u = target(c.req.param("id"));
  if (!u) return c.json({ error: "Not found" }, 404);
  if (!u.is_temporary) return c.json({ error: "Only temporary logins use codes." }, 400);
  if (!userIsLive(u)) return c.json({ error: "This login has ended." }, 400);
  const code = issueTempCode(u.id, u.expires_at!);
  audit(c.get("user").id, "temp_login.new_code", u.id);
  return c.json({ code, expiresAt: u.expires_at });
});
