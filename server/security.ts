import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { env } from "./env.ts";

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (t: string) => createHmac("sha256", env.sessionSecret).update(t).digest("hex");

// Six digits for temporary logins. Stored only as an HMAC, like every other login secret.
export const newCode = () => String(randomInt(1_000_000)).padStart(6, "0");

// scrypt, parameters stored with the hash so they can be raised later.
const SCRYPT = { N: 65536, r: 8, p: 1 };
const derive = (pw: string, salt: Buffer, o: ScryptOptions) =>
  new Promise<Buffer>((ok, fail) => scrypt(pw.normalize("NFKC"), salt, 32, { ...o, maxmem: 256 * 1024 * 1024 }, (e, k) => (e ? fail(e) : ok(k))));

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(pw, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

// Always does the full work, even with no stored hash, so timing doesn't reveal which usernames exist.
export async function checkPassword(pw: string, stored: string | null | undefined): Promise<boolean> {
  const [, N, r, p, salt, key] = (stored || "").split("$");
  if (!key) {
    await derive(pw, Buffer.alloc(16), SCRYPT);
    return false;
  }
  const got = await derive(pw, Buffer.from(salt, "base64"), { N: +N, r: +r, p: +p });
  return timingSafeEqual(got, Buffer.from(key, "base64"));
}

export const passwordProblem = (pw: unknown) =>
  typeof pw !== "string" || pw.length < 8 ? "Use at least 8 characters." : pw.length > 200 ? "Use at most 200 characters." : null;

export const USERNAME = /^[a-z0-9][a-z0-9._-]{1,31}$/;
export const usernameProblem = (u: string) =>
  USERNAME.test(u) ? null : "Usernames are 2 to 32 characters: lowercase letters, digits, dot, dash or underscore.";

// AES-256-GCM. Layout: 12-byte IV | 16-byte tag | ciphertext.
export function encrypt(value: unknown): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", env.encryptionKey, iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}

export function decrypt<T>(blob: Uint8Array | null): T | null {
  if (!blob) return null;
  const b = Buffer.from(blob);
  const d = createDecipheriv("aes-256-gcm", env.encryptionKey, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8"));
}

// Sliding-window limiter, in memory.
// ponytail: per-process memory, resets on restart; fine for one single-process app.
const hits = new Map<string, number[]>();
export function rateLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    return true;
  }
  list.push(now);
  hits.set(key, list);
  return false;
}

// Hostname, IPv4 or bracketed IPv6 only. No scheme, no path, no userinfo.
export function validHost(host: string): boolean {
  if (host.length > 253) return false;
  if (/^\[[0-9a-f:.]+\]$/i.test(host)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return host.split(".").every((n) => Number(n) <= 255);
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(host);
}

export const validPort = (p: unknown) => Number.isInteger(p) && (p as number) > 0 && (p as number) < 65536;

// JSON request body as a loose object ({} when missing or malformed). Fields are validated by each route.
export const readBody = (c: { req: { json(): Promise<unknown> } }): Promise<Record<string, any>> =>
  c.req.json().then((b) => (b && typeof b === "object" ? (b as Record<string, any>) : {}), () => ({}));
