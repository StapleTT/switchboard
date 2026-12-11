import { existsSync } from "node:fs";
import { resolve } from "node:path";

if (existsSync(".env")) process.loadEnvFile(".env");

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing ${name} in environment. See .env.example.`);
    process.exit(1);
  }
  return v;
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
  sessionSecret: required("SESSION_SECRET"),
  encryptionKey: parseKey(required("ENCRYPTION_KEY")),
  ownerEmail: required("OWNER_EMAIL").trim().toLowerCase(),
  dataDir: resolve(process.env.DATA_DIR || "./data"),
  smtp: process.env.SMTP_HOST
    ? {
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        user: process.env.SMTP_USER || "",
        pass: process.env.SMTP_PASS || "",
        from: process.env.SMTP_FROM || "Switchboard <switchboard@localhost>",
      }
    : null,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
  claudeBin: process.env.CLAUDE_BIN || "claude",
  modelsFile: resolve(process.env.MODELS_FILE || "models.json"),
};
