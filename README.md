# IᑕO ᘜOO ᕼOՏT

Real hosting for websites, bots and photos. Node.js only, with no external npm dependencies.

## Deploying on Railway

This repository includes a `Dockerfile` and `railway.toml` for Railway. The image installs Node.js, Python 3 + pip, PHP CLI, a headless JDK (javac/java), and unzip so the platform's supported bot runtimes are available.

1. Push this project to a **private GitHub repository**. Do not commit `.env`; it contains secrets. The included `.gitignore` excludes it.
2. In Railway, create a project and deploy the repository. Railway detects `railway.toml` and builds the included Dockerfile.
3. Add a Railway **Volume** to the service and mount it at `/data`. The image sets `DATA_DIR=/data`; the volume is required to retain the database, encryption key, uploaded files, and hosted projects across redeploys.
4. In the service Variables, set `ADMIN_USERNAME`, `ADMIN_PASSWORD` (at least 12 characters), and `DATA_KEY` (32 random bytes encoded as Base64). Also set your public settings such as `PLATFORM_NAME`, `TELEGRAM_HANDLE`, and `PUBLIC_URL` as needed. Keep `DATA_KEY` unchanged and back it up securely.
5. Generate a Railway public domain in the service's Networking settings. The app listens on Railway's injected `PORT` and binds on all interfaces. Railway checks `/health`.
6. Deploy and open the generated domain. Check Deploy Logs if the health check fails.

Generate a `DATA_KEY` locally with `openssl rand -base64 32`. Do not paste it into chat or commit it to Git. If you already have an existing database, copy its entire `data/` directory and preserve its matching `master.key`, or use the exact original `DATA_KEY`; never start with a different key against an existing encrypted database.

**Important runtime limitation:** customer bot code executes as the same Linux user as the platform process. Railway deployment does not provide per-customer container isolation. Do not treat this as a secure public multi-tenant hosting service until bot execution is isolated and resource limits are enforced at the OS/container level.

## Running it
```bash
sudo apt install -y nodejs npm python3 python3-pip php-cli default-jdk unzip
cp .env.example .env   # then edit .env: name, Telegram, plans, admin username
node server.js
```
Open `http://IP:3000`. Visitors see the landing page. Log in at `#/login`. The admin signs in on the same login form with the admin username and password. The username comes from `ADMIN_USERNAME` (default: `admin`), and that name is reserved, so no regular account can use it.

## Settings file (.env)
- Every site setting lives in `.env` next to `server.js`, one `KEY=VALUE` per line. Lines starting with `#` are comments.
- Real environment variables override the file, so you can use them in a service manager instead.
- **Keep `.env` private.** It can hold the admin password and the encryption key. Do not commit it to Git or send it to anyone. The server never serves it over HTTP.
- Main keys: `PLATFORM_NAME`, `TELEGRAM_HANDLE`, `WHATSAPP_NUMBER`, `CONTACT_EMAIL`, `PLANS` (one line of JSON), `FREE_DAYS`, `FREE_GB`, `FREE_RAM_MB`, `FREE_CPU`, `PORT`, `DATA_DIR`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `DATA_KEY`, `TRUST_PROXY`, `FORCE_HTTPS`.
- The plans and prices in the shipped `.env` are placeholders. Change them before you launch.

## Landing page and plans
- The landing page lists the plans from `PLANS`. A visitor selects one, then presses **Get** or **Continue on Telegram**. The site copies a ready message and opens your Telegram (`TELEGRAM_HANDLE`).
- The site does not take payments. You receive the message on Telegram, take payment there, and create the account in the admin panel with that plan's limits.
- The contact row at the bottom shows WhatsApp, Telegram, and Email. A button is hidden when its value is empty.
- Sign-up is at `#/signup`. The free account given at sign-up is set by `FREE_*`.

