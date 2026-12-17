# Switchboard: build brief

A small, self-hosted web app: one chat interface where each message can go to a different AI provider and model. The providers are Claude (through the owner's Claude subscription), ChatGPT (through the owner's ChatGPT subscription) and any llama.cpp server on the network. The owner can invite other people, decide which providers and models each person may use, and hand out temporary logins that expire on their own.

This document is the full spec. The visual design was done on a design canvas; everything needed from it (layout, copy, states, colors) is written out below, so you don't need access to the canvas.

---

## 1. Goals and non-goals

**Goals**

- A plain single-thread chat UI. The user picks a provider and model from a menu in the message bar; the choice applies to the next message. Switching mid-conversation is normal, and the whole history goes to whichever model is picked.
- Three backends behind one adapter interface: Claude, ChatGPT, llama.cpp.
- llama.cpp servers come and go and change their loaded model. The app must notice and show that clearly.
- Multi-user with an allow-list per user (which providers and models), plus temporary logins with an expiry.
- Light mode and a fully monochrome dark mode.

**Non-goals (for v1)**

- Sending one message to several providers at once. Explicitly not wanted.
- Tools, file uploads, images, agents, RAG. Text chat only.
- Public sign-up. Only people the owner adds can get in.

---

## 2. Recommended stack

Keep it boring and single-process. It runs on the owner's machine (or a home server) because the Claude adapter needs the Claude Code CLI installed and signed in there.

- **Runtime:** Node.js 22+ with TypeScript.
- **Server:** Hono or Fastify. Streaming to the browser over Server-Sent Events.
- **Database:** SQLite (better-sqlite3) with Drizzle or Kysely for migrations and queries.
- **Frontend:** React + Vite, plain CSS with custom properties for theming (no UI kit needed).
- **Fonts:** Inter (UI) and JetBrains Mono (hosts, ports, model file names, code).
- **Process:** one `npm start` serving API and built frontend. Provide a Dockerfile too, but note the Claude CLI and its login have to be inside the container or mounted in.

If you have a strong reason to pick something else, say so in the PR description, but don't add infrastructure (no Redis, no Postgres, no queue) for v1.

---

## 3. Provider adapters

All three implement the same interface:

```ts
type Role = "user" | "assistant" | "system";
interface ChatMessage { role: Role; content: string }

interface ProviderAdapter {
  id: "claude" | "chatgpt" | "llama";
  listModels(): Promise<ModelInfo[]>;          // what can be picked right now
  status(): Promise<ProviderStatus>;           // ready | loading | offline | signed_out | error
  send(opts: {
    history: ChatMessage[];                    // full conversation so far, in order
    model: string;                             // model id for this provider
    signal: AbortSignal;                       // user pressed Stop or closed the tab
  }): AsyncIterable<string>;                   // streamed text chunks
}

interface ModelInfo { id: string; label: string; state?: "loaded" | "unloaded" | "loading" }
```

Every stored assistant message records `provider`, `model` and timing (`latency_ms`, and `tokens_per_sec` when the backend reports it). The UI labels each reply with the model that actually wrote it.

### 3.1 Claude (owner's subscription, via Claude Code CLI)

**Important policy constraint:** Anthropic does not allow third-party apps to offer Claude.ai login or to route requests through Free/Pro/Max subscription OAuth tokens. Do **not** implement Claude OAuth, and do **not** read or reuse the CLI's stored tokens. The supported route is running the official Claude Code CLI in headless mode on the host. Per Anthropic's current terms, headless/programmatic use is billed against a separate programmatic credit tied to the plan, not the normal chat allowance. An Anthropic API key is the fallback (and must be supported as an alternative config).

Implementation:

- Spawn `claude -p` per request with streaming JSON output (`--output-format stream-json`; check `claude --help` for whether `--verbose` is also required in print mode on the installed version).
- Pass `--model <id>`. Model ids: `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5` (labels: Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5). Verify against `claude --help` / docs at build time, and keep the list in config so it can change without code edits.
- This is a chat app, not a coding agent: run with tools disabled and a short neutral system prompt. Find the current flags for both in `claude --help` and document what you used.
- History: the CLI takes one prompt, so either (a) render the full history into the prompt as a clearly delimited transcript, or (b) use the CLI's stream-json input format if the installed version supports it. Pick the cleanest one that works and note it. Do not depend on the CLI's own session/resume state, because the conversation may have been on a different provider a turn ago.
- Run the process with a working directory that is an empty temp dir, never the app's own folder.
- Kill the child process on abort. Enforce a timeout (default 180 s).
- `status()`: run `claude auth status` (or the current equivalent) and cache for 60 s. Map "not signed in" to `signed_out`.
- API-key mode: if `ANTHROPIC_API_KEY` is configured and the owner chooses it in Connections, call the Messages API directly with streaming instead of the CLI.

