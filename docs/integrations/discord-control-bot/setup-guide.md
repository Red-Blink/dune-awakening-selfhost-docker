# Dune Discord Companion Bot - Setup Guide

**Status:** Historical record — describes an early prototype of the companion bot, which is not in this repository. Not maintained.

> If you are a server owner setting up Discord, use
> [`discord-integration/README.md`](../discord-integration/README.md) instead. The
> `discord-bot/` directory, the repository-root `scripts/` helpers and `npm run start:discord-adapter` /
> `smoke:*` commands below are not part of this repository; the adapter runs inside
> the console when `DUNE_DISCORD_ADAPTER_ENABLED=true`.

## Scope

This setup path validates the read-only Discord companion bot command layer and protected Console adapter without requiring manual edits to core Console files.

The actual network Discord client is still deferred. Use the smoke runner to validate command behavior before connecting to Discord.

### Production Discord Adapter Setup

**As of this version, the Discord adapter token and settings can be generated and managed from the console's Settings → Discord Bot section.** This replaces the previous fully-manual `.env`-edit-and-container-recreate process for both hosted and self-hosted bot deployments. The manual steps documented below remain available as a fallback for troubleshooting or if the UI path is unavailable.

## Connecting to a Hosted Bot Service

**The hosted path is not verified end to end.** With `MENTAT_LINK_CONSOLES_BASE_URL` set, the Console can have the hosted bot service confirm three things: that this server is registered with this Console, that the service holds the same roles, and that a registration was removed. Each is what the service answered. The Console cannot look at Discord itself or see whether the bot works there, so the hosted setup always shows a "Not verified end to end" notice. The requests are tested against a stand-in for the service; they have not been run against a real service, its proxy or Discord. Without the value nothing can be confirmed, and Settings shows only what is active on this Console and "Not confirmed by the hosted bot service". The self-hosted path is not affected.

When the Console can ask the service, Settings shows one of these below the connected server:

- **Confirmed:** the service has this server registered with this Console.
- **Connect again:** the connection was made before the Console could ask, the bot token has changed since, the bot was removed from the Discord server, or the service no longer has the registration. Select **Regenerate Token**, then **Connect Bot**. The bot does not work from the moment the token is replaced until the server is connected again.
- **Could not be reached** or **refused**, with the reason and a **Retry** button. If the service does not accept the Console's signature, check the clock of the host first: it may be at most two minutes off. Another Console may also have registered the server since; connecting again takes it over.
- **Not supported yet:** the service is older. Everything else keeps working.

**Roles.** The hosted bot decides with the service's own copy of the roles who may use a command. With `MENTAT_LINK_CONSOLES_BASE_URL` set, **Save Roles** also sends the Player, Moderator and Admin roles there, and connecting sends them when any are set. The save on the Console always counts, also when the service does not answer; Settings then says what the service holds and offers **Send Roles Again**. Without the value, **Save Roles** changes the Console only, and the bot's own roles are set on the service's setup page.

Below **Save Roles**, Settings shows one of these:

- **The same roles:** the service holds what is saved here. It also says when no roles are set, or when the bot did not find a role in the Discord server.
- **Not confirmed yet:** a request got no answer and may still take effect. The Console checks again by itself after four minutes and sends the roles again if they differ, for up to five checks.
- **Other roles:** the service holds something else, for example because the roles were changed on its setup page. **Send Roles Again** replaces them with the ones saved here. With no roles saved here this state has no such button; saving empty fields removes every role at the service.
- **More than one access level:** the service does not accept the same role twice. Give each role one level and save again. The ID of the Discord server itself (everyone) can only be a Player role.
- **Not sent or not confirmed**, with the reason, and **Send Roles Again** when that can help.
- **Being sent**, **could not be checked**, **no usable key**, or that the service **takes no roles** from a Console: then set them on its own setup page.

Roles in `DISCORD_OWNER_ROLE_IDS` are not sent: the service has no owner roles that a Console can set.

**Ending a connection.** With `MENTAT_LINK_CONSOLES_BASE_URL` set, **Disable Bot**, **Regenerate Token** and switching to **Self Hosted** first ask the service to remove this Console's registration, and the bot then leaves the Discord server. The change on the Console is made whatever the service answers, so the old token stops working in any case. What the service did not confirm is shown in Settings and tried again for 7 days. Settings then shows one of these, with the name of the server:

- **Removed:** the service confirmed it. It also says whether the bot left the Discord server. If it could not, remove the bot in Discord: **Server Settings**, then **Integrations**.
- **Not confirmed yet** or **did not remove this server**, with the reason. The Console tries again by itself. **Try Again** asks at once; **Stop Trying** ends it and deletes the key that is needed to ask.
- **On this console only:** you chose **Disable on This Console Only** or **Stop Trying**. The service may still have the server registered. Remove the bot in Discord by hand.
- **Never confirmed:** 7 days have passed. Remove the bot in Discord by hand.
- **An earlier connection attempt:** the Console could not find out whether a server owner still confirmed it. If the bot is in a Discord server that is not the connected one, remove it by hand.
- **No key:** the connection was made before the Console could ask, or the key was lost. Remove the bot in Discord by hand.