- If `ADMIN_PASSWORD` is set, it is applied on every start.
- If it is not set on the first run, the server prints a random password **once** in the console and stores only its hash. Change it from the admin panel under Settings.
- The admin password must be at least 12 characters. User passwords must be at least 8 characters.

## Points, invite links and server quota
- Every account gets **2 free servers**. Each server after those costs **5 points**. Unlimited accounts (set in the admin panel) never pay.
- Each new person who signs up through an account's invite link gives that account **1 point**. The invite link is `https://t.me/ico_gbot?start=ref_<code>` for the bot, or `#/signup?ref=<code>` on the website.
- Admins set points and the unlimited flag in **Accounts** (web panel) or **الحسابات** (Telegram bot).

## Website links and domains
- A website's link is the exact text you typed, for example `mysite` gives `https://your-host/mysite`. Matching is case-sensitive. Names such as `api`, `admin` and `login` are reserved.
- You can also type your own domain (for example `mysite.com`). To verify it, add a TXT record named `_ico-verify.mysite.com` with the value shown on the server card, then press **Verify**. Once verified, the site answers at that domain.
- Sites without a link stay at `/s/<id>/`.

## Packages (pip and npm)
- **Python bots:** the **Packages** tab installs libraries with pip into a `.libs` folder inside the server. If the server has a `requirements.txt`, it is installed automatically before each start whenever the file changes.
- **JavaScript bots:** the same tab installs with npm inside the server. If the server has a `package.json`, it is installed automatically before start.
- Install output appears in the **LOG** tab with an `[install]` prefix. Errors show in red. A failed install does not start the bot.
- Package names are validated before installation, and no command goes through a shell.

## Bot API (API keys)
From the admin panel, go to **API keys** and create a key with the permissions you need:
- `create`: create servers for any existing account.
- `manage`: manage only the servers that this key created (files, start/stop, delete).

The full key is shown only once. The server stores only its hash.

Example: create and start a website for the account `ali`:
```bash
curl -X POST http://IP:3000/api/v1/servers \
  -H "Authorization: Bearer ico_xxxxx" -H "Content-Type: application/json" \
  -d '{"owner":"ali","type":"website","name":"my site","files":[{"path":"index.html","text":"<h1>hi</h1>"}]}'
```
All endpoints are listed in the admin panel under API keys.

API usage counts against the account's limits (RAM, CPU, storage, and server count). The limit is 120 requests per minute per key.

## Security and encryption
- **Database encrypted at rest:** `data/db.json` is encrypted with AES-256-GCM. The key comes from `DATA_KEY` (32 random bytes, base64). Generate one with `openssl rand -base64 32` and keep it outside the server folder. If `DATA_KEY` is not set, the server creates `data/master.key` (mode 600). Back up the key: without it the database cannot be opened, and the server refuses to start rather than overwrite it.
- **Passwords:** stored with scrypt and a random salt (memory-hard). Old hashes are upgraded automatically at the next sign-in.
- **Session tokens and API keys:** only a keyed HMAC of each token is stored, using the encryption key. A copy of the database alone cannot be used to sign in or to call the API. Keys created before this version keep working and are upgraded on first use.
- **Admin password:** set it with `ADMIN_PASSWORD` when starting the server, or change it in the admin panel. Changing it signs out every admin session.
- **Transport:** the server speaks plain HTTP. Put it behind HTTPS, otherwise passwords and tokens travel unencrypted across the network. `deploy/Caddyfile` is a ready config for automatic HTTPS (see below).
- **Browser protection:** platform pages send a Content-Security-Policy, `X-Frame-Options: DENY`, `Referrer-Policy`, `X-Content-Type-Options`, and `Permissions-Policy`. With `FORCE_HTTPS=1` they also send `Strict-Transport-Security`, and plain-HTTP requests behind the proxy are redirected to HTTPS.
- **Not encrypted:** files that users upload to their servers and photos. They must be readable by the hosted sites and bots.

