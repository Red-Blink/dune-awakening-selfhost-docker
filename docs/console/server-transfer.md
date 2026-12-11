# Server Transfer System (CubeCoders AMP → Dune Docker)

**Status:** Current | **Last Updated:** December 2026

**Backups → Server Transfer Import** moves players and bases from a Dune: Awakening server
hosted with [CubeCoders AMP](https://cubecoders.com/AMP) (or any other Dune self-host
database) into this server. The tab also shows a short version of this guide.

## How the CubeCoders AMP Dune template stores data

The AMP "Dune: Awakening" template runs Funcom's self-hosting images as plain processes
inside the AMP instance container (no Docker or k3s inside AMP). It ships the same
`igw-postgres` 17.4 database, RabbitMQ, director, gateway, text router and UE5 server
that Dune Docker runs as containers.

| What | Where (inside the AMP instance) |
|---|---|
| Instance root | `/AMP` in the container. On the host: `~amp/.ampdata/instances/<instance>/` |
| Dune files | `duneawakening/` (`scripts/`, `extracted/`, `server/state/`, `logs/`) |
| Game database data | `duneawakening/server/state/pg/data` |
| Ports | `duneawakening/server/state/ports.env` (`DUNE_PG_PORT`, e.g. `15532`; it can change when AMP restarts the instance) |
| Database access | `127.0.0.1:<DUNE_PG_PORT>`, user `postgres`, database `dune`, `trust` auth on loopback |
| AMP backups | `/AMP/Backups/*.zip`, a zip of the instance directory (AMP → Backups → Take Backup) |

AMP's container runs with host networking, and so does the Dune Docker console container.
When both run on the same machine, the console reaches the AMP database at
`127.0.0.1:15532` directly. Both use the same `dune` schema, so the console can read AMP's
tables and copy them with the game's own transfer functions
(`character_transfer_export/import` and `_character_transfer_*`).

## Ways to connect to the AMP database

