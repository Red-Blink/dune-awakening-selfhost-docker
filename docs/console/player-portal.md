# Player Portal sync (Console to DuneDocker.app)

When the public server directory is enabled and a player asks the hosted Player
Portal for their page, the hosted service asks your Console (through the claim
status it already polls) for that player's snapshot. The Console builds the
snapshot from your own database and uploads it over HTTPS with the server's
directory credential. This page describes what that upload does when a snapshot
is large and which log lines to look for. Nothing here needs configuration.

## Size ceiling

The hosted portal keeps one snapshot per player and silently discards any single
snapshot above roughly 750 KiB: it still answers `HTTP 200`, with
`{"ok":true,"stored":0}`, and the player stays on "Preparing Your Player Data".
Measured against the hosted service: a snapshot of 760,075 bytes was stored and
one of 780,021 bytes was not. The hosted limit is not published.

The Console therefore keeps every snapshot at or under **700 KiB (716,800 bytes)**,
a conservative ceiling rather than the hosted limit. Snapshots at or under the
ceiling (most players) are uploaded exactly as before.

## What is shortened, and in which order

Only for a snapshot above the ceiling, and only as much as needed, rows are cut
from the end of these lists, in this order:

1. `unlocks.missingResearch`, then `unlocks.missingSchematics` (what the player has
   not unlocked yet). At least 25 rows of each are kept at first.
2. `storage.items`. At least 50 rows are kept at first. The existing
   `storage.truncated` and `storage.omittedItemRows` fields are set, and
   `omittedItemRows` is always `totalItemRows` minus the rows sent. Containers and
   totals are never cut.
3. `journeys.completed`. At least 100 rows are kept at first. `journeys.remaining`
   is never cut.
4. Only if that is still not enough: the same lists, in the same order, down to
   zero rows, and then `journeys.current`, so the player still gets a page.

Everything else (overview, wallet, specializations, the unlocked skills, research,
schematics and blueprints, vehicles, bases, guild, Landsraad, server info, care
packages, market data) is never shortened. A snapshot that still does not fit is
withheld from the upload and logged; it is never sent.

Known limits of this approach. Only storage carries a field telling the page that
rows are missing. The journey and missing-unlock lists have none, and the hosted
format is not ours to change, so a shortened list is not marked as shortened. The
order above is a judgement about what a player misses least, not a measurement.

## Log lines

The Console writes one JSON line per event to its normal log
(`docker logs redblink-dune-docker-console`). Each line has `at` and `event`.
The same event is written at most once every 10 minutes; the next line carries
`suppressed` with the number held back. Lines contain sizes, counts, HTTP status and
timings only: never account hashes, names, platform ids, credentials or error text.

| Event | Meaning | Fields |
| --- | --- | --- |
| `player_portal.snapshot.fitted` | At least one snapshot was above the ceiling and was shortened. | `accounts`, `shedAccounts`, `largestOriginalBytes`, `maxBytes`, `shedRows` (rows cut per list) |
| `player_portal.snapshot.too_large` | A snapshot could not be made to fit and was not sent. | `accounts`, `withheld`, `largestBytes`, `maxBytes` |
| `player_portal.upload.discarded` | The hosted portal answered 200 but reported storing fewer snapshots than were sent. | `batchSnapshots`, `expected`, `stored`, `requestBytes`, `largestSnapshotBytes`, `ms` |
| `player_portal.upload.failed` | Collecting or uploading failed. | `phase` (`collect` or `snapshot`), `kind` (`timeout`, `http`, `network`, `other`), `httpStatus`, `timedOut`, `errorClass`, `ms`, `consecutiveFailures`, `retryInSeconds` |

What to do:

- `fitted` alone is normal for players with very large storage or many unlocks.
- `discarded` repeatedly, with `largestSnapshotBytes` below the ceiling, means the
  hosted limit is lower than the ceiling. There is no setting to change; report it
  (include the log line) to the project.
- `failed` is retried with a growing wait: 30 s, 60 s, 2 min, 4 min, then every
  5 min, and resets after a successful upload. The public heartbeat is not affected.
- The optional market and map uploads to the same service are unchanged and stay
  silent when an older directory service does not support them.

An unknown or missing `stored` value in the hosted answer is not treated as a
failure, so older or private directory services keep working exactly as before.