### 3.2 ChatGPT (owner's subscription, via Sign in with ChatGPT)

OpenAI officially supports third-party apps using a ChatGPT Plus/Pro plan through **Sign in with ChatGPT** (OAuth authorization code flow with PKCE). Usage counts against the plan's included allowance, and the user can cap it in ChatGPT settings.

- Implement the OAuth flow from the Connections screen: "Sign in with ChatGPT" button, redirect, callback, store refresh/access tokens **encrypted at rest** (key from env, see section 8). Refresh automatically.
- Read OpenAI's current developer docs for the exact authorization endpoints, the plan-usage scope (reported as `chatgpt.tokens.use.direct`) and which API surface the token is valid for. Do not copy undocumented client ids from other tools.
- Model ids: `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` (labels: GPT-6.2 Astra, GPT-6.2 Sol, GPT-6.1 Terra). Prefer fetching the list from the API if the docs offer a models endpoint for this token; otherwise keep it in config.
- Stream with the Responses or Chat Completions API, whichever the docs say the plan token supports.
- `status()`: `signed_out` when there's no valid token or refresh fails.

### 3.3 llama.cpp (any `llama-server` at host:port)

Plain HTTP to llama-server's OpenAI-compatible API. Support **more than one** llama.cpp server (each is its own entry in Connections, each appears as its own group in the model menu).

- `GET /health`: 200 means ready. **503 means a model is still loading.** Connection refused or timeout means offline.
- `GET /v1/models`: the models the server offers. In router mode (llama-server started with a models directory or presets), each entry includes a status such as `loaded` / `unloaded`; an unloaded model is loaded on demand when a request names it. In single-model mode there is one entry.
- `POST /v1/chat/completions` with `stream: true` and `model` set to the id from `/v1/models`.
- Optional API key per server (llama-server `--api-key`), sent as a Bearer token.

**Health polling (required):**

- Poll `/health` and `/v1/models` every 30 s per server (configurable, can be switched off per server), and also immediately when a user opens the model menu.
- Keep the last good result plus `last_seen_at` and `last_model_ids`.
- If the set of loaded models changes between polls, record a `model_changed` event. When a conversation's last llama.cpp reply came from a model that is no longer loaded, insert a system notice into that conversation (see section 6.1).
- Never block the UI on polling; serve cached status.

---

## 4. Data model (SQLite)

```
users
  id                TEXT PK (uuid)
  email             TEXT UNIQUE NULL          -- NULL for temporary logins
  display_name      TEXT NOT NULL
  role              TEXT NOT NULL             -- owner | admin | member | guest
  status            TEXT NOT NULL             -- active | invited | disabled
  is_temporary      INTEGER NOT NULL DEFAULT 0
  expires_at        INTEGER NULL              -- unix ms, required when is_temporary
  revoked_at        INTEGER NULL
  daily_message_cap INTEGER NULL
  created_at, last_active_at

user_model_access
  user_id           TEXT FK
  provider          TEXT                      -- claude | chatgpt | llama:<server_id>
  model             TEXT                      -- model id, or '*' meaning any model on that provider
  PRIMARY KEY (user_id, provider, model)

providers                                     -- the owner's connections
  id                TEXT PK                   -- 'claude', 'chatgpt', or 'llama:<uuid>'
  kind              TEXT                      -- claude | chatgpt | llama
  label             TEXT
  config_json       TEXT                      -- host, port, mode (cli|api_key), default model...
  secret_enc        BLOB NULL                 -- encrypted tokens / keys
  poll_enabled      INTEGER DEFAULT 1
  last_status       TEXT, last_seen_at INTEGER, last_models_json TEXT

conversations
  id, user_id, title, created_at, updated_at

messages
  id, conversation_id, role                   -- user | assistant | notice
  content           TEXT
  provider          TEXT NULL, model TEXT NULL
  latency_ms        INTEGER NULL, tokens_per_sec REAL NULL
  error             TEXT NULL
  created_at

sessions
  id (random, 32+ bytes), user_id, created_at, expires_at, revoked_at

login_tokens                                  -- magic links and temporary-login links
  token_hash        TEXT PK                   -- store only a hash
  user_id, purpose  -- magic_link | temp_login
  expires_at, used_at NULL

audit_log
  id, actor_user_id, action, target, detail_json, created_at
```

