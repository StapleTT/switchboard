import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

if (existsSync(".env")) process.loadEnvFile(".env");

const dataDir = resolve(process.env.DATA_DIR || "./data");

// A secret not set in the environment is generated once and kept in DATA_DIR/secrets.json,
// so a first `docker compose up` needs no configuration.
// ponytail: the encryption key then sits beside the data it protects; set both in the environment to keep them apart.
function secret(name: string): string {
  if (process.env[name]) return process.env[name];
  const file = join(dataDir, "secrets.json");
  const saved: Record<string, string> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (!saved[name]) {
    saved[name] = randomBytes(32).toString("hex");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify(saved, null, 2) + "\n", { mode: 0o600 });
    console.log(`Generated ${name} and saved it in ${file}.`);
  }
  return saved[name];
}

function parseKey(raw: string): Buffer {
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) {
    console.error("ENCRYPTION_KEY must be 32 bytes (64 hex chars or base64).");
    process.exit(1);
  }
  return key;
}

const appUrl = new URL(process.env.APP_URL || `http://localhost:${process.env.PORT || 8787}`);

export const env = {
  appUrl: appUrl.origin,
  secureCookies: appUrl.protocol === "https:",
  port: Number(process.env.PORT || 8787),
  sessionSecret: secret("SESSION_SECRET"),
  encryptionKey: parseKey(secret("ENCRYPTION_KEY")),
  dataDir,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
  claudeBin: process.env.CLAUDE_BIN || "claude",
  modelsFile: resolve(process.env.MODELS_FILE || "models.json"),
};
