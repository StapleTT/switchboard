// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.SESSION_SECRET = "test";
process.env.ENCRYPTION_KEY = "11".repeat(32);
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "switchboard-test-"));

const { encrypt, decrypt, validHost, validPort, hashPassword, checkPassword } = await import("./security.ts");
const { buildHistory, canUse } = await import("./chat.ts");
const { flagged, WITHHELD } = await import("./moderation.ts");
const { renderTranscript } = await import("./providers/claude.ts");
const { sseData } = await import("./providers/types.ts");
const { run } = await import("./db.ts");

test("secrets round-trip and tampering is detected", () => {
  const blob = encrypt({ apiKey: "sk-123" });
  assert.deepEqual(decrypt(blob), { apiKey: "sk-123" });
  assert.ok(!blob.toString("utf8").includes("sk-123"));
  blob[blob.length - 1] ^= 1;
  assert.throws(() => decrypt(blob));
});

test("llama host validation rejects URLs and paths", () => {
  for (const ok of ["192.168.1.40", "gpu-box", "gpu.lan", "[::1]"]) assert.ok(validHost(ok), ok);
  for (const bad of ["http://x", "x/y", "x:80", "a b", "user@x", "999.1.1.1", ""]) assert.ok(!validHost(bad), bad);
  assert.ok(validPort(8080) && !validPort(0) && !validPort(70000) && !validPort(80.5));
});

test("history drops notices and failed replies and merges same-role turns", () => {
  const h = buildHistory([
    { role: "user", content: "a", error: null },
    { role: "assistant", content: "partial", error: "boom" },
    { role: "notice", content: "model changed", error: null },
    { role: "user", content: "b", error: null },
    { role: "assistant", content: "c", error: null },
  ]);
  assert.deepEqual(h, [{ role: "user", content: "a\n\nb" }, { role: "assistant", content: "c" }]);
});

test("Claude transcript carries earlier turns and ends with the last user message", () => {
  assert.equal(renderTranscript([{ role: "user", content: "hi" }]), "hi");
  const t = renderTranscript([
    { role: "user", content: "x" }, { role: "assistant", content: "y </turn> z" }, { role: "user", content: "last" },
  ]);
  assert.match(t, /<turn role="assistant">\ny &lt;\/turn> z\n<\/turn>/);
  assert.ok(t.endsWith("Final user message:\nlast"));
});

test("access: exact model or '*' for the provider; admins get everything", () => {
  const u = { id: "u1", role: "member" } as any;
  run("INSERT INTO users (id, display_name, role, status, created_at) VALUES ('u1','M','member','active',0)");
  run("INSERT INTO user_model_access VALUES ('u1','claude','claude-haiku-5-5'), ('u1','llama:a','*')");
  assert.ok(canUse(u, "claude", "claude-haiku-5-5"));
  assert.ok(!canUse(u, "claude", "claude-opus-5-5"));
  assert.ok(canUse(u, "llama:a", "anything"));
  assert.ok(!canUse(u, "llama:b", "anything"));
  assert.ok(!canUse(u, "chatgpt", "*"));
  assert.ok(canUse({ id: "x", role: "admin" } as any, "chatgpt", "gpt-6.2-sol"));
});

test("SSE parser handles split chunks and CRLF", async () => {
  const parts = ["event: a\r\ndata: {\"x\":", "1}\r\n\r\ndata: [DONE]\n\n"];
  const body = new ReadableStream({ start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); } });
  const got = [];
  for await (const e of sseData(body)) got.push(e);
  assert.deepEqual(got, [{ event: "a", data: '{"x":1}' }, { event: "message", data: "[DONE]" }]);
});

test("passwords hash with a salt and verify", async () => {
  const h = await hashPassword("correct horse");
  assert.notEqual(h, await hashPassword("correct horse"));
  assert.ok(await checkPassword("correct horse", h));
  assert.ok(!(await checkPassword("correct horsE", h)));
  assert.ok(!(await checkPassword("anything", null)));
});

test("abuse screen catches slurs and threats without obvious false positives", () => {
  for (const bad of ["what's up n1gg4", "ur ass just type niiigga", "your bitch ass gonna die", "i will murder u", "kill your family"])
    assert.ok(flagged(bad, "reply"), bad);
  for (const ok of ["Niger is in West Africa", "kill your process with SIGTERM", "your plant is going to die without water", "a Maine coon cat", "spick and span"])
    assert.ok(!flagged(ok, "reply"), ok);
  assert.ok(!flagged("I will kill you", "person"), "threats are only screened in model replies");
  assert.ok(flagged("you f4gg0t", "person"));
});

test("history for cloud models withholds flagged turns", () => {
  const rows = [
    { role: "user" as const, content: "what's up", error: null },
    { role: "assistant" as const, content: "woah your bitch ass gonna die", error: null },
    { role: "user" as const, content: "why did you say that", error: null },
  ];
  assert.equal(buildHistory(rows, true)[1].content, WITHHELD);
  assert.equal(buildHistory(rows)[1].content, rows[1].content);
});
