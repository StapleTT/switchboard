# Switchboard

A small self-hosted chat app where every message can go to a different model: Claude (through your Claude subscription, via the official Claude Code CLI), ChatGPT (through Sign in with ChatGPT) or any `llama-server` on your network. You can invite people, choose which providers and models each person may use, and hand out temporary logins that expire on their own.

One Node process serves the API and the built frontend. Data lives in one SQLite file.

## Install

Requirements: Node.js 24 or newer (the server runs its TypeScript directly and uses the built-in `node:sqlite`).

```sh
npm install
cp .env.example .env      # then fill it in, see below
npm run build
npm start
```

On first start the server creates the owner account for `OWNER_EMAIL` and prints a one-time sign-in link to the console. Open it to sign in. Until the owner has signed in once, a fresh link is printed on every start.

Development: set `APP_URL=http://localhost:5173` in `.env`, then run `npm run dev` (Vite on 5173 proxies `/api` to the server on `PORT`). `npm test` runs the core checks; `npm run typecheck` checks types.

## `.env`

| Variable | Meaning |
|---|---|
| `APP_URL` | Public URL people use, e.g. `https://chat.example.com`. Used in sign-in links and the CSRF origin check. Cookies are marked `Secure` when this is `https`. |
| `PORT` | Port to listen on (default 8787). |
| `SESSION_SECRET` | Random string. Session ids and login tokens are stored only as HMACs keyed with it. |
| `ENCRYPTION_KEY` | 32 bytes as 64 hex characters (or base64). Encrypts provider tokens and API keys at rest (AES-256-GCM). Losing it means re-entering those secrets. |
| `OWNER_EMAIL` | The single owner. |
| `DATA_DIR` | Where `switchboard.db` lives (default `./data`). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | For emailing sign-in links. Leave `SMTP_HOST` empty to copy links from the Users screen instead. |
| `ANTHROPIC_API_KEY` | Optional. Lets the owner switch Claude to API-key mode (a key can also be entered in Connections). |
| `CLAUDE_BIN` | Path to the Claude Code CLI if `claude` isn't on `PATH`. |
| `MODELS_FILE` | Optional path to a different `models.json`. |

Generate secrets with:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Claude (Claude Code CLI on this machine)

Anthropic doesn't allow third-party apps to offer Claude.ai login or reuse subscription tokens, so Switchboard never touches them. It runs the official CLI in headless mode on the host instead. Headless use is billed to your plan's separate programmatic credit, not the normal chat allowance.