Without `MENTAT_LINK_CONSOLES_BASE_URL` these buttons change this Console only.

**Nothing connected.** While **Hosted Bot** is chosen and no server is connected, the Console refuses every request from a bot, also from your own, and says so in its log when it starts. A connection attempt that ended without a connection leaves **Hosted Bot** chosen. To use your own bot, select **Self Hosted**; **Regenerate Token** alone does not change this. If an attempt has ended, the token was replaced: then also select **Regenerate Token** and give your bot the new one. If you entered the current token on the hosted service's own page, select **Regenerate Token** as well: the Console cannot know about that, and the service would keep a working token.

**Settings that could not be read.** When the Console cannot read `.env` at its start, it refuses every request from a bot with 503, whichever bot is chosen, and Settings says so. Make sure that the Console can read the file, then select **Read Settings Again**, or restart the Console.

**The primary path is a single "Add & Connect Bot" button** in **Settings → Discord Bot**, wizard step 1 (or the equivalent action in the enabled-management view once the adapter is already configured). Click it, approve the single Discord consent screen (bot install + ownership verification in one screen), and the console handles the rest — no Discord Application of your own to create or configure. This flow needs a hosted bot service: the console has no built-in default, so an operator who uses one sets its endpoints and Discord Application ID in `.env` (`MENTAT_BACKEND_REGISTER_URL`, `MENTAT_LINK_AUTO_INVITE_START_URL`, `MENTAT_LINK_CONFIRMATION_STATUS_URL`, `AUTO_INVITE_DISCORD_REDIRECT_URI`, `AUTO_INVITE_DISCORD_CLIENT_ID`). `MENTAT_LINK_CONSOLES_BASE_URL` is an optional sixth value; a console that connected before it was set has to connect once more to use what depends on it (see `MENTAT_LINK_CONSOLES_BASE_URL` in [the API reference](../../console/API-REFERENCE.md)). While the first five are empty the wizard says "The hosted bot service is not configured on this console." and the hosted routes answer 503; the self-hosted bot choice is not affected.

### Advanced: using your own Discord Application (fallback, not required)

The console also offers a manual flow with your own Discord Application, reachable via an **"Advanced: use my own Discord Application instead"** disclosure on the same screen. Unlike the auto-invite flow above, this path requires you to register and configure your own Discord Application, **fully independent of the one used for console sign-in** (Settings → Discord OAuth) — the two must be separate applications. This flow:

1. Requires its own Discord Application's Client ID + Client Secret, entered via Settings → Discord Bot's own OAuth config fields — **not** `DISCORD_OAUTH_CLIENT_ID`/`DISCORD_OAUTH_CLIENT_SECRET` (console sign-in's own credentials)
2. Initiates a separate Discord OAuth round-trip using those independent credentials
3. Lets you select a Discord guild you own
4. Registers that guild with the hosted Mentat bot automatically in-console

**One-time setup requirement for this fallback path:** register a redirect URI on **your own, independent** Discord Application:

1. Go to your Discord Developer Portal, on the independent application you created for this purpose (not the one used for console sign-in)
2. Add a redirect URI: `https://<your-console-domain>/api/integrations/discord/hosted-bot/oauth/callback`
3. Enter that same value in Settings → Discord Bot's Redirect URI field (pre-filled from this console's own address by default — only change it if this console is reachable at a different public address, e.g. behind a reverse proxy)

