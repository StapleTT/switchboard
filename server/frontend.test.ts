import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.SESSION_SECRET = "frontend-test";
process.env.ENCRYPTION_KEY = "11".repeat(32);
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "switchboard-frontend-db-"));

const { frontendRoutes } = await import("./frontend.ts");
const { run } = await import("./db.ts");
const { hashToken } = await import("./security.ts");

const manifest = {
  "index.html": { file: "assets/cover.js", imports: ["shared"], dynamicImports: ["App.tsx"] },
  "App.tsx": { file: "assets/signin.js", imports: ["shared"], css: ["assets/signin.css"], assets: ["assets/font.woff2"], dynamicImports: ["Workspace.tsx"] },
  "Workspace.tsx": { file: "assets/workspace.js", imports: ["private", "shared"] },
  shared: { file: "assets/shared.js" },
  private: { file: "assets/private.js", css: ["assets/private.css"], assets: ["assets/private.png"] },
};

function fixture(buildManifest = manifest) {
  const root = mkdtempSync(join(tmpdir(), "switchboard-frontend-"));
  for (const folder of [".vite", "assets", "securly", "logos"]) mkdirSync(join(root, folder));
  writeFileSync(join(root, ".vite/manifest.json"), JSON.stringify(buildManifest));
  for (const file of ["index.html", "theme.js", "assets/cover.js", "assets/signin.js", "assets/signin.css", "assets/font.woff2", "assets/shared.js", "assets/workspace.js", "assets/private.js", "assets/private.css", "assets/private.png", "securly/logo.svg", "logos/provider.png", "assets/workspace.js.map"]) {
    writeFileSync(join(root, file), `contents:${file}`);
  }
  return frontendRoutes(root);
}

test("cover and sign-in dependencies are public; workspace files and logos require a session", async () => {
  const app = fixture();
  for (const path of ["/", "/signin", "/setup?token=preserved", "/theme.js", "/assets/cover.js", "/assets/signin.js", "/assets/signin.css", "/assets/font.woff2", "/assets/shared.js", "/securly/logo.svg"]) {
    const response = await app.request(path);
    assert.equal(response.status, 200, path);
    await response.text();
  }
  for (const path of ["/assets/workspace.js", "/assets/private.js", "/assets/private.css", "/assets/private.png", "/logos/provider.png"]) {
    for (const method of ["GET", "HEAD"]) {
      const response = await app.request(path, { method, headers: { Range: "bytes=0-4" } });
      assert.equal(response.status, 401, `${method} ${path}`);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.ok(!(await response.text()).includes("contents:"));
    }
  }
});

test("signed-in users receive private files; revoked, disabled and expired sessions cannot", async () => {
  const app = fixture();
  const userId = crypto.randomUUID();
  const session = crypto.randomUUID();
  const now = Date.now();
  run("INSERT INTO users (id, display_name, role, status, created_at) VALUES (?, 'Member', 'member', 'active', ?)", userId, now);
  run("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?,?,?,?)", hashToken(session), userId, now, now + 60_000);
  const headers = { Cookie: `sb_session=${session}` };
  for (const path of ["/assets/workspace.js", "/assets/private.js", "/assets/private.css", "/assets/private.png", "/logos/provider.png"]) {
    const response = await app.request(path, { headers });
    assert.equal(response.status, 200, path);
    assert.equal(await response.text(), `contents:${path.slice(1)}`);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(response.headers.get("vary"), "Cookie");
  }
  run("UPDATE sessions SET revoked_at = ? WHERE id = ?", now, hashToken(session));
  assert.equal((await app.request("/assets/workspace.js", { headers })).status, 401);
  run("UPDATE sessions SET revoked_at = NULL WHERE id = ?", hashToken(session));
  run("UPDATE users SET status = 'disabled' WHERE id = ?", userId);
  assert.equal((await app.request("/assets/workspace.js", { headers })).status, 401);
  run("UPDATE users SET status = 'active', is_temporary = 1, expires_at = ? WHERE id = ?", now - 1, userId);
  assert.equal((await app.request("/assets/workspace.js", { headers })).status, 401);
});

test("metadata, source maps, stale files and encoded paths never serve private source", async () => {
  const app = fixture();
  for (const path of ["/.vite/manifest.json", "/assets/workspace.js.map", "/assets/stale.js", "/main.tsx", "/.env", "/%61ssets/workspace.js", "/assets%2fworkspace.js"]) {
    const response = await app.request(path);
    if (path.includes("%")) assert.ok([401, 404].includes(response.status), path);
    else assert.equal(response.status, 404, path);
    assert.ok(!(await response.text()).includes("contents:"));
  }
});

test("a build that mixes the workspace into public dependencies fails closed", () => {
  assert.throws(() => fixture({ ...manifest, "App.tsx": { ...manifest["App.tsx"], imports: ["Workspace.tsx"] } }), /separate private chunk/);
});
