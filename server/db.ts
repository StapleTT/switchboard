import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { env } from "./env.ts";

mkdirSync(env.dataDir, { recursive: true });
export const db = new DatabaseSync(join(env.dataDir, "switchboard.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");

// Append-only. Each entry runs once; PRAGMA user_version tracks progress.
const migrations = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('owner','admin','member','guest')),
    status TEXT NOT NULL CHECK (status IN ('active','invited','disabled')),
    is_temporary INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    revoked_at INTEGER,
    daily_message_cap INTEGER,
    created_at INTEGER NOT NULL,
    last_active_at INTEGER,
    prefs_json TEXT NOT NULL DEFAULT '{}',
    CHECK (is_temporary = 0 OR expires_at IS NOT NULL)
  );
  CREATE UNIQUE INDEX one_owner ON users(role) WHERE role = 'owner';

  CREATE TABLE user_model_access (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    PRIMARY KEY (user_id, provider, model)
  );

  CREATE TABLE providers (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('claude','chatgpt','llama')),
    label TEXT NOT NULL,
    config_json TEXT NOT NULL DEFAULT '{}',
    secret_enc BLOB,
    poll_enabled INTEGER NOT NULL DEFAULT 1,
    last_status TEXT,
    last_seen_at INTEGER,
    last_models_json TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX conversations_user ON conversations(user_id, updated_at);

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user','assistant','notice')),
    content TEXT NOT NULL,
    provider TEXT,
    model TEXT,
    latency_ms INTEGER,
    tokens_per_sec REAL,
    error TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX messages_conversation ON messages(conversation_id, created_at);

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,               -- HMAC of the cookie value, never the value itself
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked_at INTEGER
  );

  CREATE TABLE login_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('magic_link','temp_login')),
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id TEXT,
    action TEXT NOT NULL,
    target TEXT,
    detail_json TEXT,
    created_at INTEGER NOT NULL
  );
  `,
  // Username + password sign-in replaces email links. Temporary logins use 6-digit codes.
  `
  ALTER TABLE users ADD COLUMN username TEXT;
  ALTER TABLE users ADD COLUMN password_hash TEXT;
  UPDATE users SET username = lower(email) WHERE is_temporary = 0;
  CREATE UNIQUE INDEX users_username ON users(username);
  DROP TABLE login_tokens;
  CREATE TABLE login_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('owner_setup','temp_code')),
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  `,
];

const version = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
for (let i = version; i < migrations.length; i++) {
  db.exec("BEGIN");
  db.exec(migrations[i]);
  db.exec(`PRAGMA user_version = ${i + 1}`);
  db.exec("COMMIT");
}

export const all = <T>(sql: string, ...p: SQLInputValue[]) => db.prepare(sql).all(...p) as T[];
export const get = <T>(sql: string, ...p: SQLInputValue[]) => db.prepare(sql).get(...p) as T | undefined;
export const run = (sql: string, ...p: SQLInputValue[]) => db.prepare(sql).run(...p);

export function tx<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function audit(actor: string | null, action: string, target: string | null, detail?: unknown) {
  run(
    "INSERT INTO audit_log (actor_user_id, action, target, detail_json, created_at) VALUES (?,?,?,?,?)",
    actor, action, target, detail === undefined ? null : JSON.stringify(detail), Date.now(),
  );
}

export interface UserRow {
  id: string;
  email: string | null; // unused since v2, kept for old rows
  username: string | null;
  password_hash: string | null;
  display_name: string;
  role: "owner" | "admin" | "member" | "guest";
  status: "active" | "invited" | "disabled";
  is_temporary: number;
  expires_at: number | null;
  revoked_at: number | null;
  daily_message_cap: number | null;
  created_at: number;
  last_active_at: number | null;
  prefs_json: string;
}

export interface ProviderRow {
  id: string;
  kind: "claude" | "chatgpt" | "llama";
  label: string;
  config_json: string;
  secret_enc: Uint8Array | null;
  poll_enabled: number;
  last_status: string | null;
  last_seen_at: number | null;
  last_models_json: string | null;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "notice";
  content: string;
  provider: string | null;
  model: string | null;
  latency_ms: number | null;
  tokens_per_sec: number | null;
  error: string | null;
  created_at: number;
}
