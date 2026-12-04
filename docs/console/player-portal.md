# Player Portal sync (Console to DuneDocker.app)

When the public server directory is enabled and a player asks the hosted Player
Portal for their page, the hosted service asks your Console (through the claim
status it already polls) for that player's snapshot. The Console builds the
snapshot from your own database and uploads it over HTTPS with the server's
directory credential. Turning the public directory off in Settings stops this
upload entirely. This page describes what the upload does when a snapshot is
large, and which log lines to look for. Nothing here needs configuration.

## Symptom first: a player is stuck on "Preparing Your Player Data"

Run this on the host and look for `player_portal`:

```
docker logs --since 1h redblink-dune-docker-console 2>&1 | grep player_portal
```

| You see | What it means | What to do |
| --- | --- | --- |
| Nothing | The hosted service has not asked for that player, or the upload works. Ask the player to reload their page. | Nothing. |
| `player_portal.snapshot.fitted` | The player's data was above the size ceiling and was shortened so it could be stored. | Normal for very large accounts. See "What is shortened". |
| `player_portal.snapshot.too_large` | Even the shortened data does not fit (or could not be measured), so it was not sent. The player stays on "Preparing". | Report it to the project with the log line. There is no setting to change. |
| `player_portal.upload.discarded` | The hosted portal answered "OK" but kept fewer snapshots than were sent. | If it repeats, the hosted limit is lower than the ceiling. Report it with the log line. |
| `player_portal.upload.failed` | Collecting or uploading failed. | It retries by itself (see below). If `httpStatus` is 401 or 403, check the server's directory claim in Settings. |

A sample line:

```
{"at":"2026-12-04T18:12:03.101Z","event":"player_portal.snapshot.fitted","accounts":3,"shedAccounts":1,"largestOriginalBytes":921363,"maxBytes":716800,"shedRows":{"storageItems":1480}}
```

## Size ceiling

The hosted portal keeps one snapshot per player and silently discards any single
snapshot above roughly 750 KiB: it still answers `HTTP 200`, with
`{"ok":true,"stored":0}`, and the player stays on "Preparing Your Player Data".
This was measured in December 2026 against the hosted service: a snapshot of
760,075 bytes was stored and one of 780,021 bytes was not. The hosted limit is
not published and may change.

The Console therefore keeps every snapshot at or under **700 KiB (716,800 bytes)**,
a conservative ceiling rather than the hosted limit. Snapshots at or under the
ceiling (most players) are uploaded unchanged. The ceiling applies to every directory service the
Console reports to, including private ones, and has no setting.

## What is shortened, and in which order

Only for a snapshot above the ceiling, and only as much as needed, rows are cut
from the end of these lists, in this order:

1. `storage.items`. At least 50 rows are kept at first. The existing
   `storage.truncated` and `storage.omittedItemRows` fields are set, and
   `omittedItemRows` is the stored row total minus the rows sent. Storage
   containers and totals are never cut.
2. `unlocks.missingResearch`, then `unlocks.missingSchematics` (what the player
   has not unlocked yet). At least 25 rows of each are kept at first.
3. `journeys.completed`. At least 100 rows are kept at first. `journeys.remaining`
   is never cut.
4. Only if that is still not enough, the same lists, in the same order, down to
   zero rows, and then `journeys.current`, so the player still gets a page.

Everything else (overview, wallet, specializations, the unlocked skills, research,
schematics and blueprints, vehicles, bases, guild, Landsraad, server info, care
packages, market data) is never shortened. A snapshot that still does not fit is
withheld from the upload and logged; it is never sent.

Storage goes first because it is the only list that carries fields telling the
page that rows are missing. The missing-unlock and journey lists have none, and
the hosted format is not ours to change, so a shortened one is not marked as
shortened. Cutting a list changes what the page can show for it. The order is a
judgement about what a player misses least, not a measurement.

## Log lines

The Console writes one JSON line per event to its normal log. Each line has `at`
and `event`. The same event (and, for failures, the same kind of failure) is
written at most once every 10 minutes; the next line carries `suppressed` with the
number held back. Lines contain sizes, counts, HTTP status and timings only: never
account hashes, names, platform ids, credentials or error text.

| Event | Fields |
| --- | --- |
| `player_portal.snapshot.fitted` | `accounts` (snapshots built), `shedAccounts` (how many were shortened), `largestOriginalBytes`, `maxBytes`, `shedRows` (rows cut per list: `storageItems`, `missingResearch`, `missingSchematics`, `journeysCompleted`, `journeysCurrent`) |
| `player_portal.snapshot.too_large` | `accounts`, `withheld` (not sent), `unmeasurable` (of those, ones that could not be measured at all), `largestBytes`, `maxBytes` |
| `player_portal.upload.discarded` | `batchSnapshots` (sent in the request), `expected` (of those, with data), `stored` (reported by the hosted portal), `requestBytes`, `largestSnapshotBytes`, `ms` |
| `player_portal.upload.failed` | `phase`: `collect` (reading the database), `fit` (shortening), or `snapshot` (the upload); `kind`: `timeout`, `http`, `network`, `budget` (the upload ran out of its 60 s time budget) or `other`; `httpStatus`, `timedOut`, `errorClass`, `ms`, `consecutiveFailures`, `retryInSeconds` |

## Retries and the heartbeat

A failed upload is retried with a growing wait: 30 s, 60 s, 2 min, 4 min, then
every 5 min, and resets after a successful upload. After a partial failure the
accounts that were not stored are sent again first, and everyone is sent on the
attempt after that, so a request that keeps failing for one account cannot keep
the others from being refreshed. A change in which accounts the
hosted service asks for is retried after at most one heartbeat interval.

The player snapshot upload runs in the same pass as the public heartbeat, so it
has limits: each request times out after 30 s, the whole upload stops after 60 s,
and a failure that would repeat for every request (timeout, network error,
HTTP 401, 403, 429 or 5xx) ends it at once. During a hosted outage the next
heartbeat can therefore be late by up to about 2 minutes (the 60 s budget, one
last 30 s request, and the optional market and map requests); it is not blocked
longer. A
discarded or withheld snapshot is not a failure and is not retried faster than the
normal 60 s upload.

The optional market and map uploads to the same service are unchanged and stay
silent when an older directory service does not support them. A missing or
unexpected `stored` value in the hosted answer is not treated as a failure, so
older or private directory services keep working exactly as before.

## What is verified and what is not

Measured: the 760,075 and 780,021 byte results above, the 1 MiB request limit
(HTTP 413 above it), and that a gzip-compressed upload is refused (HTTP 400).
Not measured: how the hosted page displays a shortened list, whether several
snapshots in one request are held to the same limit as one, and whether the hosted
limit is the same for every server. The `discarded` line exists to show the
second case if it matters.