Owner is created on first run (see section 8). There is exactly one owner.

---

## 5. Auth and access control

### 5.1 Signing in to the site

- **Email magic link** for listed users: enter email, get a one-time link valid 15 minutes. If the email isn't on the list, show the same "check your inbox" message (don't reveal who is listed) and send nothing.
- **Passkeys (WebAuthn)** as an optional second method users can add after first sign-in. Nice to have; ship magic links first.
- Email sending via SMTP settings in env. If SMTP isn't configured, the admin can copy the magic link from the Users screen instead.
- Sessions: HTTP-only, Secure, SameSite=Lax cookie. 30-day sessions for normal users. CSRF protection on all mutating routes.

### 5.2 Temporary logins

- Created by owner/admin with: label, duration (1 hour, 1 day, 7 days, 30 days; custom end time is a nice-to-have), allowed models, optional daily message cap.
- Creates a `users` row with `is_temporary = 1`, `role = guest`, `expires_at` set, plus a `temp_login` token. The share link is `https://<host>/t/<token>`. No password.
- Opening the link creates a session whose `expires_at` is the login's `expires_at` (never later).
- When the time passes or the admin clicks **Revoke now**: all sessions for that user stop working on the next request, open streams are cut, and the row shows **Expired**. Expired temp users stay listed (for the record) until deleted.
- The link can be opened on more than one device until it expires (simpler for guests). Note this in the UI copy.

### 5.3 Authorization (enforced on the server, every request)

- A user may send to `(provider, model)` only if `user_model_access` has that exact row or a `'*'` row for that provider. Owner and admins implicitly have everything.
- `GET /api/models` returns only what the current user may use, already merged with live provider status. The model menu is built from this response only.
- `POST /api/chat` re-checks access before calling the adapter. Never trust the client.
- Daily message cap, if set, counts user messages since local midnight. On hitting it, return a clear error the UI shows in the message bar.
- Only owner/admin can see Connections and Users & access. Admins can't remove or demote the owner.
- Log to `audit_log`: user added/removed, access changed, temp login created/revoked, provider connected/disconnected.

---

## 6. Screens

All screens share the theme tokens in section 7. Inter 14 px base, generous spacing, rounded corners (8–14 px), real buttons/inputs/labels, 44 px minimum touch targets.

### 6.1 Chat (main screen)

**Layout:** left sidebar 248 px, main column. Message column centered, max-width ~760 px.

**Sidebar (top to bottom):** app name "Switchboard" with a small three-dot mark; **New chat** button (dark, full width); "Recent" list of the user's conversations (active one highlighted); at the bottom, separated by a line: **Users & access** (owner/admin only), **Connections** (owner/admin only), **Dark mode / Light mode** toggle.

**Header:** conversation title (auto-generated from the first message, editable).

**Messages:**

- User messages: right-aligned dark bubble (`--bubble` / `--bubbleInk`), max-width 560 px, radius 14 14 4 14.
- Assistant messages: no bubble. Above the text a small label row: provider tile + provider name (semibold) + model label + timing (e.g. "Sonnet 5.5 · 4.2s" or "Qwen3-14B-Q4_K_M · 38 tok/s"; llama model names in mono).
- Notices: centered pill, muted text, small refresh icon. Example: "The llama.cpp server now has Llama-3.3-70B loaded. Your next llama.cpp message will use it."
- Streaming: text appears as it arrives; a Stop button replaces Send while streaming.
- Errors: inline under the failed message with a Retry button.

**Message bar (composer):** a rounded box at the bottom with:

- Textarea (2 rows, grows to ~8), placeholder "Message <Provider>…". Enter sends, Shift+Enter newline. Visually hidden label "Message".
- Bottom row, left: **model menu button**, a pill showing provider tile, provider name (semibold), model label (muted) and a chevron. Bottom row, right: square **Send** button (44 px, accent background, up-arrow icon, `aria-label="Send"`).
- No other helper text in the bar.

**Model menu** (opens upward from the pill, ~340 px wide, `role="listbox"`):

