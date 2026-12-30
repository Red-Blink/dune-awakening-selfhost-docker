# Webhook Notifications

**Status:** Current | **Last Updated:** December 2026

> Deutsche Fassung: [README_de.md](README_de.md)

The Console can post a message to Discord, or to any HTTPS endpoint, when:

| Event | When it is sent |
|---|---|
| **Server restart** | A restart finished, whether it started manually in the Console or automatically: scheduled restart, restart after a game update, stalled-server recovery, CLI or script. Failed restarts are reported too. |
| **Map started / Map stopped** | A dynamic map instance (Landsraad, dungeon, story, Deep Desert, social hub …) was started, failed to start, or was stopped, usually by the autoscaler. Off by default. |
| **Game update available** | The Steam update check finds a newer Dune: Awakening server build than the installed one. |
| **Console update available** | A newer Dune Docker release is published on GitHub. |
| **Daily report** | Once a day at the time you choose: map starts, restarts, failures and the most started maps of the last 24 hours. Off by default. |

Webhooks are configured in **Settings → Notifications**. No `.env` change and no restart are needed.

## Quick Start with Discord

1. In Discord, open **Server Settings → Integrations → Webhooks → New Webhook**.
2. Pick the channel for the messages, then click **Copy Webhook URL**.
3. In the Console, open **Settings → Notifications** and click **Add Webhook**.
4. Keep the type **Discord** and paste the URL into **Webhook URL**.
5. Under **Events**, switch on what you want and narrow it down with the filters, then click **Save Webhooks**.
6. Click **Send Test**. A "Webhook test" message appears in the channel.

You can add up to 5 webhooks, for example one channel for restarts and another for updates.

### Discord details

- **Mention role (ID, optional):** the Console can ping a Discord role. Copy the role's ID in Discord (**Server Settings → Roles**, right-click the role, **Copy Role ID**; Developer Mode must be on) and choose **On failures** (failed restarts and maps that failed to start) or **Always**. Only that role is pinged; `@everyone` and `@here` in a map name or reason never ping. With **Never** (the default) nothing pings. Otherwise a test message always pings the role, so you can check it.
- Messages are Discord cards ("Components V2") with a colored accent bar: green for a successful restart, red for a failure, gold for updates and running restarts, teal for running maps, gray for stopped ones. Restarts of the battlegroup, updates and the daily report have a banner; maps show their own picture, and the logo if there is none. Times are shown in each reader's own language and time zone, for example "2 minutes ago". The sender name is "Dune Docker" with the logo as avatar. Discord loads all pictures from the public GitHub repository.
- **Maps share one message.** Maps that start within ten minutes of each other are added to the same message, up to six. When one of them stops, the message that announced it is updated instead of sending a new one. Stops of maps that no message announced are sent on their own. A map that fails to start always gets its own message.
- **A battlegroup restart is one message** that is updated from phase to phase (stopping, services, maps, finishing) and then shows the result. The Console checks every 15 seconds, so very short phases can be skipped. Webhooks with **Only failed restarts** get no progress message.
- **Discord does not notify about updated messages.** That is why a failed restart is also sent as a new message, which can mention the role. If someone deletes a message in Discord, the next event starts a new one.
- **Forum and media channels** need a thread: append `?thread_id=<thread id>` to the webhook URL. Without it, Discord rejects the message (HTTP 400), and the Console shows the error under the webhook.
- The Console sends with `wait=true`, so Discord confirms that the message was actually saved. A message Discord refuses shows up as an error instead of "delivered".
- **Console update** messages have a **View release** button that opens the release on GitHub. It is a Discord link button. Update messages show the version change, for example `v1.4.69 ➜ v1.4.70`.
- The card layout and the button need the `with_components=true` parameter, which the Console adds itself. Webhooks created in a channel can send these cards and link buttons, but no interactive buttons.

## Settings

