# Console sign-in: upgrading an existing install

**Status: Current, with one exception below.** Verified by
upgrading a live install running v1.4.3 in place, with an authenticator
already enrolled from an earlier build. The correction immediately below
has NOT itself been verified against a live upgrade the same way — it
describes the shipped UI structure, but treat it as unverified until someone
actually walks through it end-to-end and updates this banner.

**Correction:** Settings' authentication area was
restructured. Every specific instruction below that says "open **Settings →
Two-Factor Authentication**" as a directly-visible control is still accurate
**only while Discord OAuth is not configured**. Once it is, **Login Password**
and **Two-Factor Authentication** stay exactly the two separate, independently
collapsible sections they already were — nothing merges into a single wrapping
"Password Sign-In" section — but both move below Discord OAuth on the page,
and a note above Login Password says the Console password is now the fallback,
since Discord OAuth is the primary sign-in method. Both stay fully functional and are
still expanded/collapsed the same way as any other section. Discord OAuth itself
also gained three new controls once configured: **Disable Discord Sign In**
(soft, reversible — your application and role settings are kept), **Enable
Discord Sign In** (shown while it is disabled), and a secondary **Remove Discord
Connection** (destructive — deletes the Client Secret and every saved field;
requires typing "forget" to confirm).
Disabling Two-Factor Authentication while Discord OAuth is configured but
doesn't itself require Discord's own two-factor for your role now shows an
extra confirmation step, warning that you'd otherwise be left with no
two-factor authentication anywhere.

This guide is for operators who already run the console and want to know what
changes, what they need to do, and what they will see on screen. Nothing here
happens automatically — updating the console leaves your sign-in exactly as it
is until you deliberately turn the new option on.

## What sign-in options exist

| Option | Status | What it is |
|---|---|---|
| **Password** | Every install has this today | The admin password from `runtime/secrets/admin-web-password.txt` (or `ADMIN_PASSWORD`). |
| **Password + authenticator app** | New in this release, **off by default** | Your password plus a 6-digit code from an authenticator app (Google Authenticator, Authy, 1Password, Bitwarden, etc.), with 10 one-time recovery codes for the day you lose your phone. |
| **Sign In With Discord** | New in this release, **off until configured** | People sign in with their Discord account and get console access from the roles they hold in your Discord server — owner, admin, moderator, or player. No shared password to hand out. |

Passkeys are **not** part of this release. If you have read about them in the
design document (`docs/rfc-console-auth.md`), that is the plan, not something
you can turn on today.

There is one admin account. If several people sign in to your console, they
share the password today and they will share the authenticator too. Read the
"Several people sign in" question at the end before turning this on.

## Before you start (five minutes)

Do these first. The one that bites people is the second.

1. **Install an authenticator app on your phone** if you do not have one.
2. **Decide where the recovery codes will live.** They are shown exactly once.
   A password manager is ideal; a printed sheet in a drawer is fine. Your
   notes app that syncs to the phone you might lose is not.
3. **Confirm you can reach the machine the console runs on** (SSH, or the
   physical box). If you ever lose both your phone and your recovery codes,
   that access is the only way back in — see "If something goes wrong".
4. **Check who else signs in**, and tell them. After you finish, their password
   alone will stop working.
5. **Back up `runtime/generated/`** if you back up anything. Your authenticator
   state will live there.

## Step 1 — update the console (nothing changes yet)

Update your checkout the way you normally do, then rebuild the console:

```bash
dune self-update install latest      # or `git pull` if you track a branch
dune console restart                 # rebuilds the image and restarts it
```

`dune console restart` is the important line. The new sign-in code and the
package it needs only land when the image is rebuilt.

Sign in as usual. **Nothing is different.** The option is off until Step 2.

## Step 2 — make two-factor available

Open `.env` in the repository root and set:

```ini
CONSOLE_TOTP_ENABLED=1
```

If the line is not there, add it (`.env.example` has the full description).
Then:

```bash
dune console restart
```