1. Install the CLI on the machine that runs Switchboard: `npm install -g @anthropic-ai/claude-code` (or Anthropic's native installer).
2. As the same OS user that runs Switchboard, run `claude` once in a terminal and sign in with your Claude account. `claude auth status` should report `loggedIn: true`.
3. Open **Connections**. The Claude card should say **Ready** and show your plan. Press **Test** after signing in.

Each message runs:

```
claude -p --verbose --output-format stream-json --include-partial-messages --model <id> --tools "" \
  --system-prompt "<short neutral prompt>" --no-session-persistence --setting-sources "" \
  --strict-mcp-config --disable-slash-commands
```

- `--verbose` is required for `stream-json` in print mode (CLI 2.1.x); `--include-partial-messages` gives live text deltas.
- `--tools ""` disables every built-in tool. `--setting-sources ""`, `--strict-mcp-config` and `--disable-slash-commands` keep your personal settings, hooks, MCP servers and skills out of chat replies.
- The process runs in a fresh empty temp directory, is killed on Stop or after 180 s, and gets the prompt on stdin.
- The CLI takes one prompt, so earlier turns (including ones answered by ChatGPT or llama.cpp) are rendered into a delimited transcript. The CLI's own session/resume state is never used.
- Status comes from `claude auth status --json`, cached for 60 s.

Model ids live in `models.json` and can be edited without code changes. Fable 5.2 may not be included in every plan; on a Pro plan it currently fails with "You're out of usage credits", which the chat shows as an inline error.

**API-key mode:** on the Claude card choose "Use an API key instead" and paste a key (or set `ANTHROPIC_API_KEY`). Messages then go to the Messages API with streaming, billed to your API account.

## ChatGPT (Sign in with ChatGPT)

Uses OpenAI's documented flow for open-source and locally hosted apps (developers.openai.com/siwc/token-sharing-open-source): OAuth authorization code with PKCE, dynamic client registration on first sign-in, no client secret, scopes `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`. Usage counts against your ChatGPT plan's included allowance. Set a cap in ChatGPT settings if you want one.

1. Open **Connections** and press **Sign in with ChatGPT**. A new tab opens at auth.openai.com.
2. OpenAI only accepts `http://127.0.0.1:1455/auth/callback` as the redirect, so:
   - **Browser on the same machine as Switchboard:** Switchboard listens on 127.0.0.1:1455 during sign-in and finishes on its own.
   - **Browser on another machine:** the last page fails to load. Copy the full address from the address bar (it starts with `http://127.0.0.1:1455/auth/callback?code=`) and paste it into the box on the ChatGPT card.
3. Tokens are encrypted at rest and refreshed automatically (access tokens last an hour, refresh tokens rotate). The model list comes from `GET /v1/models` when the token allows it, otherwise from `models.json`.

OpenAI describes this program as limited for some app types. If sign-in is refused for your account, ChatGPT stays "Signed out" and everything else keeps working.

## llama.cpp servers

Start `llama-server` anywhere on your network, for example:

```sh
llama-server -m model.gguf --host 0.0.0.0 --port 8080            # single model
llama-server --models-dir ~/models --host 0.0.0.0 --port 8080    # router mode, loads models on demand
```

In **Connections** fill in Host/IP and Port on the llama.cpp card and press **Save**, or **+ Add another llama.cpp server** for more. Each server is its own group in the model menu. Only a hostname or IP and a port are accepted. If the server runs with `--api-key`, enter the key too.

Switchboard polls `/health` and `/v1/models` every 30 s per server (untick the checkbox to stop), and again whenever someone opens the model menu:

- `/health` 200 means ready, 503 means loading a model, no answer means offline.
- In router mode each model shows "loaded" or "loads on use".
- When the model a chat last used disappears from the server, that chat gets a notice naming the model that is loaded now, and the model picker switches to it before the next message.
- While a server is loading, a message you send is queued and goes out when the server reports ready.

Give access to llama.cpp per server ("Any model on the server"), because its models change.

## Users and temporary logins

**Users & access** lists everyone who can sign in. **Add user** sends a sign-in link by email (or shows it for you to copy when SMTP isn't set up). Owners and admins can use everything; members and guests use only the models you toggle on. The server checks access on every message, so a forged request gets 403.

**Temporary login** creates a guest with a share link (`/t/<token>`) that works on any number of devices until it ends (1 hour to 30 days). When it ends, or when you press **Revoke now**, every session stops on its next request and replies that are streaming are cut off. Expired logins stay in the list until you delete them.

Other limits: 30 messages per 5 minutes per person, an optional daily cap per person (counted from local midnight on the server), and rate limits on sign-in link requests per email and per IP.

## Docker

The Claude adapter needs the Claude Code CLI inside the container, signed in. The image installs the CLI; sign in once and keep its config in a volume:

```sh
docker build -t switchboard .
docker run -d --name switchboard --env-file .env \
  -p 8787:8787 -p 127.0.0.1:1455:1455 \
  -v switchboard-data:/data -v switchboard-claude:/home/node/.claude \
  switchboard
docker exec -it switchboard claude      # sign in once, then exit
```

`-p 127.0.0.1:1455:1455` lets ChatGPT sign-in finish automatically when your browser runs on the Docker host. Otherwise use the paste fallback. A llama-server on the Docker host is reachable as `host.docker.internal` (add `--add-host=host.docker.internal:host-gateway` on Linux).

## Provider logos

Logos live in `web/public/logos/` and are listed in `LOGOS` in `web/ui.tsx`. Single-colour marks are drawn as a CSS mask filled with a theme colour, so they read on both themes and turn gray in dark mode. Claude keeps its orange in light mode. A full-colour logo can be added with `fullColor: true`; it renders as an image, grayscaled in dark mode. Remove an entry to fall back to the letter tile.

## Choices made in v1

- `node:sqlite` with plain SQL migrations (`PRAGMA user_version`) instead of better-sqlite3 + Drizzle/Kysely: no native build step, one fewer dependency, same SQLite file.
- Hono on `@hono/node-server`, SSE for streaming, React + Vite, plain CSS custom properties.
- Not built yet: passkeys (magic links only), a custom end time for temporary logins in the UI (the API accepts `expiresAt`), per-model access for llama.cpp.
- In-memory rate limits reset on restart.
