# Switchboard

A small self-hosted chat app where every message can go to a different model: Claude (through your Claude subscription, via the official Claude Code CLI), ChatGPT (through Sign in with ChatGPT) or any `llama-server` on your network. You can invite people, choose which providers and models each person may use, and hand out temporary logins that expire on their own.

One Node process serves the API and the built frontend. Data lives in one SQLite file.

## Entry screen

New tabs open on a Securly-style blocked page. Press **Ctrl+Shift+S** (**Cmd+Shift+S** on macOS) to open Switchboard in an `about:blank` tab; the logo is not interactive. Allow pop-ups for the site. The new tab contains the app in a same-origin frame, preserving sign-in, navigation and setup links while its outer address stays `about:blank`. Once the app loads, it attempts to close the original tab; browsers may keep manually opened tabs on the blocked page instead. A failed launch leaves the original page available to retry. Normal Switchboard authentication is still required. The tab keeps the title “Blocked Page” and Securly favicon. Inside the new tab, the shortcut toggles between Switchboard and the blocked page with focus in either the app frame or the outer blank document, without opening another tab. The Switchboard brand also hides the app. Reloading the outer blank tab clears it; reopen the site's URL to start again.

The layout and typeface follow Securly's [documented block page](https://support.securly.com/hc/en-us/articles/4412660935191). All assets are served locally: the [original vector logo](https://www.securly.com/assets/images/securly-logo.svg), [official favicon](https://prod-web-assets-securly.s3.us-west-1.amazonaws.com/images/favicon-180x180.webp), Metropolis font, and the [gnome animation from Securly's verified GIPHY account](https://giphy.com/stickers/transparent-XG6BkoixSetZeKRTbY). The GIF uses the [full-resolution 922×756 source](https://media.giphy.com/media/XG6BkoixSetZeKRTbY/source.gif); reduced-motion preferences get its official still image. The blocking reason reads “Site is in policy Block List.” “Show more” slides down the remaining details: Anonymous Proxies category, Default Policy, local date/time with timezone, the visitor’s public IP, and Extension filtering. “Show less” slides them closed; reduced-motion preferences skip the slide. The displayed URL is the actual visited site URL, including its path, query and fragment; setup tokens, `useremail` and URL credentials are omitted. The address bar’s Base64 `url` parameter encodes that same displayed URL. While covered, the address bar shows `/blocked` with that example’s query parameters, excluding `useremail`, on the current site’s hostname. The original app path, query and fragment are kept in browser history state and restored on entry, including after a reload. The public IP is fetched from `api64.ipify.org` with a five-second timeout and without cookies or referrer information; failures show “Unavailable.” This uses the [documented no-permission-button variant](https://support.securly.com/hc/en-us/articles/206471348), without collecting or sending permission requests.

Production builds initially load only the blocked page. Sign-in code loads on entry; chat, provider management, user management and provider logos require a valid server session even if their asset URLs are known. Protected assets use private, no-store responses. Build metadata and source maps are not served, and asset filenames contain only content hashes. The shortcut and blank-tab launcher remain inspectable browser code; signed-in users can inspect everything sent to their browser. This reduces public exposure without hiding network traffic or replacing authentication. These asset restrictions apply to the Node production server; Vite’s development server exposes source code.

## Quick start with Docker

```sh
docker compose up -d
docker compose logs switchboard     # open the setup link it prints
docker compose exec switchboard claude   # optional: sign the Claude CLI in once
```

That's all the setup: secrets are generated on first start, and the database, secrets and Claude sign-in live in Docker volumes. Open http://localhost:8787 afterwards. More options under [Docker](#docker).

## Install without Docker

Requirements: Node.js 24 or newer (the server runs its TypeScript directly and uses the built-in `node:sqlite`).

```sh
npm install
cp .env.example .env      # then fill it in, see below
npm run build
npm start
```

On first start the server prints a one-time setup link to the console. Open it to choose the owner's username and password. Until the owner has a password, a fresh link (valid 24 hours) is printed on every start.

Locked out as owner? Run `npm start -- --reset-owner-password` (Docker: `docker compose exec switchboard node server/index.ts --reset-owner-password`). It clears the owner's password, signs the owner out everywhere, prints a new setup link and exits. The running server keeps going; open the link there.

Development: set `APP_URL=http://localhost:5173` in `.env`, then run `npm run dev` (Vite on 5173 proxies `/api` to the server on `PORT`). `npm test` runs the core checks; `npm run typecheck` checks types.

## `.env`

| Variable | Meaning |
|---|---|
| `APP_URL` | Public URL people use, e.g. `https://chat.example.com`. Used in the setup link. Cookies are marked `Secure` when this is `https`. |
| `PORT` | Port to listen on (default 8787). |
| `SESSION_SECRET` | Optional. Random string. Session ids, setup links and temporary-login codes are stored only as HMACs keyed with it. |
| `ENCRYPTION_KEY` | Optional. 32 bytes as 64 hex characters (or base64). Encrypts provider tokens and API keys at rest (AES-256-GCM). Losing it means re-entering those secrets. |
| `DATA_DIR` | Where `switchboard.db` lives (default `./data`). |
| `ANTHROPIC_API_KEY` | Optional. Lets the owner switch Claude to API-key mode (a key can also be entered in Connections). |
| `CLAUDE_BIN` | Path to the Claude Code CLI if `claude` isn't on `PATH`. |
| `MODELS_FILE` | Optional path to a different `models.json`. |

When either secret is unset, the server generates it once and keeps it in `DATA_DIR/secrets.json` (mode 600). That is convenient, but the encryption key then sits next to the data it encrypts, so a copy of `DATA_DIR` holds both. To keep them apart, set both yourself. Generate one with:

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

**Users & access** lists everyone who can sign in. People sign in with a username and password. **Add user** sets both; pass them on yourself. Anyone can change their own password under **Change password** in the sidebar (other devices get signed out). An admin can set a new password from **Edit** when someone forgets theirs. Passwords are hashed with scrypt. Owners and admins can use everything; members and guests use only the models you toggle on. The server checks access on every message, so a forged request gets 403.

**Temporary login** creates a guest with a 6-digit code, entered on the sign-in page under "I have a 6-digit code". No username or password. The code is shown once and works on any number of devices until the login ends (1 hour to 30 days). **New code** on the login's Edit panel replaces a lost code; devices already signed in stay signed in. When it ends, or when you press **Revoke now**, every session stops on its next request and replies that are streaming are cut off. Expired logins stay in the list until you delete them.

Other limits: 30 messages per 5 minutes per person, an optional daily cap per person (counted from local midnight on the server), and sign-in rate limits: 10 password tries per username and 20 per IP per 15 minutes; 10 code tries per IP per 15 minutes and 30 code tries per hour across everyone. That global cap is what keeps 6-digit codes from being guessed, so a burst of wrong codes blocks code sign-in for up to an hour.

## Docker

`compose.yaml` builds the image (Node 24 plus the Claude Code CLI) and runs it as the unprivileged `node` user:

```sh
docker compose up -d --build
docker compose logs switchboard          # setup link
docker compose exec switchboard claude   # sign the Claude CLI in once, then /exit
```

Settings, read from your shell or from a `.env` file next to `compose.yaml`:

| Variable | Default | Meaning |
|---|---|---|
| `SWITCHBOARD_PORT` | `8787` | Port on this machine. |
| `SWITCHBOARD_URL` | `http://localhost:<port>` | The exact address people type in the browser. Set it when you reach the app by LAN address, hostname or HTTPS proxy, e.g. `SWITCHBOARD_URL=https://chat.example.com`. Used in the printed setup link. |

Anything else from the `.env` table above (`ANTHROPIC_API_KEY`, `SESSION_SECRET`, …) goes under `environment:` in `compose.yaml`.

- Volumes: `data` holds the database and generated secrets; `claude` holds the Claude CLI sign-in. `docker compose down` keeps them; `down -v` deletes everything.
- Port 1455 is published on `127.0.0.1` only, so ChatGPT sign-in finishes on its own when your browser runs on the Docker host. Otherwise use the paste fallback.
- A `llama-server` on the Docker host is reachable as host `host.docker.internal`.
- The service uses Docker's default bridge network, so compose doesn't need to create one.
- Update: `git pull && docker compose up -d --build`.

## Provider logos

Logos live in `web/public/logos/` and are listed in `LOGOS` in `web/ui.tsx`. Single-colour marks are drawn as a CSS mask filled with a theme colour, so they read on both themes and turn gray in dark mode. Claude keeps its orange in light mode. A full-colour logo can be added with `fullColor: true`; it renders as an image, grayscaled in dark mode. Remove an entry to fall back to the letter tile.

## Choices made in v1

- `node:sqlite` with plain SQL migrations (`PRAGMA user_version`) instead of better-sqlite3 + Drizzle/Kysely: no native build step, one fewer dependency, same SQLite file.
- Hono on `@hono/node-server`, SSE for streaming, React + Vite, plain CSS custom properties.
- Username + password instead of email sign-in, so no SMTP setup. Not built yet: passkeys, a custom end time for temporary logins in the UI (the API accepts `expiresAt`), per-model access for llama.cpp.
- In-memory rate limits reset on restart.
