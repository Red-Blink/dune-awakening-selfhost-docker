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
| `player_portal.snapshot.too_large` | A complete snapshot exceeded the upload limit or could not be measured. The hosted portal can display an upload size notice. | Report it to the project with the log line. |
| `player_portal.upload.discarded` | The hosted portal answered "OK" but kept fewer snapshots than were sent. | If it repeats, the hosted limit is lower than the ceiling. Report it with the log line. |
| `player_portal.upload.failed` | Collecting or uploading failed. | It retries by itself (see below). If `httpStatus` is 401 or 403, check the server's directory claim in Settings. |

A sample line:

```
{"at":"2026-12-04T18:12:03.101Z","event":"player_portal.snapshot.too_large","accounts":3,"withheld":1,"unmeasurable":0,"largestBytes":2156000,"maxBytes":2097152}
```

## Size ceiling

The hosted portal advertises limits of **2 MiB per player snapshot** and
**3 MiB per request** through claim status. The Console uses those limits to
build and batch uploads. The storage query can read more rows, and the missing
research and schematic lists include all their entries.

When a complete snapshot cannot fit, the Console reports the size failure.
The hosted portal keeps the last good snapshot, if available, and tells the
player that the latest sync was too large. Older directory implementations
without published limits still use the legacy collection limits.

## Log lines

The Console writes one JSON line per event to its normal log. Each line has `at`
and `event`. The same event (and, for failures, the same kind of failure) is
written at most once every 10 minutes; the next line carries `suppressed` with the
number held back. Lines contain sizes, counts, HTTP status and timings only: never
account hashes, names, platform ids, credentials or error text.

| Event | Fields |
| --- | --- |
| `player_portal.snapshot.too_large` | `accounts`, `withheld` (not sent), `unmeasurable` (of those, ones that could not be measured at all), `largestBytes`, `maxBytes` |
| `player_portal.upload.discarded` | `batchSnapshots` (sent in the request), `expected` (of those, with data), `stored` (reported by the hosted portal), `requestBytes`, `largestSnapshotBytes`, `ms` |
| `player_portal.upload.failed` | `phase`: `collect` (reading the database), `size` (checking upload size), or `snapshot` (the upload); `kind`: `timeout`, `http`, `network`, `budget` (the upload ran out of its 60 s time budget) or `other`; `httpStatus`, `timedOut`, `errorClass`, `ms`, `consecutiveFailures`, `retryInSeconds` |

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