- One group per provider the user is allowed to use: header row with tile + name on the left, small mono meta on the right (Claude: "Claude Code"; ChatGPT: "ChatGPT sign-in"; llama.cpp: "192.168.1.40:8080 · online").
- Rows: model labels; the selected one has a highlighted background and a check icon. Picking a row closes the menu and sets provider+model for the next message.
- llama.cpp group specifics:
  - Online: rows come from `/v1/models`. Rows that aren't the selected one show a small status on the right: "loaded" or "loads on use". Under the rows: "List comes from the server" + **Refresh** button.
  - Loading (`/health` 503): meta turns amber "loading model…", rows dimmed and disabled, notice "Server is loading a model" + **Retry**.
  - Offline: meta turns red "offline", no rows, notice "Can't reach 192.168.1.40:8080" + **Retry**.
- Remember the last provider+model per conversation and per user default.

**Blocked states in the message bar** (when the selected model is on a llama.cpp server that isn't ready):

- Offline: red banner at the top of the composer: "llama.cpp at <host:port> isn't responding. Start the server or pick another model." with an underlined **Retry**. Send is disabled (gray).
- Loading: amber banner: "The server is loading a model. Your message will send when it is ready." Send disabled, or queue the message and send automatically when `/health` returns 200 (preferred).
- Selected model no longer on the server: show the notice above and switch the pill to what is loaded now, so the user sees the change before sending.

### 6.2 Connections (owner/admin)

Page header: "← Back to chat", H1 "Connections", one-line explanation: "ChatGPT signs in with OAuth. Claude runs through the official Claude Code CLI on this machine, since Anthropic doesn't allow Claude.ai login in other apps. Local models connect over HTTP." Right side: **Test all**.

Three cards in a row (more llama.cpp cards wrap below), then a dashed full-width **+ Add another llama.cpp server** button.

- **Claude card:** status pill (Ready / Not signed in / Error). "Connected via: Claude Code CLI, headless · <plan>". "Runs:" the exact command in a code box. Small note: "Uses your plan's separate credit for programmatic use. Use an API key instead" (link switches to API-key mode and shows a key field). Default model select. Buttons: **Test**, **Disconnect**. If the CLI isn't installed or signed in, show the steps to fix it (install, run `claude` once in a terminal on this machine to sign in).
- **ChatGPT card:** status pill (Signed in / Signed out). Account email and plan. "Connected via: Sign in with ChatGPT (OAuth)" with a lock icon, note "Draws from your plan's included usage. Set a cap in ChatGPT settings." Default model select. Buttons: **Test**, **Sign out** (or **Sign in with ChatGPT** when signed out).
- **llama.cpp card:** status pill (Ready / Loading model / Offline). Host/IP and Port fields side by side (mono). "Models on the server" list with each model and its state (loaded / loads on use), plus **Refresh**. Loading and offline replace the list with a colored box explaining the state (e.g. "No answer from 192.168.1.40:8080. Last seen 2 hours ago with Llama-3.3-70B loaded. Chats keep working with Claude and ChatGPT."). Checkbox "Check /health every 30s and refresh the model list". Optional API key field. Buttons: **Test connection**, **Save**.

### 6.3 Users & access (owner/admin)

Page header: "← Back to chat", H1 "Users & access", line "Only people listed here can sign in. Each person sees just the providers and models you allow." Right side: **Temporary login** (secondary, clock icon) and **Add user** (primary).

Two columns: users table (flexible) and a side panel (392 px).

**Table** (real `<table>`, count above it like "6 people · 2 temporary logins"). Columns:

| Column | Content |
|---|---|
| Person | Name (semibold), second line muted: email · role, or "Temporary link · Guest" |
| Can use | Small chips: "Everything", "Claude 2 of 4", "ChatGPT 3 of 3", "llama.cpp" |
| Status | Pill: Active, Invite sent (outlined), "2 days left" (amber) with "Ends Dec 13, 5:00 PM" under it, Expired (outlined, muted) with "Ended Dec 8" |
| (actions) | **Edit**; **Delete** for expired temp logins; nothing for the owner row |

Expired rows are shown muted.

**Side panel, edit mode** (after clicking Edit): name and a muted line (email · last active). Role select (Member / Admin / Guest). "Providers and models": for each provider, a header with tile + name and a row of toggle pills, one per model (`aria-pressed`). Selected pill = filled (`--btn` / `--btnInk`), unselected = outlined. llama.cpp has a single pill "Any model on the server" (because its models change), optionally followed by specific model pills if you implement per-model llama access. Optional daily message cap field. Buttons: **Save**, **Remove user** (or **Revoke now** for a temporary login, with a confirm).

**Side panel, temporary login mode:** title "New temporary login", subtitle "A sign-in link that stops working on its own." Label field. "Lasts for" toggle pills: 1 hour, 1 day, 7 days, 30 days; below them the computed end time ("Ends Sat, Dec 12 at 12:23 PM"). Providers and models pills as above. Buttons **Create login** / **Cancel**. After creating, the buttons are replaced by a result box: "Login created. Share this link:", the URL in a mono code box with **Copy**, and "No password needed. Anyone with this link can sign in until <end time>. Revoke it any time from the list."

**Add user:** email, name, role, model access, then sends an invite (magic link). Row shows "Invite sent" until first sign-in.

### 6.4 Sign-in page

Centered card: app name, email field, **Send sign-in link**, and (if the user has one) **Use a passkey**. After submit: "If that address is on the list, a link is on its way." Visiting an expired temp link shows "This link has expired. Ask the person who shared it for a new one."

---

## 7. Theme tokens

Implement as CSS custom properties on the root, switched by a `data-theme` attribute. Default to the OS preference, remember the user's choice.

**Light**

```
--bg #F6F7F9   --surface #FFFFFF   --line #E3E6EB   --line2 #D5DAE1
--ink #15171C  --ink2 #2A2F38      --muted #5B6270  --hover #EEF1F6
--chip #F6F7F9 --code #F1F3F6      --bubble #15171C --bubbleInk #FFFFFF
--btn #15171C  --btnInk #FFFFFF    --accent #2F5BEA --sendInk #FFFFFF
--link #2F5BEA
--okBg #E3F4EE   --okC #0B6B53
--warnBg #FDF1E3 --warn #8A4500
--errBg #FCE8E8  --err #B42318   --errText #B42318
--markC #C8643B (Claude tile)  --markG #0E8A6B (ChatGPT tile)  --markL #7A5AF8 (llama.cpp tile)  --markInk #FFFFFF
```

**Dark: strictly monochrome.** Pure neutral grays, no hue anywhere (no blue accent, no colored tiles, no colored statuses). States are told apart by lightness and by their text labels.

```
--bg #0E0E0E   --surface #161616   --line #262626   --line2 #363636
--ink #EDEDED  --ink2 #C8C8C8      --muted #9A9A9A  --hover #242424
--chip #1C1C1C --code #1E1E1E      --bubble #2C2C2C --bubbleInk #EDEDED
--btn #EDEDED  --btnInk #0E0E0E    --accent #EDEDED --sendInk #0E0E0E
--link #EDEDED
--okBg #262626   --okC #D4D4D4
--warnBg #262626 --warn #D4D4D4      (Users table uses inverted #EDEDED / #0E0E0E for "time left")
--errBg #EDEDED  --err #0E0E0E   --errText #EDEDED   (offline = the loudest: inverted light bar)
--markC #3A3A3A  --markG #3A3A3A  --markL #3A3A3A  --markInk #EDEDED
```

**Provider marks:** for now each provider is a rounded square tile with a letter (C, G, L). Build it as a `ProviderMark` component that accepts an optional image URL per provider, so the owner can drop in official logo files later (e.g. from `/public/logos/`). In dark mode, render logo images in grayscale (`filter: grayscale(1)`).

Body text must meet WCAG AA (4.5:1) in both themes; the values above do.

---

## 8. Configuration and security

- `.env`: `APP_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY` (32 bytes, for provider secrets at rest), `OWNER_EMAIL` (first-run owner), SMTP settings, optional `ANTHROPIC_API_KEY`, `DATA_DIR`.
- First run: if no owner exists, create one for `OWNER_EMAIL` and print a one-time sign-in link to the console.
- Provider secrets (ChatGPT tokens, API keys, llama API keys) never go to the browser. The browser only ever talks to this app's API.
- The owner's provider accounts are shared through the app with everyone allowed. Show a short line on the Users screen reminding the owner that guest usage counts against their plans.
- Rate limit per user (e.g. 30 messages per 5 minutes default) on top of any daily cap. Limit sign-in link requests per email and per IP.
- Validate llama.cpp host input (hostname/IP + port only). Don't allow the server to be pointed at arbitrary URLs with paths.
- Escape all model output in the UI; render Markdown with a sanitizer, no raw HTML.

---

## 9. HTTP API (suggested)

```
POST /api/auth/magic-link          {email}
GET  /auth/callback?token=...
GET  /t/:token                      temporary login link
POST /api/auth/logout

GET  /api/me                        user, role, theme, defaults
GET  /api/models                    allowed providers/models merged with live status
POST /api/models/refresh            re-poll llama.cpp servers now

GET  /api/conversations
POST /api/conversations
GET  /api/conversations/:id
PATCH /api/conversations/:id        {title}
POST /api/conversations/:id/messages  {content, provider, model} -> SSE stream
POST /api/conversations/:id/stop

-- admin
GET/POST/PATCH/DELETE /api/users[/:id]
PUT  /api/users/:id/access          [{provider, model}]
POST /api/users/temporary           {label, duration, access, cap} -> {url, expires_at}
POST /api/users/:id/revoke
GET/POST/PATCH/DELETE /api/providers[/:id]
POST /api/providers/:id/test
GET  /api/providers/chatgpt/oauth/start
GET  /api/providers/chatgpt/oauth/callback
```

SSE events: `delta` (text chunk), `done` (message id, timing), `error` (message, retryable), `notice` (e.g. model changed).

---

## 10. Build order

1. Project skeleton, SQLite schema + migrations, theme tokens, layout shell with sidebar.
2. llama.cpp adapter end to end (easiest to test locally): health polling, model list, streaming chat, offline/loading states in the menu and composer.
3. Conversations and messages persisted; model label on each reply; model-changed notices.
4. Auth: owner bootstrap, magic links, sessions, sign-in page.
5. Users & access: table, edit panel, access enforcement on `/api/models` and `/api/chat`.
6. Temporary logins: create, share link, expiry, revoke, Expired state.
7. Claude adapter via headless CLI (plus API-key mode).
8. ChatGPT adapter via Sign in with ChatGPT.
9. Connections screen wired to real status and tests.
10. Dark mode toggle, accessibility pass, Dockerfile, README.

Commit after each step with a working app.

---

## 11. Acceptance criteria

- [ ] A user can chat with Claude, then switch to a llama.cpp model mid-conversation, and the llama.cpp reply sees the earlier messages. Each reply is labeled with the model that wrote it.
- [ ] There is no way to send one message to multiple providers.
- [ ] Stopping llama-server: within 30 s (or immediately on opening the menu) the llama.cpp group shows offline; if it was selected, the composer shows the red banner and Send is disabled. Restarting it and pressing Retry restores it without a page reload.
- [ ] While llama-server is loading a model (`/health` 503), the UI shows the loading state.
- [ ] Swapping the model on llama-server updates the menu, and the conversation gets a notice before the next llama.cpp message.
- [ ] Two llama.cpp servers can be configured and both appear as separate groups.
- [ ] A member only sees models they're allowed in the menu, and a forged request for another model gets 403.
- [ ] A temporary login link works until its end time, then stops working (including in already-open tabs and mid-stream), and shows Expired in the table. Revoke ends it immediately.
- [ ] No Claude.ai OAuth anywhere; Claude works through the headless CLI or an API key only.
- [ ] Provider tokens and keys are encrypted at rest and never sent to the browser.
- [ ] Dark mode contains no colored pixels (all grays), and both themes pass AA contrast for text.
- [ ] Keyboard: everything works without a mouse; the model menu is navigable with arrows/Enter/Escape.
- [ ] README covers install, `.env`, installing and signing in to the Claude Code CLI on the host, connecting ChatGPT, adding a llama.cpp server, and running with Docker.

---

## 12. Things to verify while building

These are facts as of December 2026 that can change; check them and adjust:

- Claude Code CLI flags for print mode, streaming JSON, model choice, disabling tools and setting a system prompt (`claude --help`).
- Claude model ids for the subscription (Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5) and whether Fable is available on the owner's plan.
- Anthropic's terms for headless/programmatic use on a subscription (currently allowed through the official CLI, billed against a separate programmatic credit; third-party OAuth not allowed).
- OpenAI's Sign in with ChatGPT developer docs: endpoints, scopes, which API the token works with, and the current model ids.
- llama-server's `/health`, `/v1/models` response shape and router-mode status values on the version the owner runs.

If anything here conflicts with what you find, follow the provider's current docs and note the change in the PR.