1. **Same host (recommended):** keep the defaults (`127.0.0.1`, `15532`, `dune`, `postgres`,
   no password). Set other defaults in `.env` with `ADMIN_TRANSFER_SOURCE_HOST`,
   `ADMIN_TRANSFER_SOURCE_PORT`, `ADMIN_TRANSFER_SOURCE_DATABASE` and
   `ADMIN_TRANSFER_SOURCE_USER`. Blank values use the defaults above. This
   requires the [Compose fix in #415](https://github.com/Red-Blink/dune-awakening-selfhost-docker/pull/415).
   In v1.4.75, enter custom values directly in the form.
2. **AMP on another server (SSH tunnel, built in):** choose *On another server (SSH tunnel)*
   and enter the AMP server's SSH host, port and user, plus either the SSH password or a private key. For each analysis and
   import the console runs `ssh -N -L 127.0.0.1:<free port>:127.0.0.1:<DUNE_PG_PORT>` from its
   own container and closes the tunnel afterwards, so AMP's database never has to listen on a
   public address.
   - Leave *Database Port* empty: the console reads `DUNE_PG_PORT` from
     `/home/amp/.ampdata/instances/*/duneawakening/server/state/ports.env` over the same SSH
     login (directly, or with `sudo -n`). With several AMP instances, enter the instance name.
   - **Password:** fed to `ssh` through a forced `SSH_ASKPASS` helper from a private 0600 file,
     never on a command line or in the environment. The SSH server must allow password login
     (`PasswordAuthentication yes`; for root also `PermitRootLogin yes`).
   - **Private key:** OpenSSH or PEM, without a passphrase.
   - Password and key are written to a private temporary directory for the request only,
     then deleted; they are never stored, logged or audited.
   - Host keys are pinned on first use in `runtime/generated/server-transfer-known_hosts`.
     A changed host key is refused; remove its line there after a reinstall.

3. **Offline copy (AMP stopped or gone):** extract an AMP backup zip, then start its
   `duneawakening/server/state/pg/data` directory with the same image on a free loopback port:

   ```bash
   docker run -d --name amp-import-pg -p 127.0.0.1:25532:5432 \
     -v /path/to/extracted/duneawakening/server/state/pg/data:/var/lib/postgresql/data \
     registry.funcom.com/funcom/self-hosting/igw-postgres:17.4-alpine-fc-13
   ```

   Enter port `25532` in the tab. Remove the container after the import.

The source database is only read. Normal queries run with
`default_transaction_read_only=on`. The game's export functions need a temporary table, so
they run in a transaction that is **always rolled back**.

## Preparation

- Update both servers to the same game build. The analysis compares the database patch level
  (`applied_patches` checksum) and blocks the import when it differs.
- Ask the affected players to log out on **both** servers. A character that is online on this
  server cannot be changed. For a character that is online on the source, progress since the
  game last saved is not included.
- Optional: take an AMP backup first.

## What the analysis shows

- **Players are matched by FLS ID** (`dune.accounts.user`).
  - **New player:** the whole character is created with the game's character transfer:
    inventory, progression, research, recipes, customizations, journeys, discovered map
    areas, lore, dialogue, tutorials, faction and reputation, tags, specializations,
    building sets, currencies, vehicles and picked-up bases. Mnemonic lessons, which the
    game's export leaves out, are added right after the import.
  - **Player already exists here:** a notice is shown, and the source character is **not**
    created a second time. The default action is a **sync** (see below). Alternatively,
    a transfer overview lets you choose by hand what the existing character receives:
    - items from the backpack, worn gear, loadout, unique schematics and emotes, chosen one by one;
    - skills, XP and Intel (replace the current values);
    - specializations (replace the current values);
    - learned building sets (added to the current ones).

    Items go into the same container. Worn-gear and loadout items whose slot is taken go into
    the backpack instead. The result lists items skipped because an unlock is already owned,
    the inventory has no free slot, the full stack exceeds the remaining volume, or an item
    volume could not be verified.
  - **Bases of an existing player:** you choose whether they belong to the existing character,
    or are transferred **without an owner** and assigned manually later.
- **Bases** are compared with the bases on this server on the same map and dimension.
  - A base's footprint is its land claim radius (`m_BoundingCircleRadius`), or its farthest
    building piece plus 10 m if that is larger.
  - **Overlap:** two footprints overlap when the totems are closer than the two footprints
    added together. An overlapping base is flagged, and the nearest free position is computed
    on rings 20 m apart (up to 1.5 km), also avoiding bases imported earlier in the same run.
  - The height is kept when a base is moved, so check it in-game.

## Sync of an existing character

A sync compares the source character with the character of the same FLS ID here and
copies only what is **missing or older here**. Nothing that is newer here is overwritten,
so a sync can be repeated at any time; a second sync of an unchanged source does nothing.
The analysis shows, per category, how many entries are new, older here, or up to date.

| Category | Rule |
|---|---|
| Items | Select this category to copy eligible backpack items, worn gear, loadout, unique schematics and emotes. The sync skips source items recorded in the ledger and uses the capacity rules of a manual merge. |
| Skills, XP and Intel | The skill tree and XP are taken when the source has more total XP. Intel follows the character that logged in last. |
| Research | Missing entries are added; an entry is upgraded only to a higher state (`ManuallyLocked` → `Purchased`). The tech tree index never goes down. |
| Recipes, Customizations | Missing ones are added. A limited-use recipe here becomes unlimited when the source knows it unlimited. |
| Journeys | Missing story nodes are added; an open node becomes completed when it is completed on the source. A node completed here is never reopened. Landsraad-cycle nodes belong to the world's term and are not copied. |
| Discovered Map Areas | Missing areas are added; an area becomes discovered when it is discovered on the source, keeping the survey progress here. Deep Desert areas are skipped, as in the game's own export. |
| Lore | Combined (bitwise OR of the consumed lore entries). |
| Dialogue, Tags, Building Sets, Keystones | Missing entries are added. |
| Tutorials | Upgraded only to a later state (`Revealed` → `Active` → `Completed`); `Canceled` never replaces a tutorial here. |
| Faction | The faction chosen later wins (`utc_time_faction_change`). |
| Reputation, Specializations | Per faction or track, the higher value wins. |
| Solaris and Other Currencies | Missing balances are added; an existing balance follows the character that logged in last. |
| Mnemonic Lessons | Missing lessons are added; a lesson moves to a later state or more progress. |

Tutorials, factions and keystones are matched by name, because their ids differ between
servers. A name unknown here is skipped and reported. A sync requires the source character
to be offline, because it compares saved progress.

## Transfer ledger: what was already transferred

Every run records what came from which source server in the Console-owned table
`dune.console_character_transfer_ledger` on this server. The source server is identified by
its database cluster id (`pg_control_system().system_identifier`), so an SSH tunnel with a
different local port is still the same source. Without permission for that function, a hash
of the first source accounts is used instead.

- **Players:** the date and kind of the last transfer are shown on the player. Items created
  by a character import, merged by hand or synced are recorded with their source item id
  and are not copied again by a later sync.
- **Bases:** a base transferred before is marked *Transferred before* and left out of the
  proposed plan. Importing it again is refused (`409 base_already_transferred`) unless
  *Create A Second Copy* is ticked (`"repeat": true` in the plan).
- A dry run writes nothing to the ledger. Previous imports made before the ledger existed
  have no records. Check earlier imports before selecting **Items** to avoid copying them again.

## Placement options per base

| Option | Effect |
|---|---|
| Place in the world | The base is imported with the game's base backup format, shifted to the free position (actors, building pieces and land claim origin), attached to this server's partition for the map, and its access rows are restored (owner rank → new owner; co-owners kept when they exist here). Restart the map server so it spawns the base. |
| Base backup | The base is imported as a picked-up base. The owner redeploys it in-game with the base backup tool, wherever they like. |

| Owner | Effect |
|---|---|
| Owner's character on this server | Requires the owner to exist here, or to be created in the same run. |
| No owner yet | The base belongs to the reserved **Server** system identity (created on first use). Reassign it on the Bases page: Permissions for a placed base, Base Backups → owner for a picked-up one. |

## Dry run and import

- **Start Dry Run** executes the whole plan in one transaction and rolls it back. The result
  shows exactly what the import would do.
- **Run Import** asks for confirmation, creates a database safety backup
  (`DB_BACKUP_ORIGIN=server-transfer`) and runs the plan in one transaction. A failure leaves
  this server unchanged. If a destination character changed during preparation, analyze both
  servers again before retrying.
- Both runs lock the destination characters first, without waiting (`NOWAIT`): a plan that
  creates a character locks the account and character tables, a merge-only plan locks the
  merged characters' rows. If another operation holds them, the run is refused at once with
  "Character data is busy" (409, `players_busy`).
- Statements on both databases default to a 300000 ms timeout. With the
  Compose fix above, set `ADMIN_SERVER_TRANSFER_TIMEOUT_MS` in `.env` to
  override it within 1000–3600000 ms.
- Afterwards, restart the affected map server (for example Survival) and let the players log in.

## Permissions and API

The action is `backups:import-transfer`. It is owner only and no API key level grants it,
because it connects to a database host chosen in the request. Endpoints:
`GET /api/backups/transfer/defaults`, `POST /api/backups/transfer/analyze` and
`POST /api/backups/transfer/apply` (see [API-REFERENCE.md](API-REFERENCE.md)). The source
password is never stored, audited or returned. The apply body accepts
`allowVersionMismatch: true` to skip the patch-level check; the tab never sends it.

## Limits

- Both servers must have the same patch level; a different game build is refused.
- A plan holds at most 500 players and 500 bases, and each player (FLS ID) and base may
  appear only once.
- Guild membership, parties, Landsraad state (term contributions, votes, cycle journeys),
  the exchange, dungeon completion records, journey cooldowns, vendor stock and world state
  are not transferred.
- A moved base keeps its original height; uneven terrain may need a manual fix (or use the
  base backup option and let the owner place it).
- Placeables that do not stand on the base (for example a free-standing respawn beacon) are
  not part of a base, just as with the game's own base pickup.