## Data
- `data/db.json`: accounts, servers, settings, and API keys (hashes only)
- `data/servers/<id>/`: files for each server
- `data/images/`: uploaded images
- `public/index.html`: the panel UI. The server serves files from `public/`. `server.js` is never served.

Back up `data/` before any update.

## Brute-force protection and HTTPS
- Sign-in attempts are limited to 30 per 15 minutes per IP address.
- Password checks run in the background (scrypt, at most 4 at once), so the panel stays responsive while people sign in. The database is also saved in the background.
- Counters are kept in memory, so they reset when the server restarts.
- **HTTPS with Caddy:** edit the domain in `deploy/Caddyfile`, set `TRUST_PROXY=1` and `FORCE_HTTPS=1` in `.env`, then run `caddy run --config deploy/Caddyfile`. Caddy gets and renews the certificate itself.
- **Note:** rate limits and encryption make attacks harder, but no site can be called unhackable. Keep the server updated, use a strong admin password, keep `DATA_KEY` outside the folder, and run bots in isolation.

## Admin panel (VPS style)
The web admin panel has these sections: **Overview** (live CPU, RAM, disk and uptime), **Instances** (all servers, start and stop, delete), **Accounts**, **Points & invites**, **Domains & links**, **Terminal** (one shell command at a time in the data folder, with a 20 second limit, every command logged), **Activity log**, **Visits**, **API keys**, **Telegram bot**, and **Settings**.

The Telegram bot has the same admin sections, and every message it sends carries a blue button with the platform name that opens the bot.

## Accounts and visits (admin panel)
- **Accounts:** username, registration IP, last IP, last login, and status. Passwords are stored encrypted (scrypt) and cannot be displayed. To change one, use "Edit limits" and enter a new password.
- **Buttons:** Edit limits (RAM, CPU, storage, days, ban, password), Log in as the user (opens the panel as that user with a button to return to admin), and Delete account.
- **Action log:** every admin sign-in, edit, and deletion is recorded with its IP.
- **Visits:** total visits, visits today, unique visitors today (by IP), and a chart for the last 14 days.
- If the server runs behind a reverse proxy (such as Nginx), start it with `TRUST_PROXY=1` so it reads the real IP from `X-Forwarded-For`. Without this, every visitor appears with the proxy's IP.

## Telegram control bot
Run your servers from Telegram. Open **Admin panel > Telegram bot**, paste the token from @BotFather, and press **Connect**. The token is stored encrypted and is never shown again.

- **Sign in:** users send /start to the bot, then **Log in** with their panel username and password, or **Create account** (gets the free plan). Each Telegram chat stays signed in for 30 days.
- **Manage:** create websites, bots (Python, JavaScript, PHP, Java) and photo servers. Start, stop, restart, read the console, send console input, install packages, list files, upload files or a .zip, set the entry file, rename, and delete.
- **Uploads:** send a file to the bot after pressing **Upload** on a server. Photos go to photo servers.
- **Connection:** the bot uses long polling, so it needs no public address or certificate. Set `PUBLIC_URL` in `.env` so the bot sends full links.
- **Privacy:** the bot deletes password messages right after reading them. Telegram still carries those messages, so users should use their panel password only. Five wrong passwords lock a chat for 15 minutes. Admin accounts sign in on the web panel, not in the bot.
- **Limits:** Telegram lets bots download files up to 20 MB.

## Bot requirements on the server
- Python: `python3` (and `python3-pip` for the Packages tab)
- JavaScript: `node` and `npm`
- PHP: `php-cli`
- Java: `default-jdk` (provides `javac` and `java`)
- Zip files: `unzip`

The server warns at startup if any of these tools is missing.

## Security warning
Code uploaded by users runs **with the permissions of the user running the server**, with no isolation. Any bot can read `data/db.json` if the server's user has access to it.
- Do not expose it publicly without containers (Docker) or a separate isolated user for each bot.
- Run it as a dedicated non-root system user, and restrict that user's access to `data/`.
- If the admin password was ever shared anywhere (including an old README), change it immediately.