**Corrected 2026-09-02 (issue #665): this step only makes the feature
available.** It does not turn two-factor on by itself, and your next sign-in
is unaffected — password sign-in keeps working exactly as before until you
opt in yourself in Step 3. (This page previously described the flag as
forcing setup on your very next sign-in; forcing every operator into 2FA with no way to
decline was the wrong default, so enrollment is now something you start
yourself, whenever you're ready.)

## Step 3 — turn it on from Settings, when you're ready

Sign in as usual, then open **Settings → Account Security → Two-Factor
Authentication → Enable 2FA**. Do this when you are sitting in front of the
console with your phone in hand and somewhere to save the codes — not as
part of an unattended session, because of what happens next.

Enter your current login password and click **Enable 2FA**.
A popup opens over Settings. You have **10 minutes**; if it
expires, open the Settings control again to start over.

**Scan the QR code** with your authenticator app. If you cannot scan, the
same secret is printed beneath the QR under *Can't scan? Enter this code
manually:* — type it into the app instead.

**Enter the 6-digit code** the app now shows, to prove the pairing worked.

**Save your recovery codes.** The next screen says *Save your recovery codes*
and shows ten of them. This is the moment from the checklist: they are shown
once, right now, and never again. Each works only once. Store all ten, then
tick the acknowledgement and click **Done**.

You return to Settings and stay signed in with a new verified session.
Other existing password sessions are revoked. **Cancel** before confirmation
returns to Settings without enabling 2FA. Authenticator recovery still requires
signing in again after replacing the lost authenticator.

## Every sign-in from now on

Password, then the current 6-digit code. Codes change every 30 seconds and each
one can be used once, so if a code is rejected, wait for the next one rather
than retyping it. The sign-in page also offers *Lost access to your
authenticator?* for the day you need a recovery code instead.

## Managing it afterwards (Settings)

Two things change on the Settings page once you've enabled two-factor:

- **Login Password** now asks for a current authenticator code as well as your
  current password before it will change the password.
- The **Two-Factor Authentication** section now lets you **Regenerate Recovery
  Codes** — enter your password and a current code, and you get ten fresh
  ones. The old ten stop working the moment the new ones are issued. Do this if
  you have used several, or are not sure where the sheet went.

Your authenticator itself is not changed by either action.

The same section also has a **Disable Two Factor Authentication** control
(password + a current code, same fresh-proof requirement as everything else
here) — see *Turning it off again* below.

## Running behind a reverse proxy or tunnel

Skip this section if the console is reached directly.

The console limits failed sign-in attempts per visitor address. Behind a proxy
or tunnel (nginx, Caddy, Cloudflare Tunnel, …) every visitor arrives from the
proxy's own address, so one person's typos can lock everyone out — including
you. Tell the console the proxy's exact IP address(es) so it uses the real
visitor address instead:

```ini
CONSOLE_TRUSTED_PROXY_IPS=127.0.0.1
```

Comma-separate several. Exact IPs only, no ranges. Leave it unset if there is
no proxy — that is the safe default. The console reads the **last** address the
trusted proxy appends to `X-Forwarded-For` (the real visitor), never the
client-supplied leftmost value, so a visitor cannot spoof the header. Only a
single trusted proxy hop is supported; chained proxies are out of scope.

The HTTPS connection that **Settings** can create (Cloudflare Tunnel, Tailscale
or ngrok) does not give the console a verified visitor address, so
`ADMIN_ALLOWED_IPS` does not work through it: while that list is non-empty, every
request arriving that way is refused, even if the list names `127.0.0.1`.
API-key records show no address for such requests, and their per-address limits
are shared by all visitors. If you need an address allowlist, use your own
reverse proxy as above, or the [encrypted API](encrypted-api.md) container.

### A plain router port forward (no proxy)

With a plain port forward the console sees every visitor, inside your network or
not, from the router's address, and there is no `X-Forwarded-For` header to
trust, so `CONSOLE_TRUSTED_PROXY_IPS` cannot help. Everyone shares one limit
bucket. To keep strangers from locking you out:

- The console marks a browser that has signed in with the admin password with a
  signed cookie (`asc_device`, HttpOnly, SameSite=Strict, sign-in routes only, 30
  days). Sign-in attempts from that browser, or from a browser that holds an admin
  password session, are counted on their own: other people's bad passwords cannot
  block it. The cookie grants nothing and is not a credential; it only chooses
  which limit bucket an attempt is counted in. It is tied to the console's
  security generation: a restart (an update included), an admin password change
  and any other security change retire it, and so does changing the session
  secret. The next password sign-in sets a new one, so after an update the first
  sign-in is counted in the shared bucket again.
- The cookie is only marked `Secure` when the console uses secure cookies
  (`ADMIN_SECURE_COOKIES=1`, which ships off; see below). On a
  plain-HTTP install with secure cookies off it travels over HTTP like the session
  cookie does, so someone who can read that traffic could copy it. It grants no
  access, only its own eight failures per 15 minutes (see below).
- Everyone else stays in the shared bucket: 8 failed attempts per address and 32 in
  total per 15 minutes, as before, so guessing stays bounded. A browser that has
  never signed in (a new phone) can still be blocked by a stranger's failures for up
  to 15 minutes; sign in with Discord, which has its own limit, wait, or put a proxy
  in front.
- A known browser is limited to 8 failures per 15 minutes itself, so a stolen cookie
  does not allow more guesses than an address does.
- Discord sign-in is never blocked by password failures and a Discord session does
  not change the password limit.

The best fix is still a reverse proxy in front of the console with its address in
`CONSOLE_TRUSTED_PROXY_IPS`, so each visitor has an address of their own.

## Discord sign-in requires HTTPS

Discord OAuth carries a one-time state cookie across the cross-site redirect
back from Discord. That cookie is `SameSite=None; Secure`, which browsers only
store over **HTTPS** — so the console must be reached through an HTTPS-terminating
front end (a reverse proxy or tunnel such as nginx, Caddy, or Cloudflare Tunnel)
for Discord sign-in to work. Over plain HTTP the cookie is dropped and every
Discord sign-in fails (the visitor sees "Sign In Could Not Be Completed" with a
reference code, and the audit row names the reason, `missing_pending_cookie`). This is independent of
`ADMIN_SECURE_COOKIES`, which governs the console's *own* session cookie and
ships **off** (`docker-compose.web.yml` passes `ADMIN_SECURE_COOKIES=0` unless
you set it). Once the console is behind HTTPS, set `ADMIN_SECURE_COOKIES=1` in
`.env` so the session cookie is `Secure` as well; Discord's state cookie is
`Secure` regardless of that toggle. If you run several consoles, give each its own
Discord application (or rotate the secret per host) rather than copying one
production Client Secret onto a lower-trust host.

**Setting up HTTPS (a real pointer, not just tool names).** The least-effort
options for this project — the same ones the
[API keys doc's Transport section](api-keys.md) recommends — are:

- **A reverse proxy with automatic TLS.** Caddy is the least work; a whole
  Caddyfile can be two lines:
  ```
  console.example.org {
      reverse_proxy 127.0.0.1:8088
  }
  ```
  Then set `DISCORD_OAUTH_REDIRECT_URI=https://console.example.org/api/auth/discord/callback`
  and register that exact `https://` URL on the Discord app. See also *Running
  behind a reverse proxy or tunnel* above for the `CONSOLE_TRUSTED_PROXY_IPS`
  setting you will also want.
- **A tunnel** — Cloudflare Tunnel (what this project's own live deployment
  uses) terminates TLS for you and needs no open inbound port.
- **A private network** — WireGuard or Tailscale — encrypts at the network
  layer; combine with a local TLS terminator if the browser still needs
  `https://`.

## Turning it off again

Two different things can be turned off, and they're not the same:

- **Just for yourself, keeping the feature available:** Settings → Two-Factor
  Authentication → **Disable Two Factor Authentication** (password + a
  current code). Sign-in goes back to password only immediately. This
  deletes your authenticator pairing and recovery codes outright — if you
  turn it back on later, you set up again from scratch, same as the first
  time.
- **Making the feature unavailable to everyone on this install:** set
  `CONSOLE_TOTP_ENABLED=0` (or remove the line) and run `dune console
  restart`. Sign-in goes back to password only. Unlike the Settings control
  above, this does **not** delete anything — your authenticator state is
  kept, so if you flip the flag back on later you do **not** set up again,
  and the Settings control just shows you as already enrolled.

## Going back to an earlier release

This section was checked against release **v1.4.70**. Other earlier releases
were not checked.

**On a release without two-factor support, such as v1.4.70, the owner signs in
with the password alone until the newer release is installed again.** Restrict
network access to the console (firewall, VPN or SSH tunnel) before you go back,
and keep it restricted for that whole time.

Leave `CONSOLE_TOTP_ENABLED` in `.env` and the `console-second-factor.json`
files in `runtime/generated/` where they are. With both still in place, the newer
release asks for a code again once you reinstall it.

### Putting the earlier policy and API key files back

The newer console copies each of these files aside before it first changes it:

| Copy | Made before |
|---|---|
| `runtime/generated/iam-policies.json.original` | the first rewrite of an existing `iam-policies.json`, either at startup or by a save in Access Control |
| `runtime/secrets/api-keys.json.original` | the first save of `api-keys.json` that leaves out a permission or key record the file held |

A copy is readable by its owner only, is made once and is never replaced. The
console log says where it is when it is made. A system backup includes it, as it
includes the file itself; the update's own backup in
`runtime/backups/self-update/` includes neither.

After installing the earlier release, run these from the install directory as the
user who owns the install, leaving out the line for any file you are not
restoring:

```bash
docker stop redblink-dune-docker-console
cp runtime/generated/iam-policies.json.original runtime/generated/iam-policies.json
cp runtime/secrets/api-keys.json.original runtime/secrets/api-keys.json
dune console reload
```

- **Policy file.** Restoring it drops any Access Control changes made since, and
  gives each tier what that file grants on the earlier release. Without
  restoring, v1.4.70 loads a policy saved by the newer release but refuses to
  save it while it names actions v1.4.70 does not have.
- **No policy file before the update.** If
  `runtime/generated/iam-policies.json.no-original` exists, the newer console
  created the policy file. Do not copy anything; remove `iam-policies.json` and
  reload to use the earlier release's built-in policy.
- **No copy and no marker.** The newer console did not rewrite the policy file.
  Leave it as it is.
- **API keys.** The copy replaces the whole key list: keys revoked since it was
  made work again, and keys created since stop working. If you have revoked a key
  since, do not restore the file; create new keys for the affected integrations
  instead. Permissions removed by the newer console stay removed unless you
  restore the copy.

Because a copy is never replaced, move it somewhere else before updating again if
you want the next update to take a fresh one. For the policy file, also delete
`iam-policies.json.no-original` if it exists.

## If something goes wrong

**I lost my phone but I have my recovery codes.** On the sign-in page, click
*Lost access to your authenticator?*, enter your password and one recovery
code. You will be taken straight back to the setup screen to pair a new phone
and receive ten new codes. The old authenticator and the remaining old codes
are replaced **when you finish that setup**; while it is unfinished they are
refused for up to 10 minutes. If you are interrupted, sign in again with the
same recovery code within those 10 minutes; after that the old authenticator
and your other codes work again. This is the normal path and needs nothing from
the server.

**I still have my phone but lost the codes.** Sign in normally and use
*Regenerate Recovery Codes* in Settings.

**I lost both.** There is no way back in from the sign-in page, on purpose — a
second factor that could be reset from the sign-in page would not be one. You
need access to the machine: follow *Case 3* in
[two-factor-recovery.md](two-factor-recovery.md). It is a two-minute
procedure, and your password is not affected.

**I set the flag and nothing happened.** That's expected now — Step 2 only
makes the feature available; it doesn't turn it on by itself. Password
sign-in keeps working with no code and no setup screen until you go to
Settings → Two-Factor Authentication and enable it yourself (Step 3). If the
Settings section isn't there at all, that's the real problem: confirm you ran
`dune console restart` *after* editing `.env`, then check with
`docker inspect redblink-dune-docker-console --format '{{.Config.Env}}' | tr ' ' '\n' | grep CONSOLE_TOTP`.
If it prints nothing, the compose file in your checkout predates this feature —
update it.

**Sign-in says it is not available and the console needs to be upgraded to
a newer version.** The sign-in message gives no file name and ends with a
reference code. The same code is in the console log and the audit log with the
full text: the two-factor state was written by a newer console, so you have
rolled the console back to an older version than the one that last ran. Your
state is fine; **do not delete it**. Update the console forward again and sign
in normally. (The Owner's Settings page lists the same fault once signed in.)

**Sign-in says it is not available right now, with a reference code.** Find the
code in the console log or the audit log (`auth.login` row, `ref` field): the
text under it says whether the two-factor state is unreadable or could not be
saved. If it is unreadable, the state file itself is damaged. Restore `runtime/generated/console-second-factor.json` from a backup,
or — if you have no backup — remove it and enable two-factor again from
Settings, exactly as in Step 3.

**My recovery codes were rejected and the message mentions a restored backup.**
The console noticed its state file is older than one it has seen before
(usually a restored backup) and retired every recovery code rather than risk
honouring one that had already been spent. Sign in with your authenticator
app, then regenerate the codes from Settings.

## Backups

Two files hold everything, both in `runtime/generated/` and both already
ignored by git:

```
console-second-factor.json             your authenticator + recovery codes (hashed)
console-second-factor.json.watermark   a small integrity marker
```

Back them up together and restore them together. If you restore only the first
from an old backup, expect the "restored backup" message above the first time
you use a recovery code — that is the marker doing its job.

## Sign in with Discord (role-based access)

Everything above is about the one shared admin account. Discord sign-in is
different: each person signs in as themselves, and what they can do in the
console comes from the roles they hold in your Discord server. Turning it on
does **not** change password sign-in — it adds a second button.

### What you need first

- A Discord server (the "home server") where your admins and players are members.
  **Its owner will be the console owner — automatically.** Discord has exactly
  one owner per server, and the console takes that as the truth; there is no
  owner setting anywhere.
- **A Discord application of your own.** Every console needs its own — you
  cannot share one across installs (the callback URL is tied to your host and
  the client secret must stay private to your server). It takes about five
  minutes; see **Create your Discord application** immediately below.
- Role IDs from your server, for the access levels below. Turn on Developer
  Mode in Discord (User Settings → Advanced), then right-click a role → **Copy
  Role ID**.

  | Console tier | What it can do (default policy) | Comes from |
  |---|---|---|
  | Owner | **everything** — the only tier that can change Settings, rotate credentials (the Funcom token, passwords), change the server IP, apply updates, restore backups, install addons, run write SQL, or set the economy | the server's owner — automatic |
  | Admin | **operate and moderate** — start/stop/restart the server and its map shards, kick/ban/teleport players, broadcast, take backups, and read everything (including the database table browser; the SQL console is Owner only) — but **cannot** change any config, apply updates, restore backups, install addons, run destructive SQL, or touch the economy | the role you map as Admin (required) |
  | Moderator | read the live game world (server, players, guilds, bases, storage, blueprints, vehicles, exchange, landsraad, sietches, deep desert, live map, logs) and moderate individuals — kick, ban, teleport, broadcast, map chat; no database, backups, updates, addons or settings, no config, no economy | the role you map as Moderator |
  | Player | read-only and **own data only**: Home health, their own character, their guild and its roster, the bases, vehicles and storage they own (not ones they co-own or share), and nothing else (no Live Map). Never another player's information. Everything else (exchange, landsraad, settings, diagnostics, details and exports) is refused. If you saved a custom player policy, add `bases:read`, `vehicles:read` and `storage:read` to it for those pages to work; the route restrictions apply whatever the policy says | the role you map as Player |

  A person holding several mapped roles gets the **highest** one. One role can
  be mapped to only one level — the console refuses anything else. These
  defaults are deliberately strict (anything that could break or compromise the
  server is owner-only); an owner can loosen any tier under **Access Control**
  (see below).

### Create your Discord application (one-time)

Every console needs its **own** Discord application. It is a five-minute,
one-time job in the Discord Developer Portal — no bot, no permissions, nothing
invited to your server:

1. Go to the **[Discord Developer Portal](https://discord.com/developers/applications)**
   and click **New Application**.
2. **Name it for your console or server** — for example your server's name, or
   "Dune Docker Console". This name (and the icon in the next step) is **exactly
   what everyone sees on the sign-in screen** — "*&lt;name&gt;* wants to access
   your account". **Do not reuse your bot's application**, or signing in looks
   like logging into the bot (the bot's name and icon).
3. Under **General Information**, upload an **App Icon** — it also shows on the
   sign-in screen.
4. Open the **OAuth2** tab. Copy the **Client ID** (this one is public). Under
   **Client Secret**, click **Reset Secret** and copy the value — Discord shows
   it only once, so keep it safe for the next section.
5. Still on **OAuth2**, under **Redirects**, click **Add Redirect** and paste
   your console's callback URL **exactly**:

   ```
   https://<your-console-host>/api/auth/discord/callback
   ```

   (The console's setup screen shows you this exact URL with a copy button.)
   Click **Save Changes**.
6. Done. You do not add a bot, choose scopes, or invite anything — the console
   asks Discord for the `identify`, `guilds`, and `guilds.members.read` scopes
   automatically at sign-in.

You now have the three values the next section needs: the **Client ID**, the
**Client Secret**, and the **redirect URL** (which must match what you just
registered). Keep in mind:

- **HTTPS is required** for Discord sign-in — see *Discord sign-in requires
  HTTPS* above. The redirect URL must be `https://`, reached through a reverse
  proxy or tunnel; plain HTTP will not work.
- **One application serves everyone who signs in to this console** — all your
  admins, moderators, and players go through it; there is no per-person setup
  and no user limit, and the app does not need Discord "verification" for
  sign-in.
- **Rotating the secret later** is easy (Developer Portal → Reset Secret, then
  update the console and restart) — see *Rotating the Discord client secret*
  below.

### Turning it on — the guided setup

**First, the one-time deployment step** (skip if the application is already in
`.env`): on the host, set these three in `.env` and run `dune console restart`:

```ini
DISCORD_OAUTH_CLIENT_ID=<the application's Client ID>
DISCORD_OAUTH_CLIENT_SECRET=<its Client Secret>   # or put it in runtime/secrets/discord-oauth-client-secret.txt (chmod 600)
DISCORD_OAUTH_REDIRECT_URI=https://<your-console-host>/api/auth/discord/callback
```

**Pick one, not both.** `DISCORD_OAUTH_CLIENT_SECRET` in `.env` always takes
precedence over the file — if you set the env var, Settings' rotate and
"Forget this configuration entirely" both refuse with an actionable error
instead of silently touching a file that would never be authoritative
anyway. If you want to manage the secret from Settings, leave the env var
unset and use the file (Settings writes it for you on first save).

The setup screen shows you the exact redirect URI to register (with a copy
button) if you have not done it yet. The first-run sign-in flow never asks for
the client ID or secret — the application is deployment config. (Once set up,
**Settings → Security → Discord** does expose the application credentials (Client ID and Client Secret) under **Edit App**,
for rotation; see below.)

**Rotating the Discord client secret.** If the secret ever leaks (in `.env`, a
screenshot, a paste), reset it in the Discord Developer Portal, then put the new
value on the console — either replace `runtime/secrets/discord-oauth-client-secret.txt`
(mode 0600) on the host, or paste it into **Settings → Security → Discord → Edit App → Client
Secret**. **A restart is required**: the console reads the secret only at
startup, so run `dune console restart` (or the in-app restart) after replacing
it, or token exchanges keep using the old secret and you will believe the
rotation took effect when it has not.

**Then, the guided part** (the console owner, in a browser):

1. Sign in with the admin password, then open **Settings → Security → Discord**.
   Only the authenticated console owner can connect Discord. Setup is managed
   here, rather than on the sign-in page.
2. Click **Continue with Discord**. Discord asks you to authorize the
   application; nothing is signed in yet. You come back with everything Discord
   can tell the console already filled in: who you are and the server you own —
   that server makes you the console **Owner**.
3. Your server is chosen for you (only servers you own are offered; if you own
   more than one, pick it).
4. Type the role IDs — Admin (required), Moderator (optional) and Player
   (recommended). Leave
   **Require Discord 2FA For Owners And Admins** ticked unless you have a
   reason not to. **This means their Discord *account* must have two-factor
   enabled — it reuses Discord's own 2FA, not the console's.** It is a *gate*,
   not a prompt: it does **not** add a separate code the console asks for (that
   is Tier 3, the password + console-TOTP option, a different mechanism). An
   Owner or Admin whose Discord account has 2FA turned off is refused sign-in,
   with a message naming the Discord setting to fix.
5. Tick **I know this console's admin password**, then click **Enable Discord
   Sign In**. No password again — you already proved you are the owner when you
   started.
6. On the "done" screen, click **Restart Console** — the console
   rebuilds and restarts itself, then reloads you into the new sign-in page.
   (Prefer to do it by hand? Run `dune console restart` on the host instead.)

Once Discord is on, the sign-in page leads with **Sign In With Discord**, with
**Use a Different Discord Account** beneath it, and the admin password moves to a
secondary **Use Console Password** button (**Hide Password Form** once the
password fields are open) — your break-glass path if Discord is ever unavailable, so keep
the password (and, ideally, the authenticator from earlier in this guide).
Signing in with Discord never asks for the console password; the two are
independent methods, not a password-plus-Discord combination.

You can change the role mapping or the two-factor option later under
**Settings → Security → Discord**, or run the guided setup again from there.

### Managing access afterwards

- **Settings → Security → Discord** — change which Discord role maps to Admin,
  Moderator or Player, or the two-factor requirement, after setup. (There is no
  owner field: the owner is always the Discord server's owner.) Changes take a
  `dune console restart` to load.
- **Access Control** (sidebar, owner only) — edit what each tier is actually
  allowed to do. The defaults are deliberately **strict**: Admin can operate and
  moderate but cannot change config, apply updates, install addons, restore
  backups, run destructive SQL, or touch the economy — anything that could
  compromise or break the deployment is owner-only, and any capability added in
  a future update defaults to owner-only until you grant it. Most operators
  never need to change this. When you *do* want to loosen a tier for how you run
  your server — say, let your Admins apply game updates or export the database —
  this is where you grant it, per tier, per action. It is hidden from everyone
  below owner, because deciding who-can-do-what is an owner's job, not an
  admin's.

### What people will see

The first time, Discord asks them to authorize the application — it needs to
read who they are, the servers they're in, and their roles in your server
(nothing else, and it cannot post as them). Then they land in the console with the tier their roles give
them. Tabs they may not use are hidden; the server refuses them regardless.

If they are refused, the page tells them why in plain words: not a member of
the server, no mapped role, or — with the 2FA option on — their Discord account
has no two-factor enabled (and names the Discord setting to fix it).

### Things to know

- **Password sign-in stays available** and is always the owner — it is the
  break-glass path. Keep it (and, ideally, the authenticator from earlier in
  this guide).
- **Owner is whoever owns the Discord server.** Transfer server ownership in
  Discord and the console owner changes with it at the next live re-check, within
  about 30 seconds for someone already signed in (see *How long a Discord sign-in
  lasts*), or at their next sign-in. There
  is no console-side override in the settings screen (an advanced `.env` key
  exists for additional owners, documented in `.env.example`).
- **Changing someone's Discord role takes effect within about 30 seconds, not
  at their next sign-in.** The console re-checks every signed-in Discord user
  live (`DISCORD_SESSION_REVALIDATE_SECONDS`, default 30). A person you demote to a
  lower role is demoted in their open session at the next check. An owner or admin
  whose role you remove is signed out at the first check that says so, and a
  moderator or player at the second check in a row. Before any change they try to
  make, the console asks Discord again, so a removed admin cannot act in the gap.
  If Discord cannot be reached, a session is kept for up to 5 minutes and then
  ended (see *How long a Discord sign-in lasts*). A restart ends every session,
  password and Discord alike, because the security generation moves on at every
  start.
- **Upgrading from an earlier build that already had Discord sign-in:** your
  existing owner list and bootstrap setting keep working unchanged. Because
  the console now reads roles, Discord asks each person to authorize the
  application once more.
- **Discord 2FA is required for Owner and Admin by default.** If
  `DISCORD_OAUTH_REQUIRE_MFA_TIERS` is unset or empty, an Owner or Admin whose
  Discord account has no 2FA is refused Discord sign-in after updating. Enable
  2FA on that Discord account, or set the value to `none` and run
  `dune console restart`. Password sign-in is not affected.
- **Running a companion bot with a signed tier handoff?** The bot stays the
  single source of truth; the role fields are ignored while the handoff is
  configured. Whoever holds the handoff secret or runs that bot can grant any
  tier, Owner included, so keep both as private as the admin password and keep
  the Discord 2FA requirement on. Use an `https` bot URL unless the bot is
  reached over loopback or a private network you control.
- **Saved a Player policy earlier?** It keeps what it grants after the update.
  Player sessions are also limited to a fixed list of console routes
  (`console/api/src/playerScope.js`), whatever the policy allows.
- **Using API keys in scripts or bots? Some calls are now refused.** No key,
  whatever its scope, reaches an owner-only action. That includes giving,
  editing or removing player items, player currency and progression changes,
  giving, filling or adding items in storage and base containers, running a
  care package cycle, care package grants and settings, exchange market
  writes, and restoring, importing or deleting database backups. Check your
  integrations before updating; see [API keys](api-keys.md).
- **Owner-only actions can no longer be given to a lower tier.** These include
  `settings:*`, `storage:mutate`, `bases:give-item`, `bases:fill-item`,
  `bases:add-item`, `carepackage:scan`, `database:query` (the SQL console) and
  `addons:bridge`. A saved policy that grants any of them to Admin, Moderator or
  Player, by name or through a wildcard, gets an explicit Deny for just those
  actions at startup, with a line in the console log. The rest of the tier stays
  as you wrote it, and saving such a grant is refused. The file as it was is kept
  beside it (see *Going back to an earlier release*).
- **A saved policy file that does not pass validation** (for example an action
  written with capital letters) is applied only as far as it can be read. Each
  lower tier keeps only what its own entry grants: an unreadable Allow entry is
  ignored, and a tier with an unreadable document or Deny gets nothing. Owner
  uses the built-in owner policy. The console log names what was left out, and
  the file is unchanged until you save Access Control.
- **Upgrading a *hand-authored* IAM policy?** Player moderation was split into
  its own permissions: `players:moderate` (kick/ban) and `players:teleport`
  are now separate from `players:mutate` (give-item / add-currency /
  reset-progression), so a moderator can police a griefer without touching the
  economy. The default Admin and Moderator policies already grant both, so a
  normal upgrade needs no action. **But if you wrote a custom policy that
  granted `players:mutate` to a tier expecting it to cover kick/ban/teleport,
  add `players:moderate` and `players:teleport` to that tier after
  upgrading** — otherwise that tier keeps the economy actions but loses
  kick/ban/teleport. Open **Access Control** (sidebar, owner only), pick the
  tier, and tick those two (or add them to the tier's `Allow` in the JSON
  tab).
- **Never customized the Admin policy? Its *default* just got much narrower.**
  Before this release, Admin's shipped default granted broad namespace
  wildcards — `server:*`, `backups:*`, `updates:*`, `players:*`, `guilds:*`,
  `bases:*`, `storage:*`, `blueprints:*`, `vehicles:*`, `exchange:*`, `maps:*`,
  `sietches:*`, `deepdesert:*`, `admin:*`, `landsraad:*`, `addons:*`,
  `carepackage:*`, `setup:*`, `logs:*`. As of this release the shipped Admin
  default is deliberately narrowed to an explicit allow list (day-to-day
  server operation and moderation) plus a Deny block on economy/credential/
  destructive actions — see `console/api/src/policy.js`'s `DEFAULT_POLICIES`
  comment for the exact reasoning. **If you never opened Access Control and
  never saved a custom policy, this narrowing applies to you on upgrade**: any
  admin-tier account (session or role-mapped) loses namespace-wide access to
  everything not on the new explicit list — most notably `updates:*`
  (deploying updates from the console), `backups:restore`/`backups:import`
  (data-loss-risk restore/import operations were always owner-only in
  practice, but are now also *unreachable*, not just discouraged, for admin),
  and the economy-write actions (`carepackage:grant`, `carepackage:write-config`,
  `exchange:market`, `exchange:market-write`) — `carepackage:read` itself is
  still granted, same as every other namespace's read-only visibility. If
  your admin accounts need any of these, open **Access Control** (sidebar,
  owner only), pick **admin**, and add back exactly what you need — do not
  restore the old wildcard grants wholesale, since several of the actions
  they covered are now intentionally owner-only "crown jewels" the Deny block
  keeps unreachable by design.
- **Deny-side consequence of the `players:mutate` split above:** if you wrote
  a custom policy with an explicit `Deny` on `players:mutate` specifically to
  block kick/ban/teleport for some tier, that Deny no longer covers them after
  this upgrade — it now only blocks the economy actions (give-item /
  add-currency / reset-progression) `players:mutate` still means. A tier that
  relied on that Deny to block moderation actions gains the ability to
  kick/ban/teleport unless you also add an explicit `Deny` on
  `players:moderate` and `players:teleport` to that tier.

### How long a Discord sign-in lasts, and what happens when someone loses a role

Roles are read from Discord once, when a person signs in. To make sure a removed
role (or someone who left or was banned from your Discord server) cannot keep
using the console, every Discord sign-in also has a **maximum age of 60 minutes
that activity does not extend**. When it ends the person is sent back to sign in;
for someone already signed in to Discord that is a quick redirect, and the roles
are read again, so a change takes effect at the next sign-in at the latest.

* Change it with `DISCORD_SESSION_MAX_AGE_MINUTES` in `.env` (default `60`,
  minimum `5`, `0` turns the cap off so a session lasts until it has been idle for
  12 hours).
* The console password sign-in is not affected.
* The first start after updating signs existing Discord users out once, so they
  pick up the cap.
* The cap is a backstop; live re-checking (below) refuses a removed member's
  next change at once and ends their session within a minute, or within
  5 minutes if Discord is unreachable.

**Live re-check.** While someone is signed in, the console also asks Discord
every 30 seconds whether they still hold a console role. If they moved to a
lower role they are demoted straight away. If a role was removed, or they left
or were banned from your server, an owner or admin session ends at the next
check; a moderator or player session at the second check in a row, so one
Discord hiccup cannot sign them out.

**Before every change.** Whenever a Discord-signed-in person changes anything
(a backup, a restore, an item grant, a restart, a setting), the console asks
Discord again first, unless it confirmed their role in the last 5 seconds. If
the role is gone the change is refused and they are signed out at once, so a
removed admin cannot act in the time before the next check. If Discord cannot
answer at that moment (it is rate limiting the console, or it is unreachable) the
change still goes through when Discord confirmed their role within the last 60
seconds and has not denied it since; a rate limit's retry-after is honoured, so the
console does not ask again until it has passed. Past those 60 seconds the change is
refused with "could not confirm your Discord roles" (the audit row says why); they
can try again, or sign in with the console password. A role Discord says is gone is
never covered by this: that change is refused and they are signed out.
Viewing pages is not held up by this. A few read-only actions that the console sends as a change request (a database query, the update checks) are confirmed the same way. A change that could not be confirmed is not retried against Discord for a few seconds. Two limits to know: a change that arrives while the console is already asking Discord about that same person (a periodic check in flight) shares that answer, so a role removed a moment after that question was sent is only noticed by the next change, one round trip later (a few seconds at most); and if the bot that answers role questions (the signed hand-off) returns a fault rather than a clear "no" (a rotated secret, a clock that is off, a bad answer), the console treats it as "could not confirm": a change is refused once Discord's last confirmation is older than 60 seconds, reading pages carries on, and the session ends after 5 minutes without a good answer.

* Change the interval with `DISCORD_SESSION_REVALIDATE_SECONDS` in `.env`
  (default `30`, minimum `5`). Live re-checking cannot be turned off: `0` or
  an invalid value keeps the default.
* The console keeps each person's Discord access token in memory only. It is
  never written to disk, so a console restart signs Discord users out once
  (they sign in again with a quick redirect).
* If Discord cannot be reached, signed-in users keep working for up to
  5 minutes, then are signed out. Console-password sign-ins are not affected.

## What a restart and a security change do to signed-in sessions

Every session carries a security generation number. The console moves it on, and a session from an older generation is refused and sent to the sign-in page, in two cases:

- **Every start of the console.** A restart, an update (self-update included, since it restarts the console) or a rebuild ends all sessions, password and Discord alike. Sign in again afterwards. The audit log says why (`auth.sessions.ended`, reason `restart`, or `security_config_changed` when the settings below differed from the previous start, `first_start` for a new install).
- **A security change made while the console runs.** Changing the admin password, enabling, replacing or disabling two-factor, and saving, disabling, re-enabling or forgetting Discord sign-in end every other session. The session that made the change stays signed in, but under a new session id and cookie: a copy of its old cookie stops working (an admin password change signs everyone out, the acting session included). The change is applied before the setting is saved, so if saving fails everyone, the acting session too, is signed out.

The settings that count as security settings are the admin password, the session secret, the second-factor flag, and the Discord client id, client secret, redirect address, server, role mapping, second-factor requirement, owner allowlist and bot handoff. Editing any of them in `.env` on the host takes effect at the next start, which ends every session as above.

The configuration fingerprint only decides which reason the audit row shows; the generation moves on every start regardless. The generation is kept in `runtime/generated/console-security-generation.json`. Deleting it is harmless: the next start still ends every session.

## Questions operators ask

**Several people sign in to my console. Do they each get their own
authenticator?** For the password account, no: one account, one authenticator,
one set of recovery codes. For per-person access, use *Sign In With Discord*
above — each person is themselves, and their Discord account's own 2FA can be
required.

**My password is set with `ADMIN_PASSWORD` in `.env`, not the file.** Password
+ authenticator works exactly the same. The only difference is one you already
have: the *Login Password* section in Settings cannot change an
environment-managed password, with or without this feature.

**I run with `ADMIN_AUTH_DISABLED=1`.** Then there is no password check, and
there is no authenticator check either — that setting bypasses sign-in
entirely and is meant for a console that is not reachable from anywhere
untrusted. Turning this feature on does not change that.

**Does this affect players or the game server?** No. It only changes how you
sign in to the web console. The game servers are separate containers and are
not restarted by any step here.

**Can I use a hardware key / passkey instead of a phone app?** Not in this
release. Any app that does standard time-based codes (TOTP) works, and most
password managers can act as one. (If your Discord account uses a security
key for 2FA, that already satisfies the Discord 2FA requirement above.)

## See also

- [two-factor-recovery.md](two-factor-recovery.md) — the lockout cases in
  detail, including the host-side reset.
- [API-REFERENCE.md](API-REFERENCE.md) — the endpoints behind all of this.
- `.env.example` — the full description of `CONSOLE_TOTP_ENABLED` and
  `CONSOLE_TRUSTED_PROXY_IPS`.
