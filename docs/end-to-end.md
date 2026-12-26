# End-to-End Guide: From a Fresh Host to a Running, Secured Console

**Status:** Current | **Last Updated:** December 2026

This guide follows one path in order: prerequisites, install, the first
sign-in, turning on Discord sign-in and the authenticator second factor,
who can see and do what, API keys, the Discord bot, restarts and updates,
backups, the audit log, limits and lockouts, and what to do when something
goes wrong. Each part says what you will see and links to the page that holds
the detail. Where a linked page and this guide ever disagree, the linked page is
authoritative for that feature (and the code is authoritative over both).

Conventions used here:

- `dune ...` commands run on the server host, in the install directory, as the
  user who owns the install.
- Names in **bold** are labels you click in the Console.
- Paths such as `runtime/secrets/` are relative to the install directory.
- Tier names (Owner, Admin, Moderator, Player) are explained in
  [section 5](#5-the-tier-model).

Related reading: the [operator guide](operator-guide.md) (feature tour),
[Console IAM](console-iam.md) (the policy engine),
[sign-in upgrade guide](console/authentication-upgrade-guide.md) (the full
sign-in walkthrough), and the [documentation index](README.md).

---

## 1. Prerequisites

The root [README](../README.md) holds the authoritative tables. In short:

| Need | Notes |
|---|---|
| A 64-bit Linux host, a VM, or Ubuntu under WSL2 on Windows | A fresh Ubuntu server is the easiest. On Windows, run the installer in the Linux VM or WSL2 terminal, not in PowerShell or Command Prompt. |
| A regular user with `sudo` access | Do not run the installer as `root` and do not put `sudo` before it; it asks for administrator access only when it needs it. |
| AVX/AVX2 CPU support | The setup wizard's Host Check tests this. |
| RAM and disk | The README recommends starting at 20 GB RAM and 200 GB of storage. The Host Check warns below 16 GiB. |
| Docker and Docker Compose | The installer prepares Docker on supported Linux systems if it is missing. |
| A Funcom self-host token | You paste it in the setup wizard; it is stored at `runtime/secrets/funcom-token.txt`. |
| Ports forwarded for a public server | See the README ports table. Keep the Web UI port (`8088` by default) reachable only by people you trust, and keep database and internal ports private. |
| For Discord sign-in: HTTPS in front of the Console | A reverse proxy or tunnel. See [section 4.1](#41-discord-sign-in). |
| For Discord sign-in: your own Discord application | Created once in the Discord Developer Portal. See [section 4.1](#41-discord-sign-in). |

## 2. Install

Run the installer command from the README from a regular user account. It
downloads the latest release, starts the Web UI and prints the address to open.
By default it installs into a folder named `dune-awakening-selfhost-docker` in
your home directory; set `DUNE_INSTALL_DIR` to the full destination to install
elsewhere (the README shows the exact form). The installer chooses the Web UI
port from `ADMIN_BIND_PORT` (default `8088`); the port can be changed later from
**Settings → Web Console Port**.

Check that it is up:

```bash
dune console status     # the Console container and its URL
dune status             # the game stack
```

## 3. First start and first Owner sign-in

1. Open the address the installer printed.
2. Sign in with the generated admin password. That password signs you in as the
   **Owner**, the highest tier. The installer prints it; it is also stored at
   `runtime/secrets/admin-web-password.txt`. If `ADMIN_PASSWORD` is set in `.env`
   it manages the password instead, and **Settings** will refuse to change it.
3. Until the host is set up (an `.env`, the Funcom token and a battlegroup file,
   or another sign of an earlier deployment), signing in opens the **setup
   wizard** instead of the Console. **Deploy a New Server** walks Host Check,
   Server Identity, Funcom Token, Ports, Review, Install and Finish. **Restore a
   Dune Docker System Backup** is the path for moving to new hardware. The steps
   are described in [operator guide, section 1.1](operator-guide.md#11-first-run-setup-wizard).
4. Once the wizard finishes, the Console opens on **Home**.

Keep the admin password. It is also your break-glass sign-in if Discord is ever
unavailable. Do not expose the Web UI port to people you do not trust.

## 4. Securing sign-in

There are three ways to sign in. They are independent; turning one on does not
turn another off.

| Method | Who it is for | Default |
|---|---|---|
| Password | The shared admin account, always the Owner | On |
| Password plus authenticator app | The same account, with a 6-digit code | Off; you opt in |
| Sign in with Discord | Each person signs in as themselves; their tier comes from their Discord roles | Off until set up |

### 4.1 Discord sign-in

What you need first: a Discord server (the "home server") whose members include
your staff and players, a Discord application of your own (one per console; it
needs no bot and no invite), the role IDs you want to map, and HTTPS in front of
the Console.

**HTTPS is required.** Discord's sign-in carries a one-time state cookie across
the redirect back from Discord. That cookie is `SameSite=None; Secure`, which a
browser only stores over HTTPS. Over plain HTTP every Discord sign-in fails: the
visitor sees the generic "Sign In Could Not Be Completed" page with a reference
code, and the audit row for the callback names the reason (`missing_pending_cookie`).
Put the Console behind a reverse proxy or tunnel that terminates TLS, then set
`ADMIN_SECURE_COOKIES=1` so the Console's own session cookie is `Secure` too. Behind a proxy, also set `CONSOLE_TRUSTED_PROXY_IPS` to
the proxy's exact address so the sign-in limits count real visitors (see
[section 12](#12-rate-limits-and-lockouts)).

Setup, in short (the screen-by-screen version is in the
[upgrade guide](console/authentication-upgrade-guide.md#sign-in-with-discord-role-based-access)):

1. In the Discord Developer Portal create an application, upload an icon (the
   name and icon are what people see on Discord's consent screen), copy the
   **Client ID**, reset and copy the **Client Secret**, and add the redirect URL
   `https://<your-console-host>/api/auth/discord/callback` exactly.
2. On the host, set `DISCORD_OAUTH_CLIENT_ID`, `DISCORD_OAUTH_CLIENT_SECRET` (or
   put the secret in `runtime/secrets/discord-oauth-client-secret.txt`, mode
   `0600`) and `DISCORD_OAUTH_REDIRECT_URI` in `.env`, then `dune console restart`.
   Pick one place for the secret: a value in `.env` always wins, and Settings then
   refuses to rotate or forget it.
3. Signed in with the admin password, open **Settings → Security**, find the
   **Discord** card and choose **Continue with Discord**. You return with who you
   are and the servers you own; choose the home server. **The owner of that
   Discord server is the Console Owner** automatically; there is no owner field.
4. Enter role IDs: Admin (required), Moderator (optional), Player (recommended).
   Leave **Require Discord 2FA For Owners And Admins** ticked unless you have a
   reason not to. It is a gate on the Discord account's own two-factor, not an
   extra code the Console asks for. Tick **I know this console's admin password**
   (your way in if Discord is unavailable).
5. Choose **Enable Discord Sign In**, then **Restart Console** on the confirmation
   screen (or run `dune console restart` on the host). Later Discord changes use
   the restart window described in [section 9.1](#91-restarting-the-console).

Afterwards the sign-in page leads with **Sign In With Discord**, with **Use a
Different Discord Account** and **Use Console Password** beneath it (the second
changes to **Hide Password Form** once the password fields are open). After you
sign out, the next Discord sign-in asks Discord to show its authorization screen
once, where you can switch accounts.

Things to know:

- A person with several mapped roles gets the highest tier. One role maps to one
  tier only.
- In **Settings → Security → Discord** you can **Disable Discord Sign In** (reversible; your
  application and role settings are kept; it asks for your password, and a code if
  an authenticator is enrolled), **Enable Discord Sign In** again (it asks first,
  and applying it needs a Console restart), or **Remove Discord Connection**
  (deletes the saved credentials; you type "forget" to confirm, and it asks for your
  password, and a code if an authenticator is enrolled).
- A Discord sign-in has a maximum age of 60 minutes that activity does not extend
  (`DISCORD_SESSION_MAX_AGE_MINUTES`, minimum 5, `0` turns the cap off).
- Roles are not only read at sign-in. While someone is signed in, the Console asks
  Discord every 30 seconds whether they still hold a role
  (`DISCORD_SESSION_REVALIDATE_SECONDS`, default 30, minimum 5; it cannot be turned
  off). A person who moved to a lower role is demoted in place straight away. An
  Owner or Admin whose role is gone is signed out at the first definite answer; a
  Moderator or Player at the second check in a row. If Discord (or a companion
  bot's hand-off) cannot answer, the session is kept for up to 5 minutes and then
  ended.
- **Before every change** a Discord-signed-in person makes (any request other than
  GET, HEAD or OPTIONS: a backup, a restore, a grant, a restart, a setting), the
  Console asks Discord again unless it confirmed their role in the last 5 seconds.
  If the role is gone the change is refused with `401` and "Your Discord roles no
  longer allow access to this console. Sign in again.", and the session ends. If
  Discord cannot answer, the change still goes through when Discord confirmed the
  role within the last 60 seconds and has not denied it since (the audit row
  `auth.session.write-graced`); otherwise it is refused with `503`, "could not
  confirm your Discord roles just now, so nothing was changed", and a `retry-after`
  of 5 seconds. Reading pages is not held up by this. The details and trade-offs are in the upgrade guide's
  [live re-check section](console/authentication-upgrade-guide.md#how-long-a-discord-sign-in-lasts-and-what-happens-when-someone-loses-a-role).
- A Discord sign-in is never blocked by password failures, and the reverse.

### 4.2 The authenticator second factor

Turning the feature on makes it available; it does not force anyone into it.

1. Set `CONSOLE_TOTP_ENABLED=1` in `.env` and run `dune console restart`.
2. Signed in, open **Settings → Security → Account Security → Two-Factor
   Authentication** and choose **Enable 2FA**. Enter your current password. A setup
   popup opens and you have 10 minutes.
3. Scan the QR code (or type the printed secret), enter the 6-digit code, then
   save the ten recovery codes. They are shown once. Each works once.
4. From then on, password sign-in asks for the password and the current code.

Rules worth knowing:

- Each code can be used once, so after a rejected code wait for the next one.
- **Login Password** and **Regenerate Recovery Codes** then ask for a current code
  as well as the password. **Disable Two Factor Authentication** needs both too.
- The second factor applies to password sign-in only. Discord sign-in never asks
  for the Console password or the authenticator; for Owner and Admin it relies on
  the Discord two-factor requirement above.
- If you lose the phone but have a recovery code, use **Lost access to your
  authenticator?** on the sign-in page. If you lose both, the reset is done on the
  host; see [two-factor recovery](console/two-factor-recovery.md).
- Back up `runtime/generated/console-second-factor.json` and its `.watermark`
  file together. Preserve the latest watermark on restore. Follow the
  [backup restore steps](console/authentication-upgrade-guide.md#backups)
  if the watermark was lost or rolled back.
- While a two-factor setup or re-setup is open, a browser that lands on a gated
  page sees a plain "Finish Two-Factor Setup" page with a link back to sign-in.
  Scripts and the web app still get the 403 JSON answer.

## 5. The tier model

Every signed-in person, API key and bot request resolves to one of these. The
defaults are deliberately strict: anything that could break or compromise the
deployment is Owner-only, and a capability added in a later release defaults to
Owner-only until an Owner grants it. Owners can change what Admin, Moderator and
Player may do in **Access Control** (sidebar, Owner only), but a fixed set of
"crown-jewel" actions cannot be granted to any lower tier or to any API key
(see [Console IAM](console-iam.md) and `console/api/src/policy.js`).

### 5.1 What each tier can see and do

| Tier | Comes from | Can see | Can do | Cannot |
|---|---|---|---|---|
| **Owner** | The admin password, or the owner of the Discord home server | Everything, including the install directory, the bound host and raw command output | Everything: Settings, Access Control, credentials (Funcom token, passwords), Console restart and updates, restore and import of backups, SQL console, addons, item grants and the economy, API keys, Discord and bot setup | Nothing is withheld |
| **Admin** | The Discord role mapped as Admin | Server, players, maps, guilds, bases, storage, vehicles, blueprints, exchange, landsraad, sietches, deep desert, logs, chat, the database table browser (read only), backup lists and update checks. The install directory and bound host are left out of the sign-in state (see 5.2) | Operate and moderate: start, stop and restart the server and its services, bring map shards up and down, kick, ban, teleport, broadcast, message of the day, announcements, map chat, read and clear the admin action history, take database and system backups, delete system backups, check for updates | Open Settings or Access Control; restore, import, download or delete database backups; download or restore system backups; apply updates; run the SQL console; install addons; grant items or touch the economy; change any configuration or credentials |
| **Moderator** | The Discord role mapped as Moderator | Server health, maps, sietches, deep desert, players, guilds, bases, storage, blueprints, vehicles, exchange, landsraad and logs. The install directory and bound host are left out of the sign-in state | Kick, ban, teleport, mass kick, broadcast, map chat | Backups, database, updates, addons, settings, care package, server lifecycle, configuration, economy |
| **Player** | The Discord role mapped as Player | Home health, their own character, their own guild and its roster, and the bases, vehicles and storage they own (not ones they co-own or share). No Live Map. Other players' names are removed | Suggest translation corrections | Anything that is not their own data |
| **API key** | A key an Owner created | Only what its scopes grant; the install directory and bound host are left out of the sign-in and setup state, as for Admin | Only what its scopes grant, at most Read or Read+write per namespace (Read only for `updates` and `addons`), never a crown-jewel action, and never the `settings`, `database`, `setup` or `community` namespaces | Everything not scoped; a new key has no scopes at all |

Sources: the default policies in `console/api/src/policy.js`, the Player route
allowlist in `console/api/src/playerScope.js`, and the key rules in
[API keys](console/api-keys.md). A custom policy saved in Access Control replaces
the default for that tier, so check **Access Control** if what you see differs.
The Discord bot's commands have their own tier table; see [section 8](#8-commands-per-tier).

Console pages follow the same tiers: a tab or page appears only if the signed-in
session may use something on it (for example a Moderator does not see the Admin
Tools tabs that would open to a blank page). Hiding is cosmetic; the server
refuses the request regardless.

### 5.2 What is hidden below Owner

Two parts of the Console decide what a person below Owner may read about the host.
They do not yet cover the same ground, so read both lists.

**The Console's own responses.** In this build the following are withheld below
Owner:

- **Sign-in, login and setup state.** The install directory (`repoRoot`) and
  the bound host are sent to the Owner only (and to a two-factor enrolment
  session). Admin, Moderator and API keys keep the port numbers; Player, an
  unknown tier and a request with no session get neither (see 5.3).
- **Sign-in state, signed out.** The state route returns only what the sign-in
  page draws: the app name, whether password sign-in is on, and whether Discord
  sign-in is configured. The instance id, version, build id and Discord detail are
  returned to a signed-in session only.
- **Signed-out pages.** Every page a visitor who is not signed in can reach says
  what happened in one plain sentence and shows a short reference code. No role
  id, setting name, path or tier name appears. The detail goes to the audit log
  (`auth.signed-out-page`) and the console log under the same code, and to the
  Owner's Settings page (the last 20 codes), so you can match a visitor's report.
- **Error text.** Moderator and Player sessions get one generic sentence in place
  of database, system and command error text; the real text goes to the console
  log. Owner and Admin see it unchanged, and so does an API key (see
  [Console IAM](console-iam.md)).

**Console responses.** Many read routes return the output of the `dune` command as
`stdout`, `stderr` and `exitCode`, and task results, log downloads, exports and backup
lists carry similar text. In this build the Console passes its own response bodies
through the same scrubbing engine for everyone except the Owner's own session (an
Admin, a Moderator, a Player and an API key), so host
addresses, directories and contact addresses are hidden there too (ports stay
visible). Only the Owner receives the text as the backend wrote it. Give API keys
only to tools you trust with the rest of the console's data. (On the #202 branch alone
this response-side scrubbing is not present.)

**The Discord adapter.** Replies are built for the actor's tier. Only an Owner
actor receives raw text. Below Owner the shared scrubbing engine
(`console/api/src/hostScrub.js`) replaces:

| Detail | What a non-Owner sees |
|---|---|
| IPv4 and IPv6 addresses, in every written form | `<hidden>` |
| E-mail addresses | `<hidden>` |
| Dotted host names, and the host and path of every URL | `<hidden>` |
| Host paths (absolute, relative, home, Windows, UNC, the install directory) | `<hidden>` |
| Secrets (tokens, passwords, keys, webhook URLs) | Redacted |

The rule for host names is deny by default: a dotted name whose last part is
letters (any script) is hidden unless it is a known file name or a version. When
unsure the engine hides, so a file such as `notes.md` or a player name such as
`Sand.Walker.me` can show as hidden in free text. Every string value and every object key is scrubbed, so a new
field cannot leak by default. See [section 8](#8-commands-per-tier) for what each
command returns, and [Working with Codex](codex.md) for the engine's contract.

### 5.3 Ports: what Admin and Moderator may see

The decision: **Admin and Moderator may see ports and protocols, but never host
addresses, directories or contact addresses.**

- In the Console, the port map the Server Control checklist and readiness
  timeline draw is kept in the sign-in and setup state for Admin, Moderator and
  API keys. They receive no install directory and no bound host. A Player, an
  unknown tier and a request with no session receive neither those nor the port
  numbers.
- In the Discord bot, `infra ports` shows Player, Moderator and Admin each
  endpoint's port and protocol and whether each listener is listening. Only Owner
  also sees the advertised and bound addresses. Anything in the output the
  allowlist does not recognise is dropped, not passed through.
- Owner always sees everything.

## 6. API keys

For scripts, dashboards and bots that call the Console API without a browser.
Manage them in **Settings → API & Integrations → API Keys** (Owner only).

- A new key has **no access**. You grant access one namespace at a time, as
  **Read**, **Read+write**, or an explicit list of actions. There is no
  grant-everything control.
- The full key is shown **once**, at creation. A lost key must be revoked and
  replaced.
- Use it as `Authorization: Bearer <key>`. No cookie or CSRF token is involved. An
  invalid, disabled or expired key gets `401` and does not fall back to cookies.
- A key can never reach a crown-jewel action, whatever its scope, including
  giving or editing player items, currency and progression changes, item grants
  into storage and bases, care package grant cycles, market writes, and restoring,
  importing or deleting database backups.
- A key gets the same sign-in and setup state as Admin (no install directory or bound host; section 5.2).
- Each key has its own per-minute limit (default 60, range 1 to 10000) and all
  keys share a ceiling of 20000 a minute. A client address with more than 30 failed
  credential attempts in a minute gets `429`.
- Optional expiry; enable and disable switch; revoke is permanent.
- Creating, changing and revoking keys, refusals (`auth.api-key-denied`) and rate
  limits (`auth.api-key-rate-limited`) are audited. Key material never is.

Details, scopes and the stored-file layout are in [API keys](console/api-keys.md).

## 7. The Discord bot

A Discord bot reaches the Console through the **Discord adapter**. The adapter is
**disabled by default**, read-mostly (its only writes are player-link bookkeeping
and the opt-in broadcast), bearer-token protected and role-gated. You run the bot
yourself and point it at the adapter. Start with the
[adapter README](integrations/discord-integration/README.md).

### 7.1 Self-hosted adapter (you run the bot)

1. In `.env`, set `DUNE_DISCORD_ADAPTER_ENABLED=true`, `DUNE_BOT_API_TOKEN_FILE`
   to the token file, and the role IDs: `DISCORD_PLAYER_ROLE_IDS`,
   `DISCORD_MODERATOR_ROLE_IDS`, `DISCORD_ADMIN_ROLE_IDS` and, if you want,
   `DISCORD_OWNER_ROLE_IDS`.
2. Create the token file with a private, random value and give the same token to
   the bot through its own secret configuration.
3. Rebuild the Console (`dune console restart`) and check
   `/api/integrations/discord/health` with the bearer token.

The token authenticates the calling service. The Console then trusts the user and
role IDs that service sends for each request, so keep the token private and
rotate it on both ends if it leaks. Changing the Console password does not rotate
it. An actor with none of the mapped roles is "public" and can only call
`server status` without the diagnostic option. `server health`, `infra version` and
the catalog need the bearer token alone.

The in-game broadcast also needs `DUNE_DISCORD_WRITES_ENABLED`, and on the stock
`docker-compose.web.yml` that variable is not forwarded to the container, so
broadcast stays disabled (403 `writes_disabled`) until you forward it on purpose.

### 7.2 Hosted bot (the hosted service runs the bot)

**The hosted path is not verified end to end.** With `MENTAT_LINK_CONSOLES_BASE_URL` set, the Console can have the hosted bot service confirm three things: that this server is registered with this Console, that the service holds the same roles, and that a registration was removed. Each is what the service answered. The Console cannot look at Discord itself or see whether the bot works there, so the hosted setup always shows a "Not verified end to end" notice. The requests are tested against a stand-in for the service; they have not been run against a real service, its proxy or Discord. Without the value nothing can be confirmed, and Settings shows only what is active on this Console and "Not confirmed by the hosted bot service". The self-hosted path is not affected. See the [setup guide](integrations/discord-control-bot/setup-guide.md#connecting-to-a-hosted-bot-service).

**Roles.** The hosted bot decides with the service's own copy of the roles who may use a command. With `MENTAT_LINK_CONSOLES_BASE_URL` set, **Save Roles** also sends the Player, Moderator and Admin roles there, and connecting sends them when any are set. The save on the Console always counts, also when the service does not answer; Settings then says what the service holds and offers **Send Roles Again**. Without the value, **Save Roles** changes the Console only, and the bot's own roles are set on the service's setup page.

**Ending a connection.** With `MENTAT_LINK_CONSOLES_BASE_URL` set, **Disable Bot**, **Regenerate Token** and switching to **Self Hosted** first ask the service to remove this Console's registration, and the bot then leaves the Discord server. The change on the Console is made whatever the service answers, so the old token stops working in any case. What the service did not confirm is shown in Settings and tried again for 7 days. See [ending a connection](console/API-REFERENCE.md#ending-a-hosted-connection).

**Nothing connected.** While **Hosted Bot** is chosen and no server is connected, the Console refuses every request from a bot, also from your own, and says so in its log when it starts. To use your own bot, select **Self Hosted**. If a connection attempt has ended, the token was replaced: then also select **Regenerate Token** and give your bot the new one.

## 8. Commands per tier

The adapter has its own tier table (public, Player, Moderator, Admin, Owner),
derived from the roles you map in `.env` or in the wizard. It is separate from the
Console tier table, but the names mean the same. The live, authoritative list is
the catalog the bot fetches from `GET /api/integrations/discord/catalog`; the
table below is derived from `console/api/src/integrations/discord/policy.js` and
`commandCatalog.js`.

| Command (group and subcommand) | Lowest tier | Notes |
|---|---|---|
| `server health` | Bearer token only | No actor needed |
| `server status` | Public | `diagnostic: true` needs Admin and is scrubbed below Owner |
| `server readiness` | Player | |
| `server services` | Player | |
| `server maintenance` | Player | Below Owner, only the check rows and the READY, WARMING or NOT READY verdict |
| `infra version` | Bearer token only | |
| `infra servers`, `infra ports`, `infra db` | Player | Addresses, paths and contact addresses hidden below Owner; `ports` shows port, protocol and listening state |
| `player link`, `verify`, `unlink` | Player | Link requests and wrong codes are throttled; the reply is the same whether or not the character exists |
| `player whoami`, `inventory`, `find`, `storage` | Player | Your own linked character. Guild scope needs Moderator. Naming another player (`player` field) needs Admin and is audited; any lower tier gets 403 `lookup_not_allowed` |
| `data population` | Moderator | |
| `data maps` | Moderator | Below Owner, one row per map with mode and partition counts |
| `data backups` | Moderator | **POST only**, metadata only (no paths). A GET gets 403 `actor_required` |
| `ops announcements` | Moderator | |
| `logs service` | Admin | Capped and redacted; below Owner addresses and paths show as `<hidden>` |
| `ops activity`, `combat`, `resources`, `economy`, `armory`, `soc`, `prometheus` | Admin | |
| `admin broadcast` | Admin | Also needs `DUNE_DISCORD_WRITES_ENABLED` |

Owner has everything Admin has, and is the only tier that receives the raw text.
A bot should omit the `player` field unless the caller is Admin or Owner.

## 9. Restarts and updates

### 9.1 Restarting the Console

Some changes (for example Discord sign-in settings) need a Console restart. The
Console shows one restart window for all of them:

1. After a save that needs a restart, a dialog counts down **10 seconds** and
   offers **Restart now** and **Later**. Escape and a click outside mean Later.
   At zero it restarts.
2. The dialog says the Console is unavailable while it restarts, usually about a
   minute and longer if it has to rebuild, and that the game servers are not
   affected.
3. **Later** leaves a **Console restart pending** banner with **Restart now** and
   **Dismiss**. The Console remembers the pending state in memory, so it survives a
   page reload (a restart clears it), and every signed-in person who may read
   settings (the Owner, by default) sees it; the page checks every 30 seconds. A
   dismissed banner stays hidden for that browser session and comes back for the
   next pending change.
4. If your session cannot restart the Console, the banner says so and tells you to
   run `dune console restart` on the server. This also happens after you disable
   Discord sign-in from a Discord session and reload the page, because that session
   ended.
5. **The one-time restart token.** Disabling Discord sign-in ends the Discord
   session that made the change, so the follow-up restart could not carry a
   session. The disable, enable and forget routes therefore hand the page a random
   token (only to a session that may change settings). It asks for this one restart
   and nothing else, works once, expires after 15 minutes, and a newer token
   replaces it. It lives in the page's memory only, so a reload loses it. Ten wrong
   tokens a minute from one address (with no usable session) get `429`.

A restart ends **every** session. See [section 12](#12-rate-limits-and-lockouts)
and [upgrade notes](#14-upgrade-notes).

From the host:

```bash
dune console restart    # rebuild the image and restart safely
dune console reload     # recreate the container without rebuilding, to pick up a changed .env
dune console status     # the container, its URL, and any other Console containers that could take the port
```

**Quiesce of leftover containers.** The Console uses host networking and a restart
policy, so any other container built from a Console image competes for the one web
port. A leftover rollback copy (an older image kept under another name, for
example the live name with `-prev`, `-old` or `-backup` after it) can win that race
and serve the old build while the health check still answers. `restart`, `reload`
and the self-update rebuild therefore stop every such leftover before replacing the
live container, and set its restart policy to `no`. The copy is kept, not deleted.
A second Console instance on another port, the update helpers and the container
running the script are left alone. If a leftover cannot be stopped, the command
refuses before touching the live container.

**Build check.** After starting the new container, the script asks the Console's
unauthenticated `/api/health?build=<id>` whether the build answering the web port
is the one it just started. After a rebuild, an answer without a match is a failure
and a "no" names the Console containers that probably hold the port; only
`dune console reload` (no rebuild) treats a missing answer as a warning. No answer
in time (it asks about every 2 seconds, up to 45 times) only warns, and when the
web port is not configured and the script had to guess 8088, a mismatch also only
warns.

### 9.2 Restarting the game

Restarting the Battlegroup or a single service from Server Control needs the
server lifecycle actions (Owner and Admin). Scheduled and player-aware restarts
are described in [restart queue](console/restart-queue.md).

### 9.3 Updating the game and the stack

There are two separate mechanisms (see [operator guide, section 5](operator-guide.md#5-updates)):

- `dune update ...` updates the game server content.
- `dune self-update check | list | install [latest|<tag>]` updates this stack
  (the Console and scripts).

A stack update:

1. Backs up the current stack files to
   `runtime/backups/self-update/<timestamp>-<tag>/project-files.tgz`.
2. Installs the release and restores your local state (`.env`, the
   `runtime/generated` files and the secrets it tracks).
3. Rebuilds the Console. If the update was started from the web Console, a helper
   container does the rebuild and the session inside the Console ends when the
   Console is replaced.
4. Moves the security generation on, so everyone signs in again.

If the rebuild did not succeed, the output tells you to review
`runtime/generated/web-console-rebuild.log` and run `dune console restart`.

**Going back.** Run `dune self-update list` and `dune self-update install <earlier
tag>`. Before you do, read the upgrade guide's
[going back to an earlier release](console/authentication-upgrade-guide.md#going-back-to-an-earlier-release)
section: an earlier release without two-factor support signs the Owner in with the
password alone, and the policy and API key files have `.original` copies you may
need to put back.

Take a database backup before any update ([section 10](#10-backups)).

## 10. Backups

| What | Where it lives | Made, restored and deleted with |
|---|---|---|
| Database backups (a dump file with a metadata sidecar) | `runtime/backups/db` by default | **Backups → Funcom Backups**, or `dune db backup`, `dune db restore <file>`, `dune db delete <name>` |
| System backups (database plus `.env`, `runtime/generated/` and `runtime/secrets/`, encrypted with a passphrase) | `runtime/backups/system/` | **Backups → System Backups (Encrypted)**, or `dune db backup-system`; scheduled with **Automatic System Backups** or `dune db auto-system` |
| Restore safety copy (what a restore replaced) | `runtime/backups/restore-<timestamp>/` | Made by every restore; the newest five are kept by default (`DUNE_RESTORE_SAFETY_KEEP`) |
| Stack files before an update | `runtime/backups/self-update/` | Made by `dune self-update` |
| Base backups | Bases panel | See [base backups](console/base-backups.md) and [base deletion](console/base-deletion.md) |

Who may do what:

- **Take** a database or system backup: Owner and Admin.
- **Restore, import, download or delete** database backups, and **restore,
  import or download** system backups: Owner only. Admin may delete system
  backups. API keys can never restore, import or delete database backups.
- **List** backups: Owner, Admin and Moderator through the Discord bot (metadata
  only, no paths, POST only); Owner and Admin in the Console. The Console list
  carries the command's own text next to the rows, and Admin receives it as it is.
- Restore previews before it applies. A system restore also asks what to do about the Battlegroup identity and the admin audit log. A restore into a deployment with a different
  Battlegroup ID asks you to choose **Adopt Backup ID** or **Keep Current ID** first
  ([database backups](console/database-backups.md)).
- **There is no way to open a system backup without its passphrase.** Store the
  passphrase somewhere durable and separate from the archive. A system backup holds
  the Console's admin password and secrets, so treat the file like a credential.
- Restore tests are worth doing before you need them. Restore into a spare
  deployment, not into the live one.

## 11. The audit log

The Console writes one JSON object per line to
`runtime/generated/web-admin-audit.jsonl` (mode `0600`). Nothing in the Console
reads it back; you read it on the host.

Each row has a timestamp, an `action`, the HTTP method and path (without the
query string), `remote` (the connecting address), `client` (the forwarded address,
written only when it differs from `remote`, behind a trusted proxy), `principal`
and a `detail` object. The principal is `{type: "session", tier}` for a browser
(plus `userId` for a Discord sign-in) and `{type: "api-key", id}` for a key; it is
empty on routes that run before sign-in. The browser session id is never written,
because it is half of the session cookie. Rows never hold a password, code, token
or secret.

What is recorded:

| Area | Examples of `action` |
|---|---|
| Sign-in | `auth.login` (always one name, with `ok` and a `reason` such as `bad_password`, `rate_limited` or `totp_*`), `auth.logout`, `auth.oauth.start`, `auth.oauth.callback`, `auth.2fa.confirm`, `auth.recovery-code-consumed`, `auth.signed-out-page` (with the reference code) |
| Sessions | `auth.sessions.ended` (reason `restart`, `security_config_changed` or `first_start` at start-up; `admin_password_changed`, `second_factor_enrolled`, `second_factor_replaced`, `second_factor_disabled`, `discord_sign_in_enabled`, `discord_sign_in_disabled`, `discord_sign_in_forgotten` or `discord_setup_changed` while running), `auth.session.revoked` and `auth.session.tier-changed` (Discord re-checks), `auth.session.write-refused` and `auth.session.write-graced` (Discord write checks) |
| Refusals | `request.refused` with a `reason` (`no_session`, `csrf`, `forbidden`, `rate_limited`) and `status`, for writes only |
| API keys | `settings.api-key-create`, `settings.api-key-update`, `settings.api-key-revoke`, `auth.api-key-failed`, `auth.api-key-denied`, `auth.api-key-rate-limited` |
| Settings and setup | `settings.*`, `setup.*`, `iam.policy-set` |
| Backups | `backup.create-system`, `backup.restore-system`, `backup.download-database`, `backup.download-system`, `backups.transfer.*` |
| Player and server actions | `players.ban`, `players.unban`, `admin.broadcast`, `restart-queue.*`, `care-package.*`, `database.*` |
| Discord adapter | `discord.player.lookup`, `discord.player.link`, `discord.ops`, `discord.status` |

Rows an unauthenticated visitor can trigger (limiter blocks, `no_session`,
refused writes) are throttled: one row per client, reason and minute, with a cap on
rows per minute and separate budgets for anonymous and signed-in rows. What is
held back is counted in a `suppressed` field on the next row, so a flood of
requests cannot hide a signed-in person's refusal or fill the file. A summary row
(`request.refused.suppressed`) counts what a window held back. The file is
append-only and grows; plan disk for it.

If you match failed sign-ins in an external alert or fail2ban rule, match
`auth.login` rows with `ok: false`.

## 12. Rate limits and lockouts

| What | Limit | Then |
|---|---|---|
| Password sign-in, failures | 8 per address and 32 in total per 15 minutes | Blocked for 15 minutes |
| Password sign-in from a known browser or a held password session | 8 failures per browser per 15 minutes, counted on its own | Blocked for 15 minutes, and a stranger's failures cannot block it |
| Authenticator code, wrong codes after a correct password | 5 in a row | Codes are not checked for 30 seconds, doubling with each further wrong code up to 15 minutes; a recovery code still works |
| Discord sign-in start | 20 a minute per address | `429` |
| Discord sign-in callback failures | 8 per address per 15 minutes | Blocked for 15 minutes |
| Admin changes (writes) | 20 a minute per session and address, per kind of change, and 200 a minute in total | "Too many admin changes. Wait Ns, then try again." |
| API key requests | Per key (default 60 a minute) and a shared ceiling of 20000 | `429` with `retry-after` |
| API key failed credentials | 30 a minute per address | `429` |
| Discord bot player link | 5 link requests per user per 10 minutes; 5 wrong verification codes per user per 10 minutes | `429`; held in memory, so a Console restart clears it |

A browser that has signed in with the admin password carries a signed
`asc_device` cookie (HttpOnly, SameSite=Strict, sign-in routes only, 30 days). It
grants nothing; it only picks the limit bucket, so that on a plain port forward,
where every visitor shares one address, other people's bad passwords do not lock
you out. It is retired by a restart, a password change and any other security
change. A browser that has never signed in can still be blocked by a stranger's
failures for up to 15 minutes; sign in with Discord, wait, or put a reverse proxy
in front and set `CONSOLE_TRUSTED_PROXY_IPS`.

**Restarts and security changes end sessions.** Every session carries a security
generation. It moves on at every start of the Console (a restart, an update or a
rebuild) and at every security change made while it runs: an admin password
change, enabling, replacing or disabling two-factor, and saving, disabling,
re-enabling or forgetting Discord sign-in. Everyone else is signed out. The session
that made the change stays signed in under a new session id and cookie, except
after an admin password change, which signs out every session, that one included,
so you sign in again with the new password. The change is made before the setting
is saved, so if saving fails everyone, including that session, is already signed
out. The generation is kept in
`runtime/generated/console-security-generation.json`; deleting it is harmless.

## 13. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Signed out again after a restart or an update | A restart moves the security generation and ends every session | Expected. Sign in again. The audit row `auth.sessions.ended` says why |
| "Too many" sign-in attempts, or blocked for 15 minutes | The password limit, often because everyone shares one address behind a proxy or port forward | Wait the full window. Behind a proxy set `CONSOLE_TRUSTED_PROXY_IPS`. Sign in with Discord meanwhile |
| Discord sign-in fails with "Sign In Could Not Be Completed" and a reference code | Often the Console is reached over plain HTTP, so the state cookie is dropped (the audit row for `auth.oauth.callback` says `missing_pending_cookie`) | Put the Console behind HTTPS and register the `https://` redirect URL |
| Discord sign-in refused for an Owner or Admin | Their Discord account has no two-factor and the gate is on | Turn on Discord two-factor, or set `DISCORD_OAUTH_REQUIRE_MFA_TIERS` to `none` and `dune console restart` |
| Discord sign-in signs in as the same account every time | Discord reuses the account the browser is signed in to | Choose **Use a Different Discord Account** on the sign-in page. After a sign-out the next sign-in shows Discord's authorization screen once |
| A page says "Sign In Not Available" with a short code | A configuration fault on the Console side; the page deliberately gives no detail | Find the code in the console log or the audit log (`auth.signed-out-page`), or in the Owner's Settings page, and fix what it names |
| "needs to be upgraded to a newer version" at sign-in | The two-factor state was written by a newer Console than the one now running | Do not delete the state. Update forward again |
| Lost phone, still have recovery codes | | **Lost access to your authenticator?** on the sign-in page |
| Lost phone and recovery codes | | The host-side reset in [two-factor recovery](console/two-factor-recovery.md). Your password is not affected |
| A change is refused with "Your Discord roles no longer allow access..." | The person's role was removed | They sign in again. Check their roles in Discord |
| A change is refused with "could not confirm your Discord roles just now" (`503`) | Discord is rate limiting or unreachable, and the last confirmation is older than 60 seconds | Retry after a few seconds, or sign in with the Console password |
| A Discord bot reply shows `<hidden>` | The actor is below Owner | Expected. Only an Owner actor receives host details in bot replies |
| Admin cannot open Settings, restore a backup or apply an update | Those actions are crown-jewel, Owner-only actions | Use an Owner session. Access Control cannot grant a crown-jewel action to another tier |
| Browser shows a 403 JSON page during two-factor setup | A setup is open and the route is gated, and the request was not a browser page navigation | Finish or cancel the setup. A browser navigation gets a "Finish Two-Factor Setup" page; scripts and the web app get the 403 JSON answer |
| The old Console build answers after a restart | A leftover rollback container held the web port | `dune console restart` stops leftovers and checks the build; `dune console status` lists other Console containers that could take the port |
| Banner "This session cannot restart the Console. Run dune console restart on the server." | The session lacks the settings permission, or it ended after disabling Discord sign-in and the page was reloaded (the one-time token is gone) | Run `dune console restart` on the server |
| Bot command `data backups` answers 403 `actor_required` | The bot calls GET | The bot must POST with its actor |
| Bot command answers 403 `lookup_not_allowed` | A non-Admin sent the `player` field | Omit `player`, or use an Admin |
| `/broadcast` answers 403 `writes_disabled` | `DUNE_DISCORD_WRITES_ENABLED` is not set, or not forwarded to the container | See [section 7.1](#71-self-hosted-adapter-you-run-the-bot) |
| API key answers 403 `api_key_scope` | The key's scopes do not include that action | Edit the scopes. Crown-jewel actions are never available to a key |
| API key answers 401 | Invalid, disabled or expired | Create a new key |
| Admin changes answer "Too many admin changes" | The write limiter | Wait the number of seconds shown |
| Setup wizard blocked at Host Check | A failed check (only a failed check blocks; a busy port is a warning) | Fix the named check; see the [operator guide](operator-guide.md#11-first-run-setup-wizard) |

More symptoms and fixes are in the
[sign-in upgrade guide](console/authentication-upgrade-guide.md#if-something-goes-wrong),
the [Discord troubleshooting page](integrations/discord-integration/troubleshooting.md)
and the [operator guide](operator-guide.md).

## 14. Upgrade notes

These describe behaviour you should expect when you update from a build that does
not have it. Nothing here needs a migration; every item is a change in what a
person sees or has to do.

- **Everyone signs in again after an update or restart**, password and Discord
  sessions alike. Operators who relied on staying signed in across
  `dune console restart` will now sign in again.
- **Below Owner, fewer host details are sent.** The sign-in, login and setup state
  leave out the install directory and bound host for every tier but Owner, and a
  Player also gets no port numbers. Discord bot replies below Owner show `<hidden>`
  for addresses, host names, URLs, paths and contact addresses. The Console's other
  response bodies are not scrubbed in this build (section 5.2).
- **The signed-out state route returns less.** A client that read the version,
  build id, instance id or Discord detail from it without signing in now gets
  nothing; the Console's own web app reads them after sign-in.
- **A failed sign-in is now `auth.login` with `ok: false`** and a `reason`, not
  `auth.login-failed`. Update external alert rules.
- **A bot that lists backups must POST.** A GET gets 403 `actor_required`. Update
  the bot at the same time as the Console.
- **Players can link their character and read their own items through the bot**,
  and only an Admin can read another player's. Review your role mapping.
- **Two-factor stays off until someone opts in**, even after `CONSOLE_TOTP_ENABLED=1`.
- **Discord two-factor is required for Owner and Admin by default** (set
  `DISCORD_OAUTH_REQUIRE_MFA_TIERS` to `none` to turn the gate off).
- **Saved policy and API key files are copied aside once** (`.original`) before
  the Console first rewrites them; keep them if you may roll back.
- **Admin's default policy is narrower than older wildcard defaults.** If you
  never customised it and your admins relied on updates or restores, grant exactly
  what they need in Access Control.

Before any update: take a database backup, back up `runtime/generated/` if you use
two-factor, and read the [upgrade guide](console/authentication-upgrade-guide.md).
The manual test plan for sign-in is
[authentication QA checklist](console/authentication-qa-checklist.md).

## 15. Glossary

| Term | Meaning |
|---|---|
| **Console** | The web UI and API (`console/api`, `console/web`) that runs as one container and manages the stack. |
| **Battlegroup** | One game server deployment: the game, its database and services. It has a Battlegroup ID. |
| **Tier** | Owner, Admin, Moderator or Player. A role the Console resolves for a person or request. |
| **Owner** | The highest tier: the admin password, or the owner of the Discord home server. |
| **API key** | A named, revocable credential with scopes. It is scoped automation, not a person, and never the Owner. |
| **Policy / Access Control** | The per-tier list of allowed actions. Edited by the Owner. |
| **Crown-jewel action** | An action that can never be granted to a lower tier or a key (credentials, updates, restores, SQL, item grants, economy, addons). |
| **Discord sign-in** | Signing in with a Discord account; the tier comes from the roles held in the home server. |
| **Home server** | The Discord server whose roles decide Console tiers. |
| **Adapter** | The Console's bearer-token Discord API that a bot calls. Disabled by default. |
| **Handoff** | A signed answer from a companion bot that tells the Console a person's tier. When configured, it is authoritative. |
| **Security generation** | A counter on every session; it moves on a restart or a security change and ends older sessions. |
| **Known-browser cookie** | The `asc_device` cookie that picks a sign-in limit bucket. It grants no access. |
| **Reference code** | The short code on a signed-out error page that matches a log and audit row. |
| **System backup** | An encrypted archive of the database, `.env`, generated files and secrets. |
| **Host details** | Addresses, host names, directories, contact addresses and raw command text. Only the Owner sees them. |
| **Scrub** | Replacing host details in output below Owner. |

## 16. Where to go next

- [Operator guide](operator-guide.md): the feature tour and everyday operation.
- [Sign-in upgrade guide](console/authentication-upgrade-guide.md) and
  [two-factor recovery](console/two-factor-recovery.md).
- [Console IAM](console-iam.md) and [API keys](console/api-keys.md).
- [Discord adapter](integrations/discord-integration/README.md) and the
  [adapter contract](integrations/discord-control-bot/api-adapter-contract.md).
- [API reference](console/API-REFERENCE.md).
- [System overview](architecture/SYSTEM-OVERVIEW.md) for engineers.
- [Working with Codex](codex.md) if you maintain this repository with OpenAI Codex.