| Field | Meaning |
|---|---|
| **Name** | Your label for the webhook, shown in the Console and in log lines. |
| **Type** | **Discord** sends a Discord card (see [Discord details](#discord-details)). **Generic JSON** sends the JSON body described below. |
| **Webhook URL** | Use HTTPS. For Discord, use the host `discord.com` with the path `/api/webhooks/{id}/{token}`. Versioned paths such as `/api/v10/` are also accepted. After saving, the URL is never shown again. Leave the field empty to keep the saved URL, or type a new one to replace it. |
| **Signing secret (optional)** | Generic JSON only. Signs every message so the receiver can verify it; see [Verifying Messages](#verifying-messages-signing-secret). Never shown again after saving. |
| **Enabled** | Turn the webhook off without deleting it. |
| **Server restarts** | **Server restart** switches the event on. **Scope**: Battlegroup, Maps (single maps and Sietches) and/or Services (default: Battlegroup only). **Trigger**: Manual (Console, CLI) and/or Automatic (schedule, game update, recovery). **Only failed restarts** sends nothing for successful ones. |
| **Map instances** | **Map started** and **Map stopped** switch the events on (off by default). **Map types**: which kinds of maps (see [Map instances](#map-instances)). **Trigger**: Manual and/or Automatic (autoscaler, Always On, Deep Desert). |
| **Updates** | **Game update available** and **Console update available**. |
| **Daily Report** | **Daily Report** switches the event on. **Time** and **Timezone**: when it is sent. It starts in your browser's timezone, and it follows daylight saving time. |
| **Mention role** / **Mention the role** | Discord only, see [Discord details](#discord-details). |
| **Update check interval (minutes)** | How often the Console checks for game and Console updates for webhooks (30 to 1440, default 60). |

Below each webhook, the Console shows whether the last message was delivered and, if not, the HTTP status or error. This status is kept in memory and resets when the Console restarts.

## How Messages Are Triggered

### Server restarts

Every restart is already written to the restart journal (`runtime/generated/restart-history.jsonl`, also shown as Restart History in the Console). The Console reads new entries every 15 seconds and sends one message per entry. This covers restarts started from the Console, by the restart schedule, by a game update, by automatic recovery and from the command line.

The **Trigger** field of each message tells you what started the restart:

| Trigger | Origin |
|---|---|
| Manual (Console) | Started by an admin in the Console. |
| Automatic (scheduled restart) | The restart schedule. |
| Game update | The restart that applies a game update, whether started in the Console, from the CLI or by automatic updates. |
| Automatic (recovery) | Automatic recovery of stalled game servers. |
| Runtime (CLI or script) | A Game Farm restart run from the command line or a script. |

Notes:

- When webhooks are set up for the first time, older journal entries are **not** sent. Only restarts that finish from then on are announced.
- If the Console itself is down while a restart finishes (for example, during a Console update), the message is sent when the Console is back. New restarts are saved to the webhook's queue before anything is sent, so a Console stop in the middle of sending loses nothing; at worst, the one message that was in flight is sent twice.
- Every message goes to the webhook as it is configured at that moment. If you disable or remove a webhook, or stop its restart messages, while messages are still being sent, the remaining ones are not sent.
- Each webhook gets its messages in the order the restarts finished.
- If a message cannot be delivered because of a **temporary** problem (no answer, timeout, HTTP `408`, `429` or `5xx`), it waits in a queue for that webhook and is retried once a minute, still in order, until it goes through. Up to 20 messages are kept per webhook; beyond that the oldest are dropped. The queue is discarded when the webhook is disabled, removed or no longer subscribed to restarts, and when you change its URL or type: queued messages were meant for the old destination and are not redirected.
- Any **other** answer, such as `400`, `401`, `403` or `404` (for example, the Discord webhook was deleted), will not fix itself. That message is dropped, the error is shown under the webhook and logged, and later restarts are sent normally.

### Map instances

Dynamic map instances (Landsraad activities, dungeons, story instances, Deep Desert, social hubs and more) are started and stopped on demand, mostly by the autoscaler. Every start, failed start and stop is written to `runtime/generated/map-instance-history.jsonl` by `spawn-server.sh` and `despawn-server.sh`, and the Console follows that journal the same way as the restart journal (every 15 seconds, no replay of older entries, retries and queue as for restarts).

| Message | When |
|---|---|
| **Map started** | The map's server container was started. |
| **Map failed to start** | Starting failed after the container was created (sent with the **Map started** event, red, counts as a failure for role mentions). |
| **Map stopped** | The map's server container was removed. The reason says **Idle shutdown** (no players), **Forced stop** or **Stopped**. |

The **Trigger** field says who asked: **Automatic (autoscaler)**, **Automatic (Always On)** (map modes), **Automatic (Deep Desert)**, **Manual (Console)** or **Runtime (CLI or script)**. Restarts of the always-on Hagga Basin and Overland servers are server restarts, not map instance events.

Map types used by the **Map types** filter:

| Type | Maps |
|---|---|
| Landsraad | The two Landsraad activities (Ruins of Tsimpo, Wind Pass) |
| Dungeon | Dungeons and Ecolabs (The Old Quarry, Wreck of Hephaestus, Radiation Lab …) |
| Story | Story and DLC instances |
| Deep Desert | Deep Desert |
| Polar Sink | Polar Sink |
| Social Hub | Arrakeen, Harko Village |
| Overland | Other Overland instances |
| Event | Seasonal events |
| Other | Anything not listed above, for example maps added by a game update |

### Updates

The Console reuses the same update checks as the **Updates** page. If that page checked recently, its cached result is used; otherwise the check runs live (SteamCMD for the game, GitHub for the Console). The first check runs about two minutes after the Console starts, then once per **Update check interval**. Saving a changed interval or switching an update event on runs the next check right away.

Each new version is announced once per webhook:

- A webhook added while an update is already pending still receives it at the next check.
- If a delivery fails, it is retried at the next check (once per **Update check interval**) until it succeeds. This also applies to permanent errors such as `404`: update messages do not block anything, so once you repair the webhook at the same URL, the pending update arrives at the next check.
- A version only counts as announced after it reached the webhook's current destination. If you change the URL while an update message is being sent, the new URL still gets it.
- A webhook whose URL or type you change counts as a new destination: a pending update is sent to it right away.
- When the update is installed and the check reports "no update", the record is cleared, so the next new version is announced again.

Update messages only say that an update is **available**. Installing it, and the restart that follows, is still done by you or by automatic updates. That restart then appears as a separate **Server restart** message with the trigger **Game update**.

### Daily report

The report is built from the restart journal and the map journal. It covers the 24 hours before the chosen time and the whole server: the map type, scope and trigger filters of the webhook do not apply. **Failures** counts failed restarts and maps that failed to start; **restarts** counts the successful ones, single maps and services included.

- Switching the report on, or changing its time, never sends one at once. The first report comes at the next occurrence of that time.
- If the Console is down or the webhook cannot be reached at that time, the report is still sent within an hour. After that it is skipped until the next day.

## Generic JSON Format

Webhooks of type **Generic JSON** receive a `POST` with `content-type: application/json`:

```json
{
  "source": "dune-docker",
  "id": "serverRestart:runtime-4242-2026-11-28T04:00:00Z",
  "event": "serverRestart",
  "title": "Server restarted",
  "message": "Battlegroup: Scheduled restart",
  "timestamp": "2026-11-28T04:00:00Z",
  "sentAt": "2026-11-28T04:00:12Z",
  "fields": {
    "Trigger": "Automatic (scheduled restart)",
    "Scope": "Battlegroup",
    "Result": "Succeeded",
    "Duration": "3m 0s"
  },
  "data": {
    "id": "runtime-4242-2026-11-28T04:00:00Z",
    "startedAt": "2026-11-28T03:57:00Z",
    "finishedAt": "2026-11-28T04:00:00Z",
    "durationSeconds": 180,
    "scope": "battlegroup",
    "target": "Battlegroup",
    "map": "",
    "partitionId": "",
    "source": "Scheduled",
    "reason": "Scheduled restart",
    "result": "Succeeded"
  },
  "footer": "Dune Docker v1.4.69"
}
```

| `event` | `fields` | `data` |
|---|---|---|
| `serverRestart` | Trigger, Scope, Result, Duration | The Restart History entry, as shown above. |
| `mapStarted`, `mapStopped` | Map type, Trigger, Reason | `id`, `at`, `action` (`started`, `start-failed`, `stopped`), `map`, `mapName`, `category`, `partitionId`, `label`, `source`, `reason` |
| `gameUpdate` | Installed build, New build | `installed`, `latest` |
| `consoleUpdate` | Installed version, New version | `installed`, `latest`, `releaseUrl` |
| `dailyReport` | Map starts, Restarts, Failures | `from`, `to`, `mapsStarted`, `restarts`, `failures`, `topMaps` (`name`, `count`; at most three) |
| `test` | none | `{}` |

- `id` identifies the event and stays the same when a message is retried, so a receiver can use it to ignore duplicates: `serverRestart:<restart id>`, `mapStarted:<entry id>`, `mapStopped:<entry id>`, `gameUpdate:<build>`, `consoleUpdate:<version>`, `dailyReport:<time>`, `test:<random>`.
- `timestamp` is when the event happened (for a restart, when it finished). `sentAt` is set anew on every delivery attempt; a retried restart message can be hours newer than its `timestamp`.

A `2xx` answer counts as delivered. Redirects are not followed. The request times out after 10 seconds. On HTTP `429` the Console waits for `Retry-After` (up to 30 seconds; 2 seconds if the header is missing) and tries once more.

## Verifying Messages (Signing Secret)

A **Generic JSON** webhook can have an optional **Signing secret** (16 to 256 characters). It is used exactly as entered and must not start or end with spaces; the Console rejects such a value instead of trimming it, so your receiver's copy always matches. The Console then adds this header to every message:

```
X-DuneDocker-Signature: sha256=<hex HMAC-SHA256 of the raw request body, keyed with the secret>
```

The receiver computes the same HMAC over the **raw** body (before parsing the JSON) and compares it in constant time. To reject old, replayed messages, also check that the body's `sentAt` is recent (it is covered by the signature). Do not use `timestamp` for this: a retried restart message keeps the time the restart finished. To ignore a message delivered twice, remember the `id`s you have processed. Example in Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function isGenuine(rawBody, header, secret) {
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
  const received = Buffer.from(String(header || ""));
  return received.length === expected.length && timingSafeEqual(received, expected);
}
```

Like the URL, the secret is never shown again after saving. Leave the field empty to keep it, or tick **Remove signing secret** to stop signing. Discord webhooks never have a secret, because Discord ignores custom headers: switching a generic webhook to Discord removes its secret, and switching back needs a new one.

## Security and Data

- Webhook settings can only be read and changed with the `settings:read` and `settings:write` permissions. API keys cannot reach them.
- A webhook URL contains its own credential (for Discord, the token at the end). It is stored with file mode `0600` in `runtime/generated/webhook-settings.json` and is never sent back to the browser. The Console only shows a short hint such as `discord.com/…abcd`. Signing secrets are stored the same way and are never sent back either.
- Only public HTTPS destinations are accepted. Each delivery checks the DNS addresses used for its connection and rejects destinations with any nonpublic address.
- Discord messages have mentions turned off, so a map name or restart reason can never ping `@everyone`.
- Delivery progress, including restart messages waiting for a retry, is stored in `runtime/generated/webhook-state.json`. Both files are part of system backups. After a restore, the Console picks up the restored settings within 15 seconds.
- Saving settings and sending a test are written to the Console audit log (`settings.webhooks-updated`, `settings.webhook-test`), without the URLs.

## API

| Method and path | Permission | Purpose |
|---|---|---|
| `GET /api/settings/webhooks` | `settings:read` | Settings, limits and the last delivery per webhook. URLs and signing secrets are never included (`hasUrl`, `urlHint`, `hasSigningSecret` instead). |
| `POST /api/settings/webhooks` | `settings:write` | Replace all webhooks. Body: `{ "updateCheckMinutes": 60, "webhooks": [{ "id"?, "name", "type", "url"?, "signingSecret"?, "enabled", "events", "restartScopes", "restartTriggers", "restartFailuresOnly", "mapCategories", "mapTriggers", "discordMentionRoleId", "discordMentionOn" }] }`. `events`: `serverRestart`, `mapStarted`, `mapStopped`, `gameUpdate`, `consoleUpdate`. `restartScopes`: `battlegroup`, `map`, `service`. `restartTriggers` / `mapTriggers`: `manual`, `automatic`. `mapCategories`: `landsraad`, `dungeon`, `story`, `deepDesert`, `polarSink`, `socialHub`, `overland`, `event`, `other`. `discordMentionOn`: `never`, `failures`, `always`. A missing filter keeps its default; settings saved with the older `includeMapRestarts` switch are read as all scopes (on) or Battlegroup only (off). Omit `url` or `signingSecret` for an existing `id` to keep the saved value; `"signingSecret": ""` removes the secret. |
| `POST /api/settings/webhooks/test` | `settings:write` | Send a test message to a saved webhook. Body: `{ "id": "<webhook id>" }`. |

## Troubleshooting

| Symptom | What to check |
|---|---|
| "Discord webhook URL must look like …" | Copy the URL again with **Copy Webhook URL** in Discord. It must contain `/api/webhooks/<id>/<token>`. |
| Last delivery shows HTTP 401 or 404 | The Discord webhook was deleted or its token was reset. Restart messages that got this answer are dropped; pending update messages are retried at each check. Create a new webhook and paste the new URL; pending updates are then sent to it right away. |
| Last delivery shows HTTP 400 for a Discord webhook | Usually a forum or media channel without a thread. Add `?thread_id=<thread id>` to the URL. |
| Last delivery shows HTTP 429 | Discord rate-limited the webhook. Messages resume on their own; avoid sharing one webhook between many tools. |
| Generic receiver rejects the signature | Compute the HMAC over the raw body exactly as received, not over re-serialized JSON, and compare the full header value including the `sha256=` prefix. |
| No restart messages | Check that the webhook is **Enabled** and has **Server restart** ticked. Map or service restarts need **Maps** or **Services** selected under **Scope**. Restarts that finished before the webhook was set up are not sent. |
| No update messages | Wait for the first check (about two minutes after the Console starts, then every interval). Check the Updates page: if its check fails, no update message can be sent. The Console log contains `Webhook gameUpdate check failed` or `Webhook consoleUpdate check failed` with the reason. |
| Messages in the wrong language | Messages are in English, like the rest of the Console. |