The hosted bot's setup-portal flow (via DM + mentat-link) remains available as a fallback, documented in the Mentat bot's own setup guide. This console does not know about a connection made that way, so it refuses its requests while **Hosted Bot** is chosen (see [Server binding](api-adapter-contract.md#server-binding-on-a-hosted-connection)). Prefer the button above.

## Prerequisites

- Dune Docker Console repository checked out.
- Node.js 22 for local smoke testing.
- A local Dune bot API token file.
- Console API reachable on `127.0.0.1:8088` or the configured admin bind port.
- Semgrep and Trivy for local security/SOC 2 readiness scans.

## Install Local Security Runtimes

From the repository root:

```bash
bash scripts/ensure-security-runtimes.sh
```

The script checks for:

```text
node
npm
curl
tar
docker
semgrep
trivy
```

It installs Semgrep if missing using the first available method:

1. `pipx install semgrep`
2. `uv tool install semgrep`
3. Python user install of `pipx`, then `pipx install semgrep`
4. Docker wrapper fallback using `semgrep/semgrep`

It installs Trivy if missing using:

1. Homebrew when available.
2. Latest GitHub release tarball into `$HOME/.local/bin` on Linux/macOS.

If `$HOME/.local/bin` is not on your shell PATH, add it:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

## Create Local Bot API Token

```bash
mkdir -p "$HOME/.config/dune-console"
printf '%s\n' 'local-dev-bot-api' > "$HOME/.config/dune-console/dune-bot-api-token.txt"
chmod 600 "$HOME/.config/dune-console/dune-bot-api-token.txt"
```

Use a real random token outside local testing.

## Start Console Adapter

From `console/api`:

```bash
DUNE_DOCKER_DIR="$HOME/dune-awakening-selfhost-docker-WSL" \
DUNE_BOT_API_TOKEN_FILE="$HOME/.config/dune-console/dune-bot-api-token.txt" \
DISCORD_PLAYER_ROLE_IDS=role-player \
DISCORD_ADMIN_ROLE_IDS=role-admin \
DISCORD_OWNER_ROLE_IDS=role-owner \
npm run start:discord-adapter
```

If runtime secrets are root-owned, use `sudo env` while preserving the same variables:

```bash
sudo env \
  PATH="$PATH" \
  HOME="$HOME" \
  DUNE_DOCKER_DIR="$HOME/dune-awakening-selfhost-docker-WSL" \
  DUNE_BOT_API_TOKEN_FILE="$HOME/.config/dune-console/dune-bot-api-token.txt" \
  DISCORD_PLAYER_ROLE_IDS=role-player \
  DISCORD_ADMIN_ROLE_IDS=role-admin \
  DISCORD_OWNER_ROLE_IDS=role-owner \
  npm run start:discord-adapter
```

## Smoke Test Bot Commands

From `discord-bot`:

```bash
npm ci --ignore-scripts

export DUNE_CONSOLE_API_URL=http://127.0.0.1:8088
export DUNE_BOT_API_TOKEN_FILE="$HOME/.config/dune-console/dune-bot-api-token.txt"
export DISCORD_GUILD_ID=local-guild
export DISCORD_PLAYER_ROLE_IDS=role-player
export DISCORD_ADMIN_ROLE_IDS=role-admin
export DISCORD_OWNER_ROLE_IDS=role-owner

npm run smoke:health
npm run smoke:status
npm run smoke:readiness
npm run smoke:services
npm run smoke:status-detail
```

## Expected Smoke Test Result

Each command should return `status: 200`.

The smoke output also includes:

```text
actorRoleIdsSent
consoleRolePolicy
```

Use those fields to verify the bot and Console adapter share the same role mapping.

## Test Gates

Run Console adapter tests:

```bash
cd ~/dune-awakening-selfhost-docker-WSL/console/api
npm ci --ignore-scripts
node --test test/discord*.test.js
```

Run bot gates:

```bash
cd ~/dune-awakening-selfhost-docker-WSL/discord-bot
npm ci --ignore-scripts
npm test
npm run security:secrets
npm run build
```

Run SOC 2 readiness check:

```bash
cd ~/dune-awakening-selfhost-docker-WSL
node scripts/soc2-readiness-check.mjs
```

If Semgrep or Trivy are missing, run:

```bash
bash scripts/ensure-security-runtimes.sh
node scripts/soc2-readiness-check.mjs
```

## Local Vulnerability Report

After Trivy is installed, generate filesystem scan input and the CVSS-ranked report:

```bash
mkdir -p artifacts/security
trivy fs --scanners vuln,secret,misconfig --format json --output artifacts/security/trivy-fs.json .
node scripts/generate-vulnerability-report.mjs
```

Read:

```text
artifacts/security/vulnerability-report.md
artifacts/security/vulnerability-report.json
```

## Smoke Test Troubleshooting

### 403 on Readiness or Services

The player role is not aligned.

Check:

- `actorRoleIdsSent` includes `role-player`.
- `consoleRolePolicy.playerConfigured` is `true`.
- The Console adapter was started with `DISCORD_PLAYER_ROLE_IDS=role-player`.

### 403 on Detailed Status

The admin role is not aligned.

Check:

- `actorRoleIdsSent` includes `role-admin`.
- `consoleRolePolicy.adminConfigured` is `true`.
- The Console adapter was started with `DISCORD_ADMIN_ROLE_IDS=role-admin`.

### 500 Missing Dune Command

Start the Console adapter with the repository root set:

```bash
DUNE_DOCKER_DIR="$HOME/dune-awakening-selfhost-docker-WSL"
```

### Permission Denied on Runtime Secrets

Use `sudo env` for local testing if existing runtime secrets are root-owned. Keep `DUNE_BOT_API_TOKEN_FILE` pointing at `$HOME/.config/dune-console/dune-bot-api-token.txt`.
