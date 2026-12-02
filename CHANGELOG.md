# Changelog

This is a fork of [Red-Blink/dune-awakening-selfhost-docker](https://github.com/Red-Blink/dune-awakening-selfhost-docker).
Version numbers (`v1.3.65`, etc., see `VERSION`) are owned by upstream,
not this fork — this file tracks this fork's own merged work on top of
whatever upstream version is currently checked out, per the versioning
convention documented in this account's operating docs. Entries are in
Keep a Changelog style, grouped by upstream base version, newest first.

## Unreleased (on top of upstream v1.4.48)

### Added

- **Item name lookups ignore which apostrophe is typed, and a saved Care Package says what a renamed item is called now.** The game spells 95 catalog rows with a typographic apostrophe (U+2019, as in "Smuggler's Stillsuit Boots") while a keyboard types a straight one, so typing the name as written on screen found nothing. The name lookup in the console API (`resolveCatalogItem`) and in `dune admin grant-item` (`resolve_item` in `runtime/scripts/admin-tools.sh`) now fold U+2018, U+2019, U+201B, U+02BC and U+2032 to a straight apostrophe, with the same result in both; the shell-versus-API comparison test covers every catalog name with an apostrophe in both spellings. New `runtime/data/item-renames.json` lists the 40 names the 1.6.0 release changed (letter-case-only changes left out). It never makes an old name resolve; a Care Package item saved by name only is now checked against the catalog before delivery, and one that no longer resolves fails with a message such as `"JABAL Spitdart Ranger" was renamed by the game and no longer resolves. It is now "JABAL Spitdart Focuser" (T6_Augment_Ch5_Spitdart1)`, not only `No item found`. A name that still resolves but now belongs to a different item than it used to (for example "Clapper Mk2", now the schematic) is granted with a warning in the grant row. When every item in a package fails, the welcome message is not sent either. Items saved with an id are unchanged. Tests in `adminCatalog.test.js` and `carePackage.test.js`. **Operator note:** no manual step; a package with a stale name needs the item picked again, or its id saved, in the Care Package tab.
- **Vehicle spawn catalog gains the 1.6.0 Polar templates and the water container vehicle.** The game added a `T6_Polar` template to the Sandbike, Buggy and the three ornithopters, and a new `WaterContainerVehicle`; `runtime/data/admin-vehicles.json` offered none of them, so `dune admin spawn-vehicle` and the character admin spawn list could not name them. The tread wheel also gained a Polar template, but the game spells its key `T&_Polar` and the spawn route rejects `&` on purpose, so that one stays out until Funcom corrects the key. New `vehicleCatalog.test.js`. **Operator note:** no manual step.
- **Journey tag map covers nine nodes it was missing.** `runtime/data/journey-tags.json` (`journey_node_tags`) had no entry for `DA_MQ_TheGreatConventionPt3` and four of its steps, or for four Landsraad steps (`ClearTheRun` camps and travel, `SampleRecovery`), although the journey cards carry the game's own tags for them. The progress engine uses the cards, the subtree route uses the map, so the two disagreed and completing those nodes through the subtree route skipped the tags. Nine entries added from the cards; a new test keeps the two in step. **Operator note:** journeys write player saves, so check one completion on a throwaway character before relying on it.
- **Building names for the 1.6.0 Polar Cap placeables.** `runtime/data/admin-buildings.json` (the name source for storage and inventory embeds) had no entry for the Ice Refinery, Rapid Refinery, Polar Fabricator, Isotope Generator, Industrial Cooling System or Water Tower, so they fell back to a split of the type string, which turns `FastRefinery_Placeable` into "Fast Refinery" instead of the in-game "Rapid Refinery". Twelve entries added (each under the plain and the asset-name spelling), names taken from the building patents in the item catalog. Not added: the heat source (the game still has a placeholder name for it) and the Prudence door (no name in the game data). **Operator note:** no manual step.
- **Storage views and the live map see the 1.6.0 containers.** The storage list, the storage map markers and the per-player storage query used a hard-coded building type list that lacked the six new type-restricted containers (Ammunition Chest, Salvage Locker, Medical Storage Bin, Mineral Vault, Sand Silo, Schematic Archive) and the shipped `SmallStorageContainer_Placeable` spelling, so those containers would have been missing from all three. The three queries now share one exact-case list (`STORAGE_BUILDING_TYPES`), listing the new containers under both the plain and the `C4` asset spelling, and `admin-buildings.json` carries their in-game names. Covered by a new storage discovery test. **Operator note:** no manual step.
- **Upstream sync to `3e69ffd7` (27 commits after v1.4.71, issue #1442).** Merges Red-Blink: the Polar Cap CHOAM trade post and per-partition install (`choamTerminals.js`, `tasks.js`, `runner.js`, Maps page), Blood and Ice equipment augment slots (`equipmentSlots` in `augment-compatibility.json`), Polar Sink combat management and map startup progress (`usersettings.py`, `sietches.sh`), and upstream's own copies of work the fork already carried (Water Discipline research tab, 1.6.0 storage containers, catalog stack sizes and release names, journey tags). Eight files conflicted: the generated i18n source catalog (regenerated on the fork tree), `duneDb.js`, `adminCatalog.test.js`, `db.test.js`, `players.ts`, `CharacterAdminUI.tsx`, `base-inventory.md` and `admin-items.json`. Where both sides had the same change one copy is kept; the fork's Grant All research and its tests stay beside upstream's research tab cards. `admin-items.json` takes upstream's file, which has the same per-item content as the fork's and drops seven duplicate ids (`RespawnBeacon`, `Stilltent`, `Thumper`, `UniqueThumper`, `UniqueThumper_02`, `UniqueThumper_03`, `Stilltent_Unique_01`). **Behavior note:** Unlock All on the Research tab now skips entries the game keeps locked and reports them as skipped, instead of failing the whole batch.
- **Docs: 1.6.0 fuel numbers rechecked against the release.** The Isotope Fuel (2 hours) and Processed Ice (2.5 seconds) burn times and the 500 and 5,000 stack sizes in `docs/console/generator-fuel-burn-rates.md` and `generator-refill-caps.md` were taken from the public test client; the release tables carry the same values. They are still unmeasured on a running 1.6.0 server.
- **Console themes.** A palette button in the console header opens a theme picker with 19 dark themes: 16 from Fedaykin Dune Themes and the Tabr Fremen, Awakening and Sietch looks (both MIT, licences vendored beside the palettes). Palettes are mapped onto the existing CSS tokens at runtime with an AA contrast floor, chosen per browser (local storage), and applied before first render. **Default is the unchanged current look and sets no overrides**, so nothing changes for an operator who never opens the picker. Light palettes are vendored but not offered yet, because the stylesheet still hardcodes dark surfaces. See `docs/console/themes.md`. **Operator note:** no manual step.
- **Market Bot: schedule-wide listing durability (#1253).** The reseed schedule has an optional `durabilityPercent` (100-200, shown as "Listing Durability" in the Market Bot Reseed pricing block). When set, every seeded listing uses it for current, max and decayed-max durability; blank keeps each plan row's own `durability_cur`/`durability_max`. Existing listings change on the next reseed. The schedule-save audit entries record the value. Default unset, so existing deployments are unchanged.
- **`docs/console/rbac-roles-and-architecture.md` (#1251).** One document for the four role tiers, how a person gets one, the architecture across the bot and the console, and the per-action permission matrix generated from the real policy engine (owner 137 / admin 116 / moderator 16 / player 2 of 137 actions at v1.4.52). It also lists three places where the bot and the console defaults disagree. Docs only.
- **Console themes: audit follow-ups (#1321).** Retroactive eight-hat audit of the theme picker found no CRITICAL/HIGH issues; fixes: the keyboard Tab trap no longer lets focus escape the dialog, arrow keys now move focus without repainting the console (Space/Enter chooses, Home/End jump), each card has an accessible description and a visible focus ring, an open picker follows a theme changed in another tab, and an empty catalogue can no longer throw at boot. Tests grew from 15 to 26 (full reset, switching themes, storage failures, focus return, independent contrast calculation). Docs record the upstream commit the palettes were verified against. Deferred: hardcoded colours (#1322), lazy palette loading (#1323). **Operator note:** no manual step.

### Changed

- **Catalog rows with an unfinished game name are flagged and listed last (#1406).** Funcom ships some rows with a cut or placeholder name (`XX_Cut`, `PH_Stim Blueprint`, `NA_Quality Test Schematic`) or the untranslated string key (`CONTRACT_CONTRACTRAMIATONEMENTDETONATOR_NAME`). 46 such rows are in the catalog. They stay grantable by id, but the item list now returns them after the named items and each carries `placeholderName: true`, so a search shows real items first. Nothing is hidden or renamed. `Emote_Chestpump` is not flagged: the game removed its ability and animation in 1.6.0, so granting it gives an emote that does nothing. **Operator note:** no manual step.
- **Console image scan: one more libexpat advisory accepted (#1458).** `trivy-image-scan` began failing every PR on libexpat1 CVE-2026-137992 (denial of service via duplicate XML attribute declarations), reported `affected` with no Debian fix, so no version bump is possible. It is ignored until 2027-01-07 on the same reasoning as the earlier libexpat entries: the library is only a transitive dependency of the Python standard library and the console parses no XML. No operator action.
- **The Sietch Tabr story map has a name (issue #1401).** Game 1.6.0 adds the solo story map `SietchTabr` (`Standalone_Story_SietchTabr`); the Console showed its raw id. Both spellings now read "Sietch Tabr".
- **Catalog: seven missing stack sizes and two retired items (issue #1400).** `Polarcap_ColdProtection_Consumable_T2`, `HealthPack_Channeled_2`, `_3` and `_4`, `Halloween_Consumable` (20 each), `HalloweenCoin` (50000) and `SurveyProbe_1` (10) now carry the game's own stack limit from the 1.6.0 item tables, so a grant no longer puts the whole quantity into one row. `EventChoamCargo` (disabled in the game) and `Emote_SillySalute` (deprecated) are no longer offered.
- **Upstream sync to v1.4.71 (issue #1398).** Merges Red-Blink `135eff80` (2 commits after the previous sync): per-world Polar Sink controls (a Polar Sink card per running world on the Maps page with restart and stop for one world, restart all Polar worlds one at a time, per-world memory in `memory.sh` and `map-modes.sh`, restart-queue and restart-history support for those tasks) and the `VERSION` bump. The only conflict was the i18n source catalog, regenerated on the fork tree; the fork's strict restart-history read and Discord adapter apply task in the same files merged cleanly. **Operator note:** restart the Battlegroup once after updating so Polar Sink worlds register (upstream's instruction).
- **`T2MuaddibComponent` stack size is now 500, matching the game (#1394).** The catalog carried 1 from an operator statement on 2026-08-20; the game's own item table says 500, and the operator chose on 2026-12-01 to match it. A give or fill of this item now stacks like the game does. The two tests that pinned 1 and the two notes in `docs/console/base-inventory.md` are updated.
- **Upstream sync to `7daac2a8` (2 commits).** Home status refresh test wait and the translation catalog refresh for the Players badge changes; the catalog is regenerated on the fork's tree.
- **Upstream sync to v1.4.70 plus 42 commits (Polar Sink and game 1.6.0 support).** Merges Red-Blink `8689dba9`: the Polar Sink map (Live Map regions, camps, heat sources, POI layer, placeables, cooling systems, world scaling and registration when settings are saved), the 1.6.0 quests in the journey catalog, the Market Bot update for the expansion, experimental Tanks rebased for 1.6.0.0, the QA Tester login kept across Console restarts (sealed grant stored with the session), and one shared sidebar online-player count. Fork changes kept on top: the strict player tier still does not poll the server-wide online count, session restore keeps the second-factor and restricted-scope fields in its integrity tag, `/api/players` keeps its controller scoping (and now also answers `cache-control: no-store`), and logout destroys the session server side as well as ending the QA grant. Upstream also stopped relabelling every map when one map's partitions change (`0e2679a6`), which fixes #1386 at the root; the fork's own fix (#1387) is dropped in favour of it.
- **Upstream sync to v1.4.70 plus the game 1.6.0 item catalog (issues #1379, #1384).** Merges Red-Blink `cc4fd0ed` (6 commits after the previous sync): the 1.6.0 additions to the admin item catalog (401 new entries, 79 placeholder names replaced), `&` allowed in item ids (Building Sets packs such as "Duke Leto's Desk & Chair"), page tabs across multi-section pages (Settings now has General, Security, API & Integrations, Notifications and System tabs; the fork's Discord and two-factor sections sit on the Security and API & Integrations tabs), webhook map-instance events and role mentions, guild and map names in chat history, Market Bot listings in the folders the game uses, and Player Portal storage scoped to active owned bases. The fork's `stackSize` overlay on `admin-items.json`, and the strict restart-history read (an unreadable file does not move the webhook cursor), are kept. On top of that, 50 item names and 3 volumes now follow Funcom's release (Steam build 26983797) instead of the public test client. `MTX_Neut_DesertMechanicSet02_Patent` and the Muad'Dib corpse stack of 1 are left as they are on purpose (pinned by tests).
- **Upstream sync to v1.4.69 (issues #1357, #1358).** Merges Red-Blink v1.4.69 (11 commits after the previous sync, v1.4.68+9): the Skin & Layout Studio (wand button in the console header: shell layouts, colours, typography, menu editing, custom dashboards, per-page widget layout, import/export; stored per browser, default unchanged), scheduled restarts that respect a manual battlegroup stop, the list of services a server-settings save will restart plus save progress that survives navigation, Regis Tanks staying enabled across compatible game updates, and theme/skin fixes. Fork-specific resolutions: custom skins, custom dashboards and the Skin Studio are offered to operator tiers only (player and observer sessions get the built-in menu); a custom menu and embedded dashboard widgets follow the same tier and permission rules as the built-in pages; **Access Control** and **Storage** are part of the skin's built-in page list so a custom menu does not drop them; the two-factor, Discord OAuth and Discord bot settings are layout widgets, while recovery codes and the two-factor notice stay outside every widget so no layout can hide them; under a custom skin both appear at the two-factor card's place and newly issued codes are scrolled into view, and the Harkonnen preset menu files Storage under Sector Control and Access Control under Core Infrastructure. **Operator note:** no manual step.
- **Upstream sync to v1.4.64 (issues #1315, #1314, #1307, #1306).** Merges Red-Blink v1.4.64 (2 commits after the previous sync): the Regis Tanks rebase for Funcom build 2181988 (new `patches/experimental-tanks/2181988/`, tank module-id scoping tests, a `.trivyignore-fs.yaml` entry) and the `VERSION` bump. Clean merge, no fork-specific resolutions. **Operator note:** no manual step; the Tanks patch is opt-in.
- **Console image: zlib1g CVE-2026-76844 accepted with an expiry (#1301).** A new HIGH advisory (heap overflow in `gz_write()` after a failed write) started failing the image scan on every PR. Debian trixie has no fix (only sid), so it is ignored until 2027-01-07, the standing re-triage date; the console does not use zlib's gz* file API. No operator action.
- **Player tier may suggest translation corrections, matching upstream.** The default `player` policy now grants `community:suggest-translation`, the same grant owner, admin and moderator hold, and the player route allowlist admits exactly `POST /api/i18n/suggestions` (still CSRF-checked by the handler). It is the only write a player can make; every other non-GET route stays closed. **Upgrade note:** an install whose saved `iam-policies.json` has a `player` document must add `community:suggest-translation` (or delete that document to take the defaults), otherwise players cannot submit suggestions.
- **Console image: Docker CLI 29.9.3 and Docker Compose v5.7.0, one libexpat advisory accepted (#1297).** The image scan failed every PR on the Go standard library finding CVE-2026-111943 (fixed in Go 1.26.10). Docker CLI 29.9.0 -> 29.9.3 and Compose v5.5.1 -> v5.7.0 are both built with Go 1.26.10 and scan clean (checked with trivy on the downloaded binaries; checksums updated for amd64 and arm64). libexpat1 CVE-2026-113351 has no Debian fix and is ignored until 2027-01-07 (same transitive pyexpat reasoning as the earlier entries). No operator action; the console image is rebuilt on the next `dune update`.
- **Player tier no longer shows a PvP view it cannot open (#1276, v1.4.61 sync review).** `GET /api/players/list-settings` reports `pvpVisible: false` to a player session instead of running the combat-availability lookup, because `/api/players/combat` is closed to that tier and the toggle led to a 404 banner. The Players total-count shortcut now also requires an unscoped query explicitly, and the player-route pins list the new combat, realtime and combat-state routes.
- **Upstream sync to v1.4.61 (issues #1288, #1085).** Merges Red-Blink v1.4.61 (11 commits after v1.4.60): recorded PvP history and Console leaderboards, hiding the PvP view for PvE-only battlegroups, `realtime.health`/`realtime.objects` addon bridge actions and the optional Realtime Data position agent (Settings), German catalog refinement with lazy seed indexing and fail-closed cache/replay validation, container/PostgreSQL/RabbitMQ/Console API streaming and caching tuning, readiness recovery after log rotation, RabbitMQ cache keys derived from credential revisions instead of the password, and the Regis Tanks rebase for game build 2173753. Fork-specific resolutions: the Players page total-count fast path is used only when the query is unscoped, so a player-tier scope still counts only its own characters; the Discord, auth RFC and write-bridge docs keep the fork's accurate versions (upstream marked them historical because upstream has none of those features); `docs/console/API-REFERENCE.md` keeps the fork's rows and gains upstream's new realtime-agent and routine-source rows; the public translation source catalog was regenerated. Upstream's new `i18nService` test submits suggestions as the old `observer` tier, which the fork aliases to the strict player tier (no `community:suggest-translation`), so the fixture uses a moderator session. **Operator note:** no manual step; the new Realtime Data agent is opt-in.
- **Player tier sees its own bases, vehicles and storage, server health, and no Live Map (#1276).** The default `player` policy now also grants `server:read`, `bases:read`, `vehicles:read` and `storage:read`, capped by `playerTierGate.js` and narrowed by a deny-by-default route allowlist (`console/api/src/playerOwnedScope.js`): `GET /api/bases`, `/api/vehicles`, `/api/storage` return only assets the linked character owns at permission rank 1 (not co-owned, not associate), with other players' names removed and the caller's own name shown as "You"; `/api/server/status` is reduced to overall state, title, region, mode, population and per-map status (host performance and restart history stay closed to players); vehicles are listed only while the player holds rank 1; the by-id player `vehicles`/`bases` sub-resources are forced to owner-only. The console shows players a read-only Home, Players, Guilds, Bases, Vehicles and Storage, never renders the first-run setup wizard for a tier without `setup:read` (previously a 403 on `/api/setup/state` fell through to the wizard), and stops polling operator endpoints for them. **Upgrade note:** an install whose saved `iam-policies.json` has a `player` document must add the four grants (or delete that document to take the defaults), otherwise players keep seeing only Players and Guilds. A chest's contents are not exposed (`/api/storage/<id>/items` stays closed). The 8 new UI phrases are tracked in `console/web/scripts/translation-pending.json`.
- **Upstream sync to v1.4.53 (issues #1257, #1258).** Merges Red-Blink v1.4.53: responsive Console layout (compact setup navigation, mobile settings tabs, tables and map controls fit available space), shared in-flight and batched read-only bridge polling (audit rows for read-only bridge actions are batched; state-changing and failed rows stay synchronous), a schema lookup cache invalidated by DDL, and Tank-aware auto-update (`updateConsole`, `manageTanks` on `POST /api/updates/auto-game`). Fork-side resolutions: `db.js` transactions both invalidate the schema cache and keep `transactionError`; web dependencies stay on the fork's newer pins. No operator action required.

- **Upstream sync to v1.4.52 (#1244).** Merges Red-Blink v1.4.52: map readiness no longer misreads stale Docker log windows (`farm-readiness.sh`, `filter-container-logs.py`), base-owner labels match the permission roster identities, the experimental Regis tank patch is rebuilt for game build 2162777, and the admin item catalog gains the Ixian Icon building unlock. One conflict, `runtime/data/admin-items.json`: kept this fork's per-item stack limits (#1217) and appended upstream's `MTX_IxianTotem_Patent`. No operator action needed.

- **Web test tooling: vitest and @vitest/coverage-v8 5.0.4** (#1241, replaces Dependabot #1213). The coverage package requires an exactly matching vitest, so both move together. Dev tooling only; no shipped code changes. Web suite 1641/1641 with and without `--coverage`.

- **Upstream sync to v1.4.51: operator-facing changes (PR #1226, issues #1227, #1230).** (1) The character-transfer settings endpoint is now synchronous: it returns `200` and applies the values without restarting maps, instead of `202` with a restart task. If Director does not confirm, it returns `503` *after* the INI has been written, so the new values are on disk and take effect at Director's next restart. Clients that expect `202`/`task` must be updated. (2) New `realtime:*` permissions exist only in the default `admin` policy. Installs with a saved `runtime/generated/iam-policies.json` get `403` on `/api/realtime/*` for admins until the scope is granted in the IAM editor (fails closed). (3) New optional `DUNE_REALTIME_AGENT_URL` (empty = `http://127.0.0.1:8796`) and a `:z` SELinux label on the repo mount in `docker-compose.web.yml`. (4) This fork keeps always-Secure cookies; upstream's `ADMIN_SECURE_COOKIES=0` default is not adopted. (5) Fixed: `ADMIN_AUTH_DISABLED=1` with a reviewed `DUNE_CONFIGURED_ADMIN_ALLOWED_IPS` no longer trips the startup guard (the allowlist is now resolved before the guard runs), and `/api/setup/state` now receives the caller's address like `/api/settings`. The Discord player-link tables move from the `dune` to the `console` schema on first start (forward-only; old tables are kept). Docs reviewed: this file and `docs/console/API-REFERENCE.md`.

### Fixed

- **Collapsing the Discord Bot card no longer discards the one-time token (#1395).** The card unmounted its section on collapse, and the server never shows the token again. The section now stays mounted, hidden, while a token is on screen, and shows it again when the card is expanded.
- **Postgres exporter no longer fills the Postgres log with `permission denied for function pg_ls_waldir` (#1391).** The metrics stack's `dune-postgres-exporter` runs as the game DB role, which cannot call `pg_ls_waldir()`, and its default `wal` collector asked on every scrape. The collector is now off (`--no-collector.wal`); no dashboard or alert uses the WAL metrics. Apply with the next metrics stack recreate.
- **Deep Desert PvP/PvE labels survive another map gaining or losing a partition (#1386).** Adding or removing a partition on any other map no longer resets the Deep Desert `PvE` / `PvP` labels to `DeepDesert_0` / `DeepDesert_1`. The partition scripts no longer call `dune.update_partition_labels(true)`, which relabelled every map; a new row gets its native label from the insert trigger and a single-partition reset recomputes only that row (Red-Blink `0e2679a6`, merged in the upstream sync). Reproduced offline against a restored production backup before the change.

### Security

- **Console image: four HIGH findings with no available fix accepted again until 2026-12-08.** libsqlite3-0 (CVE-2026-119374, CVE-2026-119379), libexpat1 (CVE-2026-115506) and `golang.org/x/net` inside the Docker Compose plugin (CVE-2026-78661). Their acceptance expired on 2026-11-25; the reasoning and its limits are recorded in `.trivyignore` (standing re-triage: #1180). These flaws remain in the shipped image until a fixed package or Compose release exists.
- **Console image: libzstd1 upgraded to the fixed Debian package (CVE-2026-124851, #1361).** The image build now upgrades `libzstd1` from `1.5.7+dfsg-1`, which the `node:24-trixie-slim` base image still carries, to the fixed trixie-security package (`1.5.7+dfsg-1+deb13u1`, DSA-6657-1), the same targeted `--only-upgrade` used for `zlib1g` and `libpcre2-8-0`. No new setting; the change takes effect when the Console image is rebuilt. The other four findings the image scan reported have no usable fix and are accepted for now (see the entry above). Docker Compose stays at v5.7.0: no release up to v5.8.1 is built with the fixed `golang.org/x/net` 0.62.0.
- **Web test tooling: `undici` 8.11.2 -> 8.12.3 (dev dependency of `console/web`, GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472, GHSA-xjj6-f33q-929c).** The advisories appeared after the last green run and failed the `osv-scanner` gate on every PR. Lockfile-only change (transitive, not in `package.json`), via npm 11; web tests 1641/1641 and `tsc` clean. Dev dependency only, nothing ships in the Console image.

- **Upstream sync to v1.4.51: CI gate fixes.** `runtime/public-probe` moves to Go 1.26.10 (GO-2026-6809, crypto/x509). The Console image's prebuilt `docker` CLI and compose plugin still carry a Go < 1.26.10 stdlib (CVE-2026-111943); accepted in `.trivyignore` with a short expiry (2026-11-04, awaiting upstream releases; reachability not analysed, see the entry; tracked in #1180). `console/web` moves Vite to the 8.3.x line (`^8.3.3`, locked 8.3.5) for GHSA-587h-7wmj-h5pm, GHSA-698v-4r3x-3vcv and GHSA-r825-w8mm-5pxw. `test-overland-dynamic-allocation.sh` now extracts `director_logs_available`, which this fork's `scan_travel_demand` calls. Operator-visible: rebuilt images only. Docs reviewed: this file.
- **CI scan gate: accepted CVE-2026-78669 (golang.org/x/net and Go stdlib inside the bundled Docker Compose, no fixed release) (#1199).** `trivy-image-scan` began failing on every PR when this HIGH (HTTP/2 SETTINGS flood denial of service) was published. The newest Compose release, v5.6.0, is still built with Go 1.26.8 and embeds x/net v0.58.0; the fix is on Compose's `main` branch but in no tag. The image only runs `docker compose` as a local CLI plugin against the Docker socket and never serves HTTP/2. Recorded in `.trivyignore` with the triage and the same `exp:2027-01-07` re-triage date as every other entry; drop it when a fixed Compose ships. No operator action.
- **System-backup import refuses a tar with too many members (#1133).** The wrapper bundle only ever holds the archive and its sidecar, but `readTarMemberIndex` walked every 512-byte header synchronously with no member cap, so an authenticated `backups:import-system` caller could freeze the Console event loop for every user with a crafted upload of empty members. It now refuses more than 8 members. No operator action. New test in `systemBackupImport.test.js`.
- **A saved iam-policies.json no longer leaves `admin` able to download, import or restore system backups (#1117).** A saved policy replaces the defaults wholesale, so an install that had ever saved its policy never received the three `admin` Denies added with the system-backup feature and kept admin's `backups:*` allow, i.e. a route to every credential the owner has. On load the console now adds the shipped Deny for `backups:download-system`, `backups:import-system` and `backups:restore-system` to a saved `admin` tier unless that tier already denies them or names one in an Allow by exact name (your explicit choice is kept). A startup notice lists what was added; saving the policy from Settings persists it. dune-dev and dune-prod had no affected saved policy. New tests in `policy.test.js`.

### Added

- **Grant All on the Crafting, Research, Building Sets, Customizations and Skills tabs (#1235).** Setting up a restored or transferred character used to mean one click per recipe, research key or building set. Per-item clicks are unchanged; each tab now also has a bulk button. **Crafting and Research: Unlock All** are all-or-nothing, need the player offline, take a full database backup first and ask for a typed confirmation on the API (`UNLOCK ALL CRAFTING RECIPES`, `UNLOCK ALL RESEARCH`); research also unlocks each key's linked recipe or building set, skips group markers (they cannot be unlocked directly) and any building key the player has no building progression for, naming both in the result, and an existing recipe keeps its own quality and use count. **Building Sets: Grant All** needs the player offline (for an online player it would be one `dune` command per set, which can outlast the request; give sets one at a time instead), delivers every set the player does not own or have pending, skips experimental sets (they can remain ordinary inventory items), continues past a failure such as a full inventory and lists what did not arrive; it is not all-or-nothing. **Customizations:** the existing "Grant All Sets" is renamed "Grant All Customizations". **Skills: Grant All** raises every skill to its maximum rank immediately (no separate save), only while the player is online and their current skills loaded, skips skills already at maximum, discards any unsaved skill edits (the confirmation says so), shows progress and, if a skill fails, stops and says how many were applied; running it again continues with the rest. New routes `POST /api/players/{id}/crafting-recipes/unlock-all`, `research-items/unlock-all` and `building-unlocks/grant-all`, all under the existing `players:grant` permission. No operator action; no schema change. Tests in `db.test.js`, `adminCatalog.test.js`, `actionSplits.test.js` and the web `BuildingUnlocksTab`, `CustomizationsTab`, `CharacterAdminUI.skills` and `CharacterAdminUI.unlockAll` suites.

### Fixed

- **The Live Map, blueprint export and Storage panel (and the Bases list, which main already restricted) no longer name a shared-access holder as the owner (#1232).** The owner was "the lowest-ranked permission holder whose account has a `player_state` row". When the real rank-1 holder cannot be resolved (typically after a character transfer, where the permission rows still point at the old controller), the next rank, a rank-2 shared-access holder, was shown as owner, while other views showed the real owner or a blank. The owner is now strictly the rank-1 holder and is blank if that holder cannot be resolved; this covers every owner lookup, including the storage and vehicle owner columns. The permission roster still lists everyone. The Player Portal now lists such a base as "Shared" for its rank-2 holder rather than "Owned". The underlying orphaned rows are tracked in #1233. No operator action; a base that was showing a rank-2 name as owner will show a blank owner until its permission rows are repaired. A new test in `db.test.js` fails if any owner lookup lacks the rank-1 restriction.

- **Bases table: an unresolvable co-owner/associate shows as "Unknown player <id>" instead of a blank chip (#1249).** Since the v1.4.52 roster-identity change (all left joins) a `permission_actor_rank` holder that matches no `player_state`, `encrypted_player_state` or `actors` row survived the query with an empty name, so Shared With rendered " (Co-Owner)" and two such holders at one rank shared a React key. The aggregation now falls back to `Unknown player <player_id>`; the API shape is unchanged.

- **Flaky `api-tests`: ten integration tests no longer derive their console port from the process id (#1245).** `addonSchedulerBridge`, `authHashCompatibility.integration`, `characterTransferSettingsHttp`, `consoleAccess.integration`, `hardwareStatusBridge`, `bridgeActionDispatch`, `baseContainerMutationRoutes.integration`, `systemBackupImportRoute.integration`, `systemBackupRestoreReceipt.integration` and `setupStateFreshHost.integration` picked a port as `<base> + process.pid % N` (or `(process.pid + k) % N`), which can land on a port another test (or the OS's ephemeral range) is using; the console then exited at once or another server answered, failing `main` CI at random. They now ask the OS for a free port. Test-only change, no operator impact.

- **An addon item reward now reports what a clamped grant actually gave (#1220, from the review of #1218).** A database grant (graded items, quality 1-5) is planned against the item's stack limit and the player's free slots and can come back clamped, but the addon delivery echoed the requested amount, so 100 `HealthPack_Channeled` (stack limit 20) with 2 free slots was recorded as 100 delivered when 40 arrived. The delivery result now carries `amount` as what was granted, with `requested`, `clamped` and the message. An unclamped grant reports exactly what it did before.
- **55 stackable items now have a `stackSize`, so a give or fill splits them like the game does (#1217).** Items with no catalogued limit got one row holding the whole quantity, past what the game allows: 120,000 `SolarisCoin` was one row, not 50,000 + 50,000 + 20,000. The limits are the game's own (the `DT_BaseItems_*` item tables, each row's `MaxStackSize`), checked against the 104 values already curated (103 identical; `T2MuaddibComponent` keeps its operator-stated 1). Covers `SolarisCoin` 50000, the welding wires 500, `HeavyAmmo` and `Ammo` 1000, the spiced foods 200, the healkit and heat packs 20, the Landsraad contract items 3 to 6, and the two components that had no external source. Items whose limit is 1 are left out on purpose.
- **`/profile` playtime no longer drops a just-finished session, and no longer reports an unlinked player as supported (#1208, from the review of #945).** Within about 10 seconds of a logoff, `player_state` already says Offline but the tracker has not yet closed the session, so the summary skipped the whole session; it now adds what the tracker's next tick will add (last observation minus session start). A `player_state.account_id` of 0 comes back from the driver as the string `"0"`, which passed the unlinked check and reported `capabilities.playtime: true` with 0 seconds; it is now compared as a number. Two new tests in `db.test.js`. No operator action.
- **Synced with upstream `6b2ea8f9` (7 commits after v1.4.48) (#1205).** Brings in native BattlEye control in Console settings, a read-only `dune console status`, a fix for Console updates after a root-run game update, and a character-transfer checkbox spacing fix. Merged as a real merge so upstream stays an ancestor. The new `consoleStatusScript.test.js` fixture now also copies `runtime/scripts/lib`, because this fork's `console.sh` sources `lib/console-secrets-env.sh` on the restart and reload paths (its restart/reload tests failed without it), and `test-console-reload-oauth-secret.sh` stubs `dune_persist_compose_project_name`, which upstream moved inside `restart_console` and `reload_console`. No operator action.
- **`link-check` no longer turns `main` red on `man7.org` timeouts (#1206).** `man7.org` times out from GitHub-hosted runners the same way `www.gnu.org` does, so it is now excluded at the call site in `ci.yml` as a known-flaky external domain rather than a dead link. CI only; no operator action.
- **Fixes from a second-opinion review of the audit window (#1197).** (1) A policy save now writes the file *before* it is enforced; if the write fails the save returns `500` and the policy in force is unchanged (it used to go live in memory and revert at the next restart). (2) A saved `iam-policies.json` whose owner policy does not allow `settings:write` is no longer loaded (the defaults are used and the startup log says why), so a hand edit cannot lock everyone out of the policy editor. (3) `If-Match: "*"` (quoted) is an ordinary tag; only a bare `*` is the wildcard, and the audited value is cut to 64 characters. (4) The Settings policy editor: a failed save no longer disables Save until you edit the text; the error names the tier and is shown even if you switched tier; switching tier clears a stale error; "Show current policy" keeps keyboard focus; a typo is fixed. (5) The autoscaler's Survival_1 target refresher bounds its query (default 10 s, `SURVIVAL_TARGET_QUERY_TIMEOUT_SECONDS`), the Hagga consumer ignores a target file older than `SURVIVAL_TARGET_MAX_STALE_SECONDS`, and the three `SURVIVAL_TARGET_*_SECONDS` settings are validated. (6) The Docker CLI and Compose downloads in `console/api/Dockerfile` are https-only and pinned by sha256 per architecture; the download guard test now also covers Dockerfiles and absolute-path `curl`, ignores a checksum that can fail (`|| true`) or is named only in a comment, rejects `curl -k`, and tests itself against fixtures. (7) Every `.trivyignore` entry now expires on 2027-01-07 (the #1180 re-triage date); the 53 older entries were given that date without a fresh triage. (8) A `.gitleaks.toml` note claimed no tracked file had ever contained two dropped placeholder values; that cannot be checked, so it now says only that the scan passes without them. One reviewer finding (a down log follower triggering a Director restart in `scan_director_browser_state`) was checked and rejected: that scan already returns early when the follower is unavailable. No operator action; the console image is rebuilt on the next `dune update`.
- **Two admins saving the IAM policy at nearly the same time can no longer overwrite each other (#1193, residual of #1184).** `PUT /api/settings/iam/policy` replaces the whole store, and the editor's re-read before saving only shrank the window to one request. `GET /api/settings/iam/policies` and the save response now return a `revision` (sha256 of the policy store the Console is enforcing); a save that sends it as `If-Match` is refused with `409` and the current policies if the store changed in between, writes nothing, and is audited as `iam.policy-conflict`. The Settings editor re-reads the store before saving and, if the tier you are saving was changed by someone else since the page showed it, sends nothing and tells you (with a "Show current policy" button); otherwise it sends the revision it just read, so a save that loses a race in the remaining moment is refused with `409` and your text is kept. A save without `If-Match` behaves as before, so scripts and older clients are unaffected; an empty `If-Match` is refused with `400`. No operator action.
- **Console image: Docker CLI 29.9.0, and four new advisories accepted with an expiry (tracked in #1180).** The image scan started failing on advisories published after `main`'s last green run, on every PR. Bundled Docker CLI 29.7.2 -> 29.9.0, which has no HIGH/CRITICAL finding (so its old ignore block is removed). Docker Compose v5.6.0 is the latest release and is still built with Go 1.26.8, so its two stdlib advisories (CVE-2026-78667, CVE-2026-97031; fix is Go 1.26.9) and two Debian libgnutls advisories with no trixie fix (CVE-2026-88647, CVE-2026-88648) are ignored until 2027-01-07, the standing re-triage date. The gnutls exposure was not analysed. No operator action; the console image is rebuilt on the next `dune update`.
- **Final code-review fixes after the sync and audit remediation (#1181-#1187, #1190).** (1) `dune console reload` falls back to the running Console's OAuth secret only when the secrets store *failed* to answer; an answer of "not configured" (the operator removed the secret) is honoured, so a removed credential is no longer revived in plaintext. (2) The four log-reading autoscaler scans that still had no follower guard (`scan_proactive_hagga_handoffs`, `scan_deepdesert_loading_responses`, `scan_rejected_story_returns`, `scan_travel_demand`) now defer when the Director log follower is down, and every deferring scan gives its interval back so the next pass retries at once; `scan_travel_demand` no longer prints a warning every two seconds for the whole outage. (3) Stopping the autoscaler stops the Survival_1 target refresher before removing the cache files, so the cache directory is not left behind. (4) The IAM editor saves on top of the store as it is at save time (not the copy loaded when the page opened), which narrows, but does not remove, the chance of overwriting another admin's change to a different tier (the API replaces the whole store), and the "Saved. The shipped Deny was also added..." note goes away when another policy is shown. (5) Two notes I had written were wrong and are corrected: the `Ensured ... bindings` number in `repair-chat-exchanges.sh` counts bindings checked, not repaired, and the `.gitleaks.toml` change record no longer prints the literal it claimed was gone. (6) The offline-player recovery for completed credits story maps in `scan_rejected_story_returns` is database-only and keeps running while the log follower is down; only its log read is skipped (#1190). (7) A policy save that finishes after the operator switched to another tier no longer writes the saved tier's statements and note under the tier now on screen (#1190). No operator action.
- **The IAM policy editor's Save now works (#1179).** It sent `POST /api/settings/iam/policy` with a one-tier body; the only route is `PUT /api/settings/iam/policy`, which takes the complete policy store, so every save from the Settings page failed with "Failed to save policy" and nothing was written (since the editor was added in `acc8e7fa`). It now PUTs the complete store, adopts the policy the server enforces (which may include a shipped Deny the save added, and says so), and shows the server's reason when a save is refused. Until now the only way to change a policy was to edit `runtime/generated/iam-policies.json` or call the API directly. No operator action.
- **The Settings page now says when a saved policy had Deny rules added at load, or kept a system-backup Allow (#1160).** The #1117 fix re-adds the shipped system-backup Denies to a saved `admin` policy, but the only notice was a line in the container log, so an admin saw an unexplained 403. `GET /api/settings/iam/policies` now returns `notices`, and the IAM policy editor shows a banner for the added Denies and a warning for an exact-name Allow that kept a Deny away (the Console also logs that case at startup). Saving the policy clears the first. A save now applies the same reconcile as a load (previously a save stored the document as sent, so removing the exact-name Allow the warning tells you to remove left the Deny out until a restart), and returns what it added. No operator action.
- **The Bases and Vehicles loading and "more than can be listed" notices are now marked as status regions (#1166).** The player Bases and Vehicles tabs showed "Loading ..." and the red "some bases/vehicles may be missing" notes only visually; both are now `role="status"`. Whether a screen reader announces a status region that appears together with its text varies by reader; a permanently mounted region whose text changes is the more reliable form and is a larger restructure of both tabs, not done here. The Bases warning's logic was checked and is correct: a player's list is requested unpaginated (5000 rows), so `totalCount > rows.length` means the server really holds more. No operator action.
- **More of the autoscaler, chat-binding and probe code is now covered by CI (#1162).** `tests/deepdesert-allocation.test.mjs`, which the v1.4.47+ sync extended for the Director log refactor, was run by no CI job and now is. New edge-case tests (`tests/test_autoscaler_cache_and_plan_edges.py`) pin the 200-per-batch chunking of the chat-binding plan, its input validation, and that Docker's nanosecond log timestamps are kept by the Director log cache (a Python that could not parse them would silently cache nothing). The public-probe test now also fails if the Dockerfile's Go tag and `go.mod` drift apart. Test-only; no operator action.
- **The autoscaler no longer exits when the Director log-cache follower is down, stale or not yet connected (#1156).** Since the v1.4.47+ sync the autoscaler reads Director logs through a cache follower. Three scans (`scan_igwo_unavailable_maps`, `scan_stale_server_state`, `scan_unscoped_stale_server_state`) read it inside a command substitution under `set -euo pipefail`, so a failing reader (follower not yet connected, Director just replaced, heartbeat older than 15s) ended the whole autoscaler and the container restart-looped, taking every scan and heal down with it. They now defer like `scan_director_browser_state` does, and a read that fails mid-scan counts as no evidence. No operator action.
- **`dune console reload` now says when it falls back to the running Console's hosted-bot OAuth secret, or has none to give (#1157).** The #1118 fix recreated the Console with the secret taken from the container being replaced whenever the age-encrypted secrets store could not be read (always the case inside the detached reload helper). That fallback was silent, so a secret rotated or revoked on the host could be revived unannounced, and a reload with no secret anywhere reported success while hosted-bot OAuth stopped. It now prints a warning (never the value) in both cases and stays silent for installs that never configured the secret. The warning is printed by the reload command, so it is visible when `dune console reload` is run on the host; a reload started from the Settings page or the restore wizard runs the same command in a detached helper container, where the line goes to that helper's log (`docker logs`), not to the page. While the Console runs after such a reload, the secret is plaintext in its environment, as after `dune console restart`. The reload test also now fails if the container is removed before its secret is read. No operator action.
- **`trivy-image-scan` no longer installs trivy by piping `install.sh` from the `main` branch into a shell (#1158).** The job fetched a mutable script with no checksum on a required gate, while every other tool install in `ci.yml` pins a release and verifies a sha256. It now uses the same pinned `v0.73.0` tarball and checksum as the `security-checks` job, every download in the workflow also restricts redirects to https (`--proto-redir '=https'`), and a new static test (`tests/ci-download-hardening-test.sh`) fails on any piped installer or unverified `curl`/`wget` download in any workflow file, and fails if it scanned nothing. CI-only; no operator action.
- **Importing a system backup tar with too many members now says what is wrong and what to do (#1161).** The member cap added in #1133 refused with only "The upload contains too many tar members." The message now states the limit (8) and that a bundle holds just the backup archive and its `.yaml` metadata file, and tells the operator to upload the archive on its own or re-create the bundle with those two files. The cap itself is unchanged. No operator action.
- **The Hagga handoff stream no longer grants players a Survival_1 endpoint that went stale after a Director restart (#1163).** The v1.4.47+ sync replaced the `docker logs -f` pipe that fed `follow_director_hagga_handoffs` with a long-lived log-cache stream. The old pipe ended whenever Director restarted, which refreshed the Survival_1 target (partition, port, IP) it handed to players; the new stream does not, and a Director restart also restarts Survival_1. The target is now kept in a small file that its own follower loop refreshes every 5s (`SURVIVAL_TARGET_REFRESH_SECONDS`), independent of how long a pass of the autoscaler's main loop takes, and the consumer re-reads it for every event. With no ready Survival_1 the event is skipped instead of answered with a stale endpoint; a database lookup that fails (as opposed to finding no server) keeps the last good target for up to 60 s. No operator action.
- **The autoscaler removes Director log cache directories left behind by a killed process (#1164).** `runtime/generated/director-log-cache.*` (mode 0700, up to ~10 minutes of Director log lines) was removed only by an EXIT trap, which a SIGKILL, an OOM kill or a restart loop skips; nothing ever cleaned the leftovers. The autoscaler now removes, at startup, any such directory in which nothing has been written for 30 minutes. A live follower writes about once a second, symlinks are skipped, and the running process's own directory is never touched. No operator action; existing leftovers are removed on the next autoscaler start.
- **`dune console reload` (and the Settings restore wizard / `POST /api/console/reload`) no longer drops the hosted-bot Discord OAuth client secret (#1118).** `reload_console()` recreated the Console without resolving the secret, so for an operator who had run `cleanup-legacy` the new container started with it empty and hosted-bot OAuth silently stopped. It now resolves the secret like `restart_console()` does and, because the detached reload helper cannot read the age identity (the resolver fails closed there), falls back to the value in the container being replaced. A resolver failure no longer aborts the reload. No operator action.
- **`runtime/public-probe` moves to Go 1.26.9 and `golang.org/x/net` v0.60.0, clearing govulncheck advisories GO-2026-6612, -6613 and -6617 (#1152).** The HTTP/1 and HTTP/2 `net/http` server bugs have no Go 1.25 backport, so the probe image and `go.mod` move to the 1.26 line. libexpat1 CVE-2026-77214 (no fixed Debian trixie package exists) is added to `.trivyignore` with its exposure triage. No operator action: the probe is rebuilt with the console image on the next update.
- **The `security-checks` CI job scanned nothing on pushes to `main`, and its trivy step could never fail (#1144).** On a push to `main` the changed-file set is empty (HEAD is the base), so gitleaks scanned ~0 bytes and trivy printed `SKIP: no changed files` on every merge; the hourly monitor had flagged this in every run. `tests/security-pr-checks.sh` now has `SCAN_MODE` (`changed` for pull requests, `full` for every other trigger: it scans all tracked files and refuses to report a clean scan of nothing), and trivy now runs with `--exit-code 1` (it exits 0 on findings by default, so a planted root Dockerfile used to pass). The first full-tree baseline found 0 gitleaks findings over 2,758 files and 4 known trivy findings (three DS-0002 and one DS-0029), accepted by path with a justification and an expiry in the new `.trivyignore-fs.yaml`. Operator-visible effect: none at runtime; contributors may now see `security-checks` fail on a PR that adds a Dockerfile without a `USER`. Docs: `docs/security/ci-security-tooling.md`. (Follow-up from review: the whitespace/conflict-marker `git diff --check` runs in both modes, so pushes to `integration/**` and `release/**` are still checked.)
- **A root-owned `restart-history.jsonl` no longer breaks the Restart history route (#1132).** The new generated file was missing from the console's root-ownership repair list, so a console that had once run as root left it unreadable to later non-root runs and `GET /api/server/restart-history` returned 500. The file is now in the repair list, and an unreadable history file reads as empty instead of throwing. No operator action. New tests in `restartHistory.test.js`.

### Changed

- **Fork re-synced with upstream through `3e4f94ba` (13 commits after `v1.4.47`), still a real merge (#1147, #1150).** `upstream/main` is again an ancestor of `main`. What operators get:
  - **Autoscaler chat repair and Director log overhead reduced (upstream `e86f75e3`, `3e4f94ba`).** One follower now reads `dune-director` logs into a private SQLite cache under `runtime/generated/director-log-cache.*` (mode 0700; the cache is cleared when Director is replaced) instead of every scan running `docker logs`, and the stream consumers survive reconnects. Chat resources are inspected every 300 s and only *missing* queue bindings are repaired, in batches of 200. Two new optional `.env` values, both in seconds and applied when the Autoscaler is recreated (`dune autoscaler start`): `DUNE_AUTOSCALER_CHAT_EXCHANGE_REPAIR_SECONDS` (default 300) and `DUNE_AUTOSCALER_CHAT_EXCHANGE_REPAIR_TIMEOUT_SECONDS` (default 60). Nothing to do on upgrade; defaults apply. The follow-up fixes for this code are #1156, #1163 and #1164.
  - **Players tab access filter and CI scanners, upstream's final form.** Red-Blink merged this fork's #254 and #255 after their review rounds, so the merge took upstream's versions: focus returns to the Permission select after a level change, the Bases loading header matches the loaded one, a capped player-bases list warns that some bases may be missing, and the scanner checks also see renamed files and verify real scanner failures.
  - A `source-map-js` dependency bump (web build only).
- **`repair-chat-exchanges.sh` now documents what it guarantees (#1165).** Comments only, no behaviour change: bindings are planned then applied in batches of 200; the `Ensured ... bindings` lines are printed only after every batch succeeded, but the number is how many bindings were checked, not how many were repaired (a run with nothing missing still prints it); a rejected binding makes the script print one warning and exit 1 before any summary while the rest of its batch is still applied and the next pass retries; the exchange delete-and-redeclare step has no dry-run and is not transactional.
- **Fork synced with upstream `v1.4.47` (was `v1.4.34`), landed as a real merge (issue #1085).** `main`'s history was severed from upstream's by earlier squash-style syncs, so a plain `git merge upstream/main` three-way-merged against a 2026-06-22 base and produced 309 conflicts. This sync instead used upstream's `v1.4.34` tag -- the content the previous sync (#985) landed -- as the merge base, which leaves 27 genuine conflicts. The result is committed as a normal two-parent merge of `origin/main` and `upstream/main`, so `upstream/main` is now an ancestor and the next sync is an ordinary `git merge upstream/main`. Brings in system backup/restore and the first-run wizard restore path, base backup export/import, restart history, experimental Tanks, server-startup control, the Postgres-over-TCP transport and the Spice Fields tab, among others. Conflicts resolved by keeping both sides where both added something (fork Discord/TOTP/hosted-bot routes and upstream's new routes), and by taking upstream's version where it is the evolved copy of work this fork contributed (Spice Fields #230/#231, autoscaler story-return recovery). Fork-only items preserved: `runtime/secrets/discord-adapter-token.txt` in `local_state_paths()` so a self-update still backs it up, the `PUBLIC_EXACT` enrollment-route list in `rbacParity.test.js`, and the `controllerIds` player scoping alongside upstream's `inactiveWeeks` filter. Follow-ups made necessary by the merge: three new upstream routes documented in `docs/console/API-REFERENCE.md` (`restart-history`, `server-startup`, `experimental-tanks`), `lib/ports.sh` added to the `test-secrets-stage3.sh` fixture, and the duplicate `ApiError` class removed from `console/web/src/api/client.ts`.
- **Spice Fields settings now live in their own tab, not under Custom Settings.** Upstream's `8eb6715c` (v1.4.37) moved the section this fork's earlier entry below describes; the sync takes upstream's layout. The older entry is kept as history and is no longer accurate about location.

### Fixed

- **Players tab: Bases and Vehicles get an Access filter (Owned by default), plus UX fixes.** The per-player Bases and Vehicles tabs gain an Access dropdown: Owned (default), Co-owner, or All (owner, co-owner, associate; guild/public piece access is per-piece, not per-player, and is not listed). The filter is applied server-side via a new optional `?access=owner|coowner` query parameter on `GET /api/players/:id/bases` and `/vehicles` (additive; omitted means all, so older clients are unchanged). Base piece/placeable totals describe the selected set. The players table leads with character name and status (DB Player ID moved right), shows "N of M players shown" when filtered or when inactive players are hidden, explains a disabled status filter, and reports a failed profile load instead of failing silently. The per-player vehicles list hides its Access/Owner columns unless "All" is selected and warns if the server list was truncated, the player admin section buttons expose `aria-pressed` instead of a half-implemented tab role, the inventory edit button uses a pencil icon, and the result banner says "Result" rather than "Mutation Result.". UI-only; no API, schema or operator action.

- **Discord adapter migration no longer fails on a real Postgres (Core#1095).** The stale-link cleanup at the end of `migrateDiscordAdapterSchema()` compared `ps.player_controller_id::text` with an unqualified `player_controller_id` that bound to `dune.player_state`'s bigint column, so every `players/*` and `guilds/*` adapter route returned `500 operator does not exist: text = bigint` before any permission check. The outer link table is now aliased and referenced as `l.player_controller_id`. Operator note: this cleanup has never run successfully against a real database; on first run it removes link rows whose character no longer exists in `dune.player_state`. Take `dune db backup` first if you want a restore point. New test `discordAdapterMigrationSql.test.js` fails on the old SQL.

- **A queued or map-down vehicle delete no longer destroys a Stored-for-Recovery vehicle while its owner is online (#1134).** `deleteVehicleCompletely` skipped the owner-online check on the queued path, so a delete queued before the vehicle went into recovery was applied on the next map stop even with the owner logged in, removing the vehicle and its cargo. The same owner-offline rule as the stored-vehicle override now applies there (any character on the owning account counts), and an online owner keeps the entry queued without using up its retry attempts. Pre-existing (present in upstream `v1.4.47`). No schema change or operator action; the entry applies at the next map stop after the owner logs out. New tests in `vehicleDelete.integration.test.js` fail on the old code.

### Security

- **The `player` tier is now strict and `observer` is removed (#1125, #1116).** `player` and the old `observer` both held server-wide read access to Players, Guilds, Bases, Storage, Vehicles, Blueprints, Exchange, Maps and more, so a player-tier console user could read other people's data. `player` now sees only their own characters and items and the guild they belong to. The default `player` policy grants only `players:read` and `guilds:read`, and a second gate (`playerTierGate.js`) enforces ownership on `/api/players/**` and `/api/guilds/**` and caps the tier at those two actions even if a saved `iam-policies.json` grants more; the guild list and its totals are scoped, members show name and rank only, and other players' ids answer 404. **Operator upgrade note:** anyone who signs in with the `player` or former `observer` tier loses Bases/Storage/Vehicles/Maps/etc. and sees only their own data (grant broader access to `moderator`). `observer` is aliased to `player` everywhere (old sessions, signed handoffs from an older bot, and a saved `iam-policies.json` that still has an `observer` document, which loads with that key dropped and your other tiers kept), so nothing locks out on update. The Discord adapter's own role-tier label `observer` and `DISCORD_OBSERVER_ROLE_IDS` are unchanged (wire contract with the bot; follow-up). New tests: `playerTierGate.test.js`, policy and handoff tests.

- **Player-tier sessions can no longer list every player (#1116).** `GET /api/players`, `/api/players/online` and `/api/players/search` returned the whole player list, and an unscoped `totalPlayers`, to a player-tier session that had no linked characters or whose linked-character lookup failed, because an empty scope was treated as no scope (the online and search routes were never scoped at all). Placeholder controller id `0` is also dropped from a player's scope, and a failed scope lookup is now logged. Only the player tier is scoped: owner, admin and moderator sessions (including password logins, which have no user id), API keys and the write bridge are unscoped. `listPlayers` now treats any `controllerIds` array, including an empty one, as a restriction (empty yields no rows) and scopes `totalPlayers` the same way; only `undefined` means unscoped. No operator action. New tests in `db.test.js` fail on the old code.

- **CI scan gate: accepted CVE-2026-19445 (python3.13, no Debian fix).** `trivy-image-scan` began failing on every PR when this HIGH was published for the Debian `python3.13` packages the console image installs for `dune` scripts. Debian marks it `no-dsa` (minor) with no fixed version; it affects only Python TLS servers using an SNI callback that reassigns the context, which the console never runs. Recorded in `.trivyignore` with the triage reasoning; revisit on the next apt layer rebuild. No operator action.

- **CI scan gate fixed: dev-dependency and bundled-npm advisories.** `console/web`'s lockfile moves `undici` 7.29.0 -> 7.30.0 (and `source-map-js` 1.2.1 -> 1.2.2) via `npm audit fix`, clearing the two HIGH osv-scanner findings; `console/api`'s runtime image no longer ships npm/npx (the container only runs `node /app/src/server.js`), which removes the bundled `brace-expansion`/`undici` packages trivy-image-scan was failing on (HIGH, base-image-lag class). No operator action; the console image rebuilds on the next `dune self-update`.

### Added

- **Spice field management reimplemented under Maps → Interactive Modifiers → Custom Settings.** Before Patch 1.5, the old `Spice Fields` tab let operators edit per-type max active/primed field counts and spawn weights, backed by `dune.spicefield_types` -- that table is completely gone from the live game database (verified directly against a running server, not just its columns), so that control surface cannot be restored, and there is no per-size (Small/Medium/Large) or per-map (Hagga Basin vs. Deep Desert) replacement anywhere in the current game server. What does still exist: 9 real, native `SpiceHarvestingSystem` `UserGame.ini` settings (global spawn pacing, visibility/replication, and yield) that were already defined in this fork's settings schema. They were technically reachable before this change -- via the generic "UserGame" tab's per-target Modifier Category dropdown, auto-grouped under a category name derived from their native section (`/Script/DuneSandbox.SpiceHarvestingSystem` → "Spice Harvesting System") -- but not under a curated "Spice Fields" label, not documented, and not anywhere near where an operator following the old read-only tab's own "supported resource rates are available under Custom Settings" pointer would think to look. Explicitly categorized and given real descriptions, then surfaced as a new, always-visible **global** section under Custom Settings (not gated behind that tab's per-map Target selector, since these settings apply server-wide) -- reads/writes go through the existing Global-scope UserGame.ini mechanism the "UserGame" tab already uses, not the Custom Settings tab's own `ServerCustomSettings.ini` path, since these are real UserGame.ini keys. Deliberately excluded from the plain "UserGame" tab's own field list (now that they're categorized) to avoid a second, unsynchronized editable copy of the same values. Operators upgrading need no action; the read-only "Active Spice Fields" tab is unaffected.

- **New public-tier `world/coriolis` route: farm-wide Coriolis storm seed and next-cycle timing** (issue #942, companion to `Project-Arrakis/mentat`#370, "Chronicles of Kanly" rollout, `meta`#64). Reuses the existing `resolveCoriolisCycle()` (`services/coriolisSeed.js`, already used by the general `/api/map/markers`/`/api/map/spice` routes and its own 30s cache) rather than reimplementing it, and rather than the originally-proposed SSH-into-the-game-server-host approach, which would have contradicted this project's established "Mentat has no direct filesystem/SSH access, only the console adapter API" architecture. New `CORIOLIS_READ` capability, granted at **public tier** (alongside `STATUS_READ`) since storm timing is genuinely public in-game knowledge, unlike most other read capabilities.

- **New staff-only `players/cheater-tracking` route: anti-cheat flag history for a specific target player** (issue #934, companion to `Project-Arrakis/mentat`#361, "Chronicles of Kanly" trust-role rollout, `meta`#64). Unlike every other `players/*` adapter route, this is deliberately NOT self-scoped -- the request body names an explicit target `actorId` (the applicant under review), never the calling staff member's own linked character, since a staff member vetting a Swordmaster/Sietch Guard application is reviewing someone else. New `playerCheaterTracking()` (`duneDb.js`) resolves `dune.cheater_tracking` (keyed by the target's stable `dune.accounts.user`/"FLS" id, not by actor/controller id -- schema verified directly against a live instance, not assumed) via `resolvePlayerMutationTarget` -> `dune.accounts.user`, failing open (empty result) rather than throwing when the account has no FLS id -- a deliberate difference from `playerTeleportIdentity()`'s stricter, fail-closed resolution (see that function's own comment in `duneDb.js` for why). New `CHEATER_TRACKING_READ` capability, deliberately admin/owner tier only (excluded from moderator's grant set, same reasoning as the existing `OPS_*` capabilities) since this discloses another player's anti-cheat record. Every read is audited (`discord.trust.cheater_tracking_read`).

- **New self-scoped `players/playtime` route: total tracked playtime + last-seen timestamp for the caller's own linked character** (companion to `Project-Arrakis/mentat`#364's `/profile` command, "Chronicles of Kanly" rollout, `meta`#64). Self-scoped like `players/me`/`players/faction` (same `inventory:read` capability, moderator tier and up), never takes a target actorId. New `playerPlaytimeSummary()` (`duneDb.js`) mirrors `listPlayers()`'s own live-elapsed-time computation (completed `console_player_playtime.total_seconds`, plus time elapsed since `session_started_at` if the player is still online) so the admin player list and this self-service route never silently diverge on what "total playtime" means. Last-seen uses the same dynamic, schema-tolerant column detection (`playerLastSeenSelect()`) already used elsewhere in this file, rather than hardcoding a column that may not exist on every deployment.

- **New staff-only `players/item-audit-log` route: item-movement history for a specific target player's inventories** (issue #935, companion to `Project-Arrakis/mentat`#368, "Chronicles of Kanly" trust-role rollout, `meta`#64). Like `players/cheater-tracking` (#934), this is deliberately NOT self-scoped -- the request body names an explicit target `actorId`, since Mentat calls this to proactively cross-reference base theft against new Exchange listings, not for a player to look up their own history. Unlike `cheater-tracking`, this is gated at moderator tier and up (`ITEM_AUDIT_LOG_READ`), the same sensitivity class as the existing `INVENTORY_READ`/`STORAGE_READ`/`GUILD_READ` moderator grants. `dune.item_audit_log` grows unbounded and had no index beyond its own primary key (issue #936) -- every query is time-windowed (default 7 days, capped at 30) and row-capped (default 200, capped at 500); the new `console/api/src/duneDb.js` query function also self-heals two missing indexes (`logged_at`, `inventory_id`) via `create index concurrently if not exists` on first use (once per process, not per request), per the operator's explicit sign-off on #936 (indexes are transparent to the closed-source game server's own reads/writes, unlike the command-auth-token incident's value-desync risk). No down-migration exists for these indexes -- see `duneDb.js`'s own comment for the manual `DROP INDEX CONCURRENTLY` rollback if one is ever needed. The table has no `fls_id`/`actor_id` column of its own -- the join path to a specific player is `inventory_id` -> `dune.inventories.actor_id` (already indexed). Every read is audited (`discord.trust.item_audit_log_read`).

- **The hosted-bot auto-invite flow's Discord Application ID is now env-overridable** (`AUTO_INVITE_DISCORD_CLIENT_ID`, `config.autoInviteDiscordClientId`, issue #903) instead of a bare hardcoded literal in `autoInvite.js`. Sahir Venn's client_id remains the correct default for this fork's own deployments; the override exists so a self-hoster running their own hosted-bot backend can point the flow at their own Discord Application, matching every other hosted-bot config value's own env-override pattern. The OLD/Advanced flow's separate "Add to Discord" button (`DiscordBotSection.tsx`) previously hardcoded the same client_id a second, independent time -- now built from the same backend-reported value (`GET /api/settings/discord-bot`'s new `autoInviteDiscordClientId` field), so overriding the env var can never leave that button silently inviting the wrong bot. `buildAutoInviteAuthorizeUrl()` now takes `clientId` as a caller-supplied parameter rather than reading a module constant.

- **Stage 3 of the age-based secrets library rollout: the hosted-bot wizard's Discord OAuth client secret (`discord-hosted-bot-oauth-client-secret`) can now be migrated to optional at-rest encryption**, alongside Stage 2's existing `server-login-password-secret`/`username-server-login-secret` (issue #901). Deliberately NOT built on Stage 2's `_resolve_stage2_secret` pattern: that helper auto-generates a fresh value when the legacy file is absent, which is correct for an auto-generated login password but would be a real correctness bug for an operator-supplied Discord Application credential (it would report `hostedBotOAuthConfigured: true` for a connection that was never actually set up). New `runtime/scripts/lib/console-secrets-env.sh` (a small, console-specific resolver, deliberately separate from `runtime-env.sh`'s game-server-oriented resolvers) is sourced by `runtime/scripts/console.sh`'s new `prepare_discord_hosted_bot_oauth_secret()`, resolved on the **host** before `docker compose up` starts the console -- the age identity lives outside the repo by design and is never bind-mounted into the console container, so decryption cannot happen container-side the way an earlier draft of this change attempted. `docker-compose.web.yml` gained one new `DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET` passthrough entry (Compose's own precedence already prefers a real shell-exported value over `.env`, so this is additive/opt-in only). `secrets-cli.sh`'s allow-list extended from 2 to 3 names. Docs updated: `docs/security/age-secrets.md` (migration walkthrough), `docs/security/secrets-management.md` (this secret was missing from the credential inventory entirely -- added). New `runtime/tests/test-secrets-stage3.sh`, added to `tests/security-pr-checks.sh`'s shellcheck file list alongside `console.sh` and the new library file (neither was previously covered).

- **Discord bot adapter setup is now automated via Settings → Discord Bot**, replacing the previous fully-manual `.env`-edit-and-container-recreate process for both hosted and self-hosted `mentat` bot deployments. Reuses the existing self-update-helper container/lock/status-polling mechanism — no new trust boundary. See `docs/design/discord-bot-adapter-settings-automation-l1-design-2026-09-09.md` for the full design and its Layer 1 Eight-Hats audit. Docs updated: `docs/security/secrets-management.md` (credential inventory), `docs/integrations/discord-control-bot/setup-guide.md` (manual steps now marked as fallback/reference).

- **Hosted-bot registration is now done entirely in-console** via Settings → Discord Bot → "Connect to hosted bot" — a Discord OAuth round-trip (no new scope) picks an owned guild and registers it with the hosted mentat bot directly, replacing the previous DM + mentat-link setup-portal flow for new connections. Requires registering a second OAuth redirect URI (`DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI`) on the same Discord application. See `docs/design/hosted-bot-oauth-registration-l1-design-2026-09-09.md` for the full design and its Layer 1 Eight-Hats audit.

- **`link-check` and `docs-review` CI jobs** (issue #705, `.github`#3). A dead link (a genuine 404) survived undetected in `docs/` for a long time because this repo had zero markdown link validation — `link-check` (lychee, no credentials needed) closes that gap mechanically. `docs-review` adds an automated "tech writer"-style review of doc changes (accuracy, staleness, clarity, completeness) via the org's shared `reusable-docs-review.yml`; it skips cleanly until an `ANTHROPIC_API_KEY`/`CLAUDE_CODE_OAUTH_TOKEN` org secret is configured (see `Project-Arrakis/.github`'s `docs/anthropic-api-key-setup.md`). Neither job is wired into `release-gate`'s required-checks list yet — deliberately, so this doesn't newly block releases before the docs-review secret exists.

- **New `guilds/faction-summary` route: a tally of each linked player's real IN-GAME GUILD's faction across many Discord users at once** (issue #699), so Project-Arrakis/mentat can auto-derive its own per-Discord-server cosmetic themed-embed faction from real membership instead of a manual setting. This tallies `dune.guilds.guild_faction` (a small player-run in-game organization, max 32 members, at most one per player) -- a genuinely different game concept from an individual player's own personal `dune.player_faction` (which can have thousands of members); an earlier draft of this route conflated the two before merging and was corrected. The bot supplies the Discord server's real member IDs (Core has no concept of Discord servers at all); a new `getGuildFactionTally()` (`duneDb.js`, one batched query resolving all IDs to characters via the same single-link-then-multi-account-default precedence as `getLinkedPlayer()`, then one query joining `dune.guild_members`/`dune.guilds` with the same defensive column resolution `leadershipGuildFactions()` already uses, excluding Neutral guilds) and `guildFactionSummaryProvider()` (`linkProvider.js`) return aggregate counts only (`{ tally: { "<faction name>": count }, consideredCount }`) -- never a per-user mapping or an in-game guild name. This is a genuinely new category of aggregate disclosure (no other Discord-facing route exposes anything about in-game guild membership today), gated at the existing `GUILD_READ` capability (same tier as `guild-storage`/`guild-find`) accordingly. Deliberately does not consult per-guild `discord_account_link_guild_state` enable/default overrides, matching every other player-facing route today (none of them do either — a separate, pre-existing gap, not conflated with this feature).

- **Two new Discord adapter route families wired up: `players/faction` (read-only, auto-detected) and `guild-character-grants/{enable,disable,default}`** (issue #696). Both were declared on Project-Arrakis/mentat's client side (`config.js` `DEFAULT_PATHS`, real bot commands `/dune player faction`, `/dune player enable|disable|default`) with no backing route on this fork at all, so those four bot commands 404'd unconditionally.
  - `players/faction`: `playerFactionProvider()` (`linkProvider.js`) reports the caller's real, current faction from `dune.player_faction`/`dune.factions` (new `getPlayerRealFaction()` in `duneDb.js`, same query pattern as `leadershipCurrentFactions()`). Deliberately never accepts or stores a caller-supplied faction value — it reflects real game state, not a user preference, per an explicit design decision that the bot's own live command's stale description ("Set your faction for themed embeds") does not match; `commandCatalog.js`'s entry documents the real, corrected behavior. Gated by `INVENTORY_READ` (same tier floor as `/dune player whoami`).
  - `guild-character-grants/*`: per-(Discord guild, linked character) enable/disable/default state, in a new `console.discord_account_link_guild_state` table (migration in `migrateDiscordAdapterSchema()`), distinct from the existing global-across-all-guilds `discord_account_links.is_default`. A character absent from this table is implicitly enabled (a missing row and `enabled = true` read identically). Disabling a character that is currently a guild's default clears the default too; setting a character as a guild's default force-enables it. New `setGuildCharacterEnabled()`/`setDefaultLinkedAccountForGuild()` (`duneDb.js`) and `guildGrants{Enable,Disable,Default}Provider()` (`multiAccountLinkProvider.js`). `guildId` is taken from the signed actor object (`actor.guildId`), never a request body field, so a caller cannot claim to act on behalf of a guild it isn't in. Self-scoped (`ACCOUNT_LINK_WRITE`, `requireActorSignature: true`), same gate as `players/accounts/unlink`. `PLAYERS_ACCOUNTS_SET_DEFAULT`'s catalog entry (a separate, uncalled global-default route that happens to also want subcommand name "default") was renamed to `set-default-account` to avoid colliding with `GUILD_GRANTS_DEFAULT`, which is now the one real bot command actually using that subcommand name.
  - New route constants + `DISCORD_LIVE_ADAPTER_ROUTES` entries (`adapter.js`), dispatch entries (`routes.js`), `commandCatalog.js` metadata (required — `buildCommandCatalog()` hard-errors on a live route with no metadata entry). New unit tests (`discordLinkProvider.test.js`, `discordMultiAccountLinkProvider.test.js`) and end-to-end HTTP-path regression tests (`discordAdapter.test.js`) covering RBAC enforcement, the guild-scoping invariant, and the disable-clears-default/default-force-enables behaviors. A narrow, documented naming-lint exception was added for `guild-character-grants` (the URL contains "grants", flagged by an existing route-name safety check) since the path is a fixed external wire contract the bot already ships against. Full backend suite (1947 tests) re-verified green.

### Fixed

- **Live game DB schema drift from the latest Funcom Steam release fixed** (issue #963). A full before/after schema diff (a scratch-restored pre-release backup vs. the live database) found three real breakages, all fixed here in line with upstream's own `v1.4.31` fix for the same release:
  - `dune.markers`'s old composite `marker` column (`(m.marker).x`/`.marker_type`/etc.) is gone, replaced by top-level `marker_type` and a `position` composite (named `vector`, but a plain 3-field double-precision type -- not the pgvector extension). `liveMapPoiMarkers()` and the vehicle-region nearest-marker lookup (`duneDb.js`) hard-failed on every call -- every "World" POI category on the Live Map (Ores, Scrap, Plants, POIs, House Rep, Trainer, Fortress, Hazard Zones, Enemy Camp) and ops-addon vehicle-region assignment were broken. Fixed at both call sites; `liveMapPoiMarkers.integration.test.js`'s real-Postgres fixture updated to match the new schema.
  - `dune.resourcefield_state` lost its `field_kind_id` discriminator column (Spice Blows vs. Flour Sand), silently emptying the Live Map's spice layers (already `.catch()`-guarded, so no visible error). Recovered via `value_remaining`: flour sand never leaves its one fixed tier (60,000), so "not exactly 60,000" is the correct spice complement once the column is gone. `liveMapSpiceFieldRows()`/`liveMapFlourSandFieldRows()` and the addon's `resourcesSectionForDisplayMap()` now probe for the column via `columnsFor()` and fall back automatically, so this also still works unmodified against an older, not-yet-updated schema.
  - This fork's `runtime/sql/patch-coriolis-base-backup-preservation.sql` Coriolis compatibility patch (works around Funcom's own Deep Desert base-backup deletion bug) stopped recognizing Funcom's function shape after `actor_state` was folded into a plain `actors.state` column -- its designed-safe fail-closed exception would have made the next database-update flow report failure on its last step even though the real migration succeeded. Funcom's own rewritten function already natively excludes `BaseBackup` actors, so player data was never actually at risk; the patch's shape-detection regex now recognizes both the old join-based (`s.state IS DISTINCT FROM 'X'`) and new column-based (`a.state <> 'X'`) forms uniformly.

  `dune.spicefield_types` (also dropped) needed no fix -- every read/write path already degrades safely via `tableExists()`. Four other dropped tables (`spicefield_server_availability`, `communinet_player`, `communinet_player_channels`, `removed_items`, `removed_recipes`) are unreferenced anywhere in this fork. New/updated real-Postgres integration test coverage in `console/api/test/coriolisBaseBackupPatch.test.js`, `liveMapPoiMarkers.integration.test.js`, and `liveMapSpiceFieldRows.integration.test.js`.

- **`ops/dashboard` Discord adapter route regression fixed** (issue #695). `opsDashboardProvider()` (aggregates all eight `ops-*` providers into one combined summary) was never wired into `routes.js`'s `opsRoutes` dispatch table, so `/dune ops dashboard` hard-404'd -- the provider function itself was untouched and correct, only the dispatch entry was missing. Added the `OPS_DASHBOARD_READ` capability (`policy.js`, admin/owner-only, matching every other `OPS_*` capability), the dispatch entry (`routes.js`), the `DISCORD_LIVE_ADAPTER_ROUTES` listing (`adapter.js`), and the `commandCatalog.js` metadata entry (missing catalog metadata for a live route is a hard error in `buildCommandCatalog()`, which caught this immediately during testing). New end-to-end HTTP-path regression test (`discordAdapter.test.js`) exercises the real route, not just the provider function, and asserts the admin/owner-only capability gate. Full backend suite (1932 tests) re-verified green, not just the new test.

### Changed

- **Companion-bot naming references updated: Sentinel/ACP/Arrakis Control Panel → Mentat**, matching the bot repository's own completed rebrand (`sentinel#234`). Docs, code comments, and the Discord player-link verification-code prefix (`"ACP-"` → `"MENTAT-"`) updated across `docs/rw-architecture.md`, `docs/bot/output-architecture.md`, `docs/runtime/METRICS-ALERTMANAGER-DISCORD-RELAY.md`, `docs/security/secrets-management.md`, `docs/security/console-rbac-implementation-and-testing.md`, `console/api/src/integrations/discord/{commandCatalog,handoff,linkProvider,multiAccountLinkProvider}.js`, `console/api/src/duneDb.js`, `.env.example`, and the corresponding tests. The in-game "Mentat" player specialization (`CharacterAdminUI.tsx` and friends) is unrelated and untouched — see `docs/bot/mentat-naming-disambiguation.md` for the full disambiguation. Dated, commit-SHA-pinned historical citations (e.g. "verified against arrakis-control-panel @ 8f3d3ed") and the entirely separate `docs/security/discord-player-link-hardening.md` investigation write-up were deliberately left as-is — they're accurate history, not current-state claims.

- **Tier 1 upstream candidate hardened against an independent review** (issue
  #575, PR #578 / Red-Blink #202, commit `174f515f`). A `/code-review max`
  pass on the split diff confirmed 15 findings; the six HIGH ones are fixed
  with failing-first regression tests: non-owner Discord tiers were trapped in
  the first-run setup wizard (the app gated on a route those tiers cannot
  read); an unmetered `/api/auth/discord/start` plus global oldest-first
  eviction let ~256 anonymous requests evict another user's in-flight OAuth
  state (now metered per client, states keyed per client, heaviest owner
  evicted first); the OAuth callback limiter shared the password limiter's
  global lockout bucket (removed — nothing guessable to protect); the IAM
  editor's Permissions grid replaced an unparseable JSON draft with a single
  Allow on the first click (now read-only until the JSON parses);
  `docker-compose.web.yml` never passed `DISCORD_OAUTH_CLIENT_SECRET`,
  `DISCORD_BOT_HANDOFF_SECRET` or `DISCORD_OAUTH_BASE_URL` into the container
  (passed through, and a test pins every documented `DISCORD_*`/`CONSOLE_*`
  key); and a policy action pattern with a regex metacharacter could be saved
  and then 500 every request for that tier (patterns restricted to
  `[a-z0-9:*-]` at save, `matchAction` escapes everything but `*`). The
  API-key upgrade note (keys with `server: write` / `backups: write` lose the
  credential and whole-database routes) was added to `docs/console/api-keys.md`.
  Eight medium/low findings were filed as #582–#589; register + STRIDE table
  on #575.

- **The layered-auth upstream candidate (#554, branch `tier4-totp-upstream`) was
  split into two stacked upstream drafts** (issue #575). Tier 3 (password +
  mandatory TOTP + recovery codes, #407) now lives on its own branch
  `tier3-upstream` cut from `upstream-main-base` (internal PR #577; upstream
  target Red-Blink #199); Tier 1 (Discord OAuth sign-in, role→tier, guided
  setup, IAM editor, RBAC tier hardening) is `tier1-upstream`, exactly one
  commit on top of it (internal PR #578; upstream draft Red-Blink #200). The
  split was re-derived rather than cherry-picked: `server.js` had seven Tier-1
  regions excised, `App.tsx`/`SettingsPanel.tsx`/`.env.example`/
  `docker-compose.web.yml`/the operator guide and QA checklist were
  partitioned, and the objective gates were the full API + web suites on each
  branch (Tier 3: 1937/770; Tier 1: 2077/783) plus an empty
  `git diff --stat tier4-totp-upstream tier1-upstream` before the fork-artifact
  strip. The pre-split combined tip `f9c316be` is preserved as
  `tier4-totp-upstream-combined`. No runtime behaviour changes — this is
  packaging for upstream review. One low finding surfaced by the Req-10 scanners
  during the split was filed as #576 (semgrep `detect-non-literal-regexp` on
  upstream's `matchAction`, mirrored in `iamPolicy.ts`).

### Fixed

- **The Settings panel's Change Login Password form was a dead end once TOTP
  was enrolled** (issue #515). The server has required fresh proof of
  possession since #407 phase 6 — current password *and* a current
  authenticator code (`server.js`, "Enter your current authenticator code to
  change the password") — but `SettingsPanel.tsx` never sent `totpCode`, had no
  field for one, and had no test coverage of the form at all. An operator with
  a second factor enrolled saw the server's error with nowhere to act on it,
  and the only documented workaround was the total-loss host reset, which also
  destroys the TOTP enrollment. The form now renders an authenticator-code
  field when a factor is enrolled, sends the code, and clears it after a
  rejected attempt so a stale code is never resubmitted. No operator was
  affected in practice — `CONSOLE_TOTP_ENABLED` defaults off — but this was a
  hard blocker for flipping that default (gate #424).

### Added

- **Settings-panel control for recovery-code regeneration** (issue #512,
  completing the route shipped earlier). A Two-Factor Authentication section
  appears in Settings when (and only when) a second factor is enrolled, taking
  the current password plus an authenticator code and displaying the new set of
  10 once, behind the same "I have saved these codes" acknowledgment gate used
  by enrollment. That gate is now a shared `RecoveryCodesPanel` component used
  by both the login-flow enrollment screen and Settings, so the two cannot
  drift into describing once-only codes differently.

- **`secondFactorEnrolled` on `GET /api/auth/me`.** The client needs to know a
  factor is enrolled *before* submitting a credential action, rather than
  inferring it from a failed request — inferring it is exactly what left the
  password form unable to satisfy the server. Reported as `false` whenever
  `CONSOLE_TOTP_ENABLED` is off, so the UI never asks for a code the server
  would ignore, and degrades to `false` rather than failing the endpoint if the
  second-factor store is unreadable.

- **Recovery-code regeneration route** (issue #512, RFC §2.3/§3.4).
  `secondFactorStore.js`'s `regenerateRecoveryCodes()` has existed and been
  correct since #415, and has participated in restore-detection since #425 —
  but nothing ever called it, so an operator who still held their
  authenticator and had burned their recovery codes had no way to get a fresh
  set short of the total-loss host reset (RFC §3.4), which also destroys the
  TOTP enrollment. `POST /api/auth/2fa/recovery-codes/regenerate` now issues a
  fresh set of 10, requiring the same fresh proof of possession as password
  rotation (current password + current TOTP code) and sitting behind the same
  login limiter, so a stolen session cookie buys no unlimited guessing at that
  pair. It emits `settings.recovery-codes-regenerated` — named in the RFC since
  it was written and never actually emitted until now — and returns the new set
  once, for the acknowledgment gate built in #484. Mapped to the
  `settings:regenerate-recovery-codes` action rather than an `auth:` one, so the
  default `admin` policy's explicit `Deny settings:*` keeps it owner-only like
  the rotation it mirrors, and deliberately excluded from `ENROLL_ALLOWED` so a
  restricted setup-scope session cannot reach it (asserted by a test, so the
  exclusion cannot be undone by pattern-matching the other `/api/auth/2fa/*`
  routes). Unlike password rotation it revokes **no** sibling sessions —
  rotating a recovery-code sheet is not a login-credential change (RFC §2.3/§5).
  The settings-panel control landed alongside the #515 fix, so the action is
  reachable from the console UI as well as the API. No effect on any install
  with `CONSOLE_TOTP_ENABLED` unset (the default) — Requirement 0.

- **Backup/restore rollback detection for Tier 3 recovery codes** (issue
  #425, RFC §2.3.1/§3.4). Restoring an older `console-second-factor.json`
  (a single-file backup restore, distinct from restoring the whole
  `runtime/generated/` directory) silently un-consumed recovery codes, making
  a resurrected, previously-spent code exploitable now that recovery-code
  login is real (#426). `secondFactorStore.js` now tracks a monotonic
  `epoch` on every mutating write plus an independent watermark file
  (`console-second-factor.json.watermark`); if a loaded state's epoch is
  behind the watermark, the next recovery-code login wipes the entire code
  set instead of consuming or plain-rejecting the submitted one, and the
  attempt is audited under its own event, `auth.second-factor-reset-detected`
  (previously named in the RFC but never actually emitted). A non-blocking
  startup banner reports the same condition; TOTP login is unaffected by
  design (an out-of-date counter self-heals against wall-clock time, as
  already documented). Existing files with no `epoch` field (every install
  predating this change) load as epoch 0 and behave exactly as before —
  Requirement 0. **Honest scope limit, stated in the module's own header:**
  a restore of the whole `runtime/generated/` directory (state and watermark
  together) is not detectable by any local mechanism; that case remains
  covered only by the existing documented guidance to regenerate recovery
  codes after any restore. `clear()` (the §3.4 host-filesystem reset) now
  also removes the watermark, and `docs/console/two-factor-recovery.md`'s
  reset command was updated to delete both files — leaving the watermark
  behind would make the very next post-reset recovery-code login wrongly
  treat the deliberate reset as a rollback.
- **RFC corrections found while implementing #425**, since they were the
  actual source used to design against: `docs/rfc-console-auth.md` claimed
  the recovery-codes-regenerate settings action and the false-VPN-guidance-
  citation were already resolved, but two more gaps surfaced under closer
  reading — the regenerate action has no HTTP route or frontend control at
  all (issue #512), and the "no TOTP state where state previously existed"
  audit-history-based detection (a genuinely different mechanism from this
  entry's epoch/watermark one, needed for a *deleted* file rather than a
  *restored* one) was never built (issue #513). Both corrected in the RFC
  rather than left to overclaim shipped behavior.

- **`ADMIN_AUTH_DISABLED` refuses to start on a non-loopback bind with no
  `ADMIN_ALLOWED_IPS`** (issue #141). This flag disables both password auth
  and the CSRF check on every request, not just the login screen, but the
  console had no warning at all for it — a stark contrast with the existing
  `0.0.0.0`-bind banner shown for password-protected installs. It now warns
  loudly every time it's set, and on a non-loopback `ADMIN_BIND_HOST` with no
  `ADMIN_ALLOWED_IPS` configured, the console logs the exact reason and
  refuses to start rather than silently serving a fully open API on the
  network default (`ADMIN_BIND_HOST` defaults to `0.0.0.0`). Loopback binds
  (`127.0.0.1`/`localhost`/`::1`) and any bind with `ADMIN_ALLOWED_IPS` set
  are unaffected beyond the warning — this is intended for local development,
  which this guard does not block.

- **Real-client-IP rate-limit key for the login limiter** (issue #406, gate
  #424 prerequisite 3 -- the last of six blockers on `CONSOLE_TOTP_ENABLED`
  defaulting on). Behind a reverse proxy or tunnel, the login rate limiter
  previously keyed on the proxy's own address, so every real visitor shared
  one bucket and a single attacker (or confused user) could lock out
  everyone else. `resolveClientIp()` (`console/api/src/rateLimit.js`) now
  honors `X-Forwarded-For`, but only from a peer address the operator
  explicitly lists in the new `CONSOLE_TRUSTED_PROXY_IPS` env var (empty by
  default, so behavior is byte-identical for every operator who never sets
  it). Deliberately generic rather than Cloudflare-specific, matching
  `docs/rfc-console-auth.md`'s own prior rejection of a `CF-Connecting-IP`-only
  mechanism -- most operators of this project don't run Cloudflare Tunnel at
  all. Gate #424's remaining prerequisite is release notes only.

- **Suppressed two unfixed `libsqlite3-0` CVEs blocking `trivy-image-scan`**
  (issue #498). `CVE-2026-11822` and `CVE-2026-11824` were published between
  `main`'s last green run and the next PR, failing the required `Release gate`
  on every open and future PR. Debian has published no fix for either, so
  `.trivyignore`'s own "a real version bump beats a suppression" precondition
  is satisfied. Exposure is nil — `libsqlite3-0` ships in the `node:24-trixie-slim`
  base image (verified by running it directly, so this is not a consequence of
  #490's python3 addition), the console's database is Postgres, neither
  `console/api` nor `console/web` declares a sqlite dependency, and both CVEs
  require parsing attacker-influenced SQLite/FTS5 data the console never
  touches. Time-boxed: re-check on the next base-image bump.
- **Restored `.github/dependabot.yml`, switching Dependabot version updates
  back on after five weeks off** (issue #496, audit #491). The file was added
  by #93 on 2026-07-19 and destroyed on 2026-07-22 when `main`'s history was
  replaced by upstream's rather than merged with it — not deleted by any
  commit, which is why nothing flagged it. Since then only the org-wide
  *security*-update channel has run; the scheduled weekly version sweep across
  `docker` (`/runtime/public-probe`, `/orchestrator`, `/console/api`) and
  `github-actions` (`/`) has not run at all. Two different configs were lost in
  the same event, covering **disjoint** ecosystems — `fbac815d` (2026-07-10)
  swept `npm`, and #93 (2026-07-19) replaced that with `docker` — so the
  restored file is the union of both, and neither surface is left unswept
  again. Each entry also carries the `cooldown: default-days: 7` block that
  `fbac815d` originally added to satisfy semgrep's
  `dependabot-missing-cooldown` rule, which is part of this repo's CI gate;
  restoring #93's version alone would have failed that gate. The two `npm`
  entries are grouped (`patch-minor`) to keep the first sweep from opening a
  PR per package. Operators should still expect a burst of version-update PRs
  on the first run after this lands — five weeks of drift across four
  ecosystems.
- **Incident record for the two `main` history resets**
  (`docs/incidents/INC-2026-07-22-MAIN-HISTORY-RESET-TO-UPSTREAM.md`, audit
  #491). Documents both events — 2026-06-30/07-03 and 2026-07-21/07-22 —
  dated to within hours from file presence at historical merge commits, the
  content confirmed lost (console world-partition controls #50, seven docs
  #76, three dependency bumps #58/#60/#97, `compliance/README.md`), the reason
  five weeks passed before anyone noticed, and the three audit methodologies
  that give confidently wrong answers on this repository. Neither event was
  written up at the time, which is why the second had no chance of being
  recognised as a recurrence. No operator deployment or player-facing system
  was affected by either event.

- **Real in-place upgrade coverage for the Tier 3 TOTP second factor**
  (issue #487, RFC `docs/rfc-console-auth.md` §4/§6). Every existing Tier 3
  test booted the console against a *fresh* state directory, which only ever
  exercised the fresh-install path — so the operator-visible behavior change
  that Strict Requirement 0 actually cares about (what happens to someone
  already running this console when they enable the flag) was never tested.
  New `console/api/test/upgradePath.integration.test.js` carries the same
  state directory across a real stop/restart and asserts the upgrade event
  end to end: a pre-upgrade single-factor session does not survive the
  restart, the first post-upgrade password login yields an enrollment-only
  session (and nothing else in the console is reachable from it), enrollment
  issues exactly 10 recovery codes once, and the password alone is rejected
  afterwards. Also closes three RFC §6 upgrade-path gaps that had no
  coverage anywhere: the enrollment session's 10-minute cap, rollback
  (turning the flag back off restores single-factor login and preserves the
  enrolled state byte-for-byte), and an abandoned enrollment regenerating its
  secret so a stale authenticator entry cannot silently linger.
- **`docs/console/two-factor-recovery.md`** — the operator-facing recovery
  and lockout runbook that RFC §3.4's procedures previously lacked. Covers
  recovery-code login, regenerating a lost code sheet, the total-loss host
  reset (verified against this repo's real service name and `dune console`
  commands, not written from the RFC's prose), and how to tell from the audit
  log whether an enrollment you did not perform has happened on your install.
### Fixed

- **Console Home/status panel was dead on any image rebuilt from this fork's
  `main`** (issue #489). Commit `c248780e` (2026-08-20) bumped the console base
  image from `node:20-bookworm` to `node:24-trixie-slim` for Trivy CVE
  remediation (#54). The full bookworm image ships `python3-minimal`; the slim
  variant does not, and `console/api/Dockerfile` had never installed python3
  explicitly because it was always inherited. That matters because the console
  does not shell out to the host — `runner.js` spawns `dune` with a plain local
  spawn (`cwd=/repo`), so `runtime-env.sh`'s python3 calls run inside the
  console container. The result was `dune status` exiting 127 with empty
  stdout, surfacing to operators as only "Server status is unavailable.
  Refresh again or check Services and Logs if it persists." python3 is now
  installed explicitly, with a regression test asserting it stays that way.
  Scope: this fork's `main` only — `c248780e` was never taken upstream, so
  operators on upstream releases were unaffected. Nothing failed at build time
  or in CI, and the break stayed invisible for five days because it only
  surfaces once the image is rebuilt.

### Changed

- **Tier 3 web console login now drives TOTP enrollment, recovery, and the
  authenticator step end-to-end (BETA, behind `CONSOLE_TOTP_ENABLED`)** (RFC
  `docs/rfc-console-auth.md` §4/§6, issue #407 phase 7). The login form now
  branches on the login route's own response: a `totpRequired` reply shows an
  authenticator-code field (with a "Lost access to your authenticator?"
  toggle to a recovery-code field when the server allows it); an
  `enrollmentRequired`/`resetupRequired` reply shows a new setup screen with
  a QR code (rendered server-side via the new `qrcode` dependency, entirely
  local -- no network egress), a manual-entry fallback secret, a code-confirm
  step, and a one-time recovery-code display gated by an explicit "I have
  saved these codes" acknowledgment before continuing. After 3 consecutive
  failed confirm attempts the error message names device clock skew as the
  likely cause (RFC §2.3); the setup screen also has a "Back to sign in"
  escape hatch at every point before confirmation succeeds. Fixed a real,
  pre-existing bug found while building this: the shared API client treated
  *any* 401 response as a stale session, so a wrong password (and, before
  this diff, any Tier 3 401 status) showed a generic "session expired"
  message instead of the real error -- the client now only treats a 401/403
  as session-expiry when the message actually says so. `/api/auth/2fa/setup`
  gained one new response field (`qrCodeDataUri`), additive and
  backward-compatible. Settings-panel wiring (sending `totpCode` on password
  rotation, #407 phase 6) and the operator rotation runbook remain separate,
  already-tracked work.
- **`.env.example`'s `CONSOLE_TOTP_ENABLED` block now states the upgrade
  consequence up front** (issue #487). It previously read as an ordinary
  opt-in beta toggle, with no indication that setting it to `1` on an install
  you already use redirects your very next login into a mandatory enrollment,
  shows the 10 recovery codes exactly once, and has no login-surface recovery
  if both factors are lost. That omission is how the flag came to be enabled
  unattended on a live install, locking its operator out of a working
  console. Now warns explicitly, points at the recovery runbook above, and
  notes that rolling the flag back off is safe and non-destructive.
- **`docs/security/console-rbac-implementation-and-testing.md` §10** no longer
  lists non-Discord break-glass/TOTP as an open design question — it shipped
  as Tier 3 (#407). Marked resolved with pointers to the RFC sections, the
  default-on gate (#424), the recovery runbook, and the upgrade test.

- **Synced upstream's Live Map marker overlay redesign onto this fork**
  (PR #480). Upstream (`Red-Blink/dune-awakening-selfhost-docker`) spent
  several weeks building a substantially more complete Live Map than
  this fork's own in-progress Layer 2 work under #462 (draft PR #478,
  closed unmerged -- see below): real in-game-style marker art (~70 new
  `.webp`/`.png` assets replacing both upstream's placeholders and this
  fork's own #463 `lucide-react`/game-icons.net icons), spice-field size
  tiers (`SPICE_TIER_TYPES`), per-subtype layer filtering
  (`subtypeFilters`, `EXPANDABLE_KEYS`), Coriolis storm seed tracking
  (`coriolisSeed.js`), and a much richer marker overlay (hover/pin
  facts+actions, keyboard-accessible, teleport picker, "Open in
  Bases"/"Open in Vehicles"). Cherry-picked (not merged) the 3 upstream
  commits that are genuinely live-map-scoped -- `e108abaa` (mobile
  Safari marker-shape fix), `7edf6044` (base markers link to base
  details), `2227acc2` (the marker redesign itself, upstream #193) --
  rather than a full `upstream/main` merge, after a first full-merge
  attempt was aborted for silently deleting three of this fork's own
  addon-integration functions (`addonOpsContainerHealth`,
  `addonOpsPostgresHealth`, `addonOpsRabbitmqHealth`, used by
  `dune-ops-observability-addon`) unrelated to live-map entirely.
  `LiveMapMarker.type` (`api/liveMap.ts`) goes from the plain `string`
  #469's fix widened it to back to a real discriminated union (now
  covering every marker/subtype category upstream's redesign
  introduces) -- every call site already treated it as one of a known
  set, so this is a correctness tightening, not a behavior change.
  **Operators upgrading need no action**: no schema migration, no new
  env var, no changed default -- this only changes the Live Map
  feature's own rendering/query surface.

- **Closed PR #478 (this fork's own #462 Layer 2 draft) unmerged, in
  favor of #480.** Its query logic and packed-`field_id` decode
  (`resourceFieldId.js`) are fully duplicated by what #480 brought in
  from upstream (`spiceFieldDecode.js` -- both independently arrived at
  the identical 21-bit two's-complement coordinate-packing scheme). The
  one piece of #478 *not* duplicated -- an isolated, read-only-only
  Postgres role/connection pool for the map-polling read path
  (`createReadOnlyMapPool()`), vs. upstream's `liveMapPoi`/`liveMapSpice`
  reading through the same shared admin pool as every write-capable
  route -- is tracked as its own scoped follow-up in issue #481 rather
  than resurrected against #480's different implementation underneath
  it. `feat/462-live-resource-map` (the closed PR's branch) is
  intentionally not deleted, so #481 can recover that diff.

### Fixed

- **Live Map's marker-type legend/filter list was hardcoded to 4 types** (issue
  #469, a HIGH finding from #462's Layer 1 Eight-Hat audit). `filters` state
  only ever had `player`/`vehicle`/`base`/`storage` keys, and the sidebar
  legend/checkbox list is rendered from `Object.keys(filters)` -- a marker
  type outside that set (e.g. the `poi`/`resource` types #462 proposes)
  would still render as a pin on the canvas (unmapped types default to
  visible), but with no legend entry, no live count, and no way to toggle
  it, making the feature invisible in its own primary UI. `filters` now
  merges in any newly-seen marker type on every poll, defaulted to visible,
  without disturbing an operator's existing toggle choices (new
  `mergeMarkerTypeFilters` helper, `LiveMapPanel.markerFilters.test.ts`).
  `LiveMapMarker.type` (`api/liveMap.ts`) is widened from a fixed 4-value
  union to `string` to match how every call site already treated it
  (`String(marker.type)`, never an exhaustive match) -- no behavior change,
  just makes the type honest.

- **`Release gate` was red on every PR, including `main`'s own last push** (issues
  #465, #466). Two independent causes, both found while unrelated PR #463/#464
  CI runs inherited the same failure:
  - `tests/security-pr-checks.sh`'s changed-file scan diffed against
    `upstream/main` using `git diff "$BASE_REF"...HEAD`. `git merge-base --all
    upstream/main HEAD` now returns 3 valid, ~2-month-stale candidate merge
    bases, so the automatic three-dot resolution picked one ambiguously,
    exploding the "changed files" scope from a PR's real diff to ~630 files
    (nearly the whole repo) and sweeping in an unrelated, already-known finding.
    `.github/workflows/ci.yml`'s routine `security-checks` run now passes
    `BASE_REF=origin/main` explicitly (this fork's own base branch has a
    single, unambiguous, recent merge base with any normal feature branch);
    the script's own default stays `upstream/main` for a contributor manually
    re-running it ahead of an upstream PR to Red-Blink (Requirement 19).
  - `trivy-image-scan` found `CVE-2026-73566` (node-tar DoS) in npm CLI's own
    bundled `tar` (`7.5.16`, fixed in `7.5.21`) inside `node:24-trixie-slim` —
    not this project's dependency tree (`npm audit`/`osv-scanner` both clean).
    Confirmed no published npm release bundles the fix yet (latest, `12.0.2`,
    still ships `tar@7.5.19`). Accepted in `.trivyignore` alongside the two
    other already-accepted `tar` CVEs there under the identical justification.

- **`security-checks` CI job was silently skipping its gitleaks and
  trivy filesystem scans.** `tests/security-pr-checks.sh` fails open
  when either binary is missing (`command -v gitleaks || SKIP`), and
  neither ships preinstalled on `ubuntu-latest` — so the job reported
  `success` on every push/PR to `main` without ever actually running
  two of its three claimed secret scanners. `.github/workflows/ci.yml`
  now installs both tools explicitly (checksum-verified, matching the
  existing `hadolint` job's pattern) before calling the script, and the
  script itself now exits non-zero if either tool is still missing when
  `CI=true` (local/pre-commit runs keep the softer skip message, since
  a contributor's machine not having every scanner installed shouldn't
  block a local commit).

### Added

- **Four new CI security gates: `govulncheck`, `hadolint`, `osv-scanner`,
  `trivy-image-scan`** (all required by `release-gate`). See
  `docs/security/ci-security-tooling.md` for the full tool inventory and
  what each gate has actually caught. `govulncheck` found and this PR
  fixes 26 code-reachable Go standard-library CVEs in
  `runtime/public-probe` (a toolchain-version bump, `go.mod`'s `go`
  directive and the Dockerfile's `golang:` build-stage tag both bumped
  to `1.25.13`; one additional unreachable, no-fix-available transitive
  finding is documented and accepted). `hadolint` found and this PR
  fixes a missing `--no-install-recommends` on
  `orchestrator/Dockerfile`; OS-package version-pinning warnings
  (`DL3008`/`DL3018`) are deliberately ignored project-wide via the new
  `.hadolint.yaml`, with the reasoning documented there. `trivy-image-scan`
  promotes issue #54's one-off manual finding to a standing, recurring
  gate against the real built console image. `osv-scanner` found nothing
  new on introduction; included as defense-in-depth alongside `npm
  audit`/`govulncheck`. Operators upgrading need no action -- these are
  CI-only gates with no runtime behavior change.

- **Live Map markers and legend entries now render a distinct icon per
  type** (players, vehicles, bases, storage), instead of only a colored
  dot -- issue #462. Icons come from `lucide-react` (already a
  dependency), not any third-party map's artwork, sidestepping the
  licensing/provenance question raised while scoping #462. Also wires
  up `poi` and `resource` icon slots and a neutral fallback badge for
  any marker type not yet mapped, so the backend work #462 still needs
  (surfacing POIs and resource fields on the map) renders with a
  reasonable default the moment it ships, with no frontend follow-up
  required.
  **Superseded (2026-08-25, #480):** upstream shipped its own, far more
  complete Live Map marker redesign (real in-game-style `.webp`/`.png`
  art per marker/subtype, cherry-picked into this fork rather than
  rebuilt independently -- see the "Synced upstream's Live Map..." entry
  below). The `lucide-react`-based icon mapping this entry describes
  (`LIVE_MAP_MARKER_ICONS`/`liveMapMarkerIcon()`) no longer exists in
  `LiveMapPanel.tsx` as of #480 -- left here as accurate history of what
  #463 shipped at the time, not as a description of current behavior.

### Fixed

- **`.gitleaks.toml`'s allowlist had zero effect in CI** (issue #458). It used the plural `[[allowlists]]` table at the file's top level, anticipating gitleaks v8.25.0+'s config schema — but every gitleaks invocation in this project is pinned to v8.24.3, whose config parser has no top-level plural `Allowlists` field at all (confirmed directly against that version's source: the field only exists nested under a specific `[[rules]]` entry). Viper silently drops unrecognized top-level keys, so the allowlist was never actually applied — verified directly, even `runtime/scripts/command-auth-token.sh`, the file the allowlist's own description names as the canonical intentional case, was still being flagged whenever gitleaks actually ran (which it hadn't been, until #457's fix). Reverted to the singular `[allowlist]` table, which v8.24.3 does parse and apply. Verified against a real scan: the two docs that previously false-flagged the documented `BUILTIN_COMMAND_AUTH_TOKEN` constant now scan clean, and the repo's own synthetic-secret canary check (guards against the allowlist accidentally disabling default detection rules) still passes.

- **`dune-autoscaler` was burning 80.99% of a core on `dune-dev` (14.81%
  on `dune-prod`)** (issue #453). Root cause: three heal-scan functions in
  `runtime/scripts/autoscaler.sh` — `scan_proactive_hagga_handoffs`,
  `scan_deepdesert_loading_responses`, `scan_named_destination_failures`
  — were not gated behind the existing `director_heal_due` rate-limiter,
  so each re-ran `docker logs` plus a fresh `python3` regex parse on every
  5-second main-loop tick instead of a sane interval; `scan_named_destination_failures`
  was the worst offender, re-decoding a 10-minute log window across 3
  containers roughly 120x more often than needed. Cost scales with how
  chatty the watched containers' logs are, which explains the dev/prod
  split. Fixed by gating all three behind `director_heal_due`, the same
  pattern most other scans in this file already use, via three new
  overridable env vars: `DUNE_AUTOSCALER_PROACTIVE_HAGGA_SCAN_SECONDS`
  (default 15s), `DUNE_AUTOSCALER_DEEPDESERT_LOADING_SCAN_SECONDS`
  (default 15s), `DUNE_AUTOSCALER_NAMED_DESTINATION_SCAN_SECONDS`
  (default 60s) — each safely shorter than the log window the function
  reads, so no detection gap opens. **Correction (post-review): the
  original claim that these were "the only heal scans in the file not
  gated" was wrong** — `scan_travel_demand`, `scan_idle_servers`,
  `scan_reconnect_demand`, and `scan_live_player_partition_alignment`
  remain ungated; see the follow-up entry below for why they're left
  that way deliberately (for now) rather than silently. Two real behavior
  changes worth calling out explicitly: worst-case remediation latency
  for a stuck "named destination not found" travel failure goes from
  ≤5s (previous main-loop cadence) to up to 60s, and DeepDesert loading
  first-detection latency goes from ≤5s to up to 15s; every other case
  is unchanged in practice because a separate always-running follower
  (`follow_director_hagga_handoffs`) or independent refresh gate already
  handled the real-time path. Operators upgrading need no action — all
  three new env vars default to safe, lower-CPU values. New test:
  `tests/autoscaler-heal-scan-rate-limit-test.sh`.

- **Follow-up to the above: fixed a real duplicate-publish bug the initial
  fix's wider scan interval exposed, and closed three gaps a subsequent
  review found.** `scan_deepdesert_loading_responses` had no dedup guard
  before its `publish_rmq_json` call (unlike its sibling scans) and a dead
  if/else after it (both branches identical) — a re-detected flow within
  the scan's own 30s log window caused a genuine duplicate travel-response
  publish to the origin game server. Fixed by adding the same
  `deepdesert_travel_seen ... && continue` guard its siblings already use,
  before any side effect. Also: (1) the three new `*_SCAN_SECONDS` env vars
  now validate numeric input the same way `DUNE_AUTOSCALER_DEMAND_INTERVAL`
  already does — a malformed override (e.g. a duration string like this
  file's own `SINCE`/`NAMED_DESTINATION_SINCE` use) previously silently
  defeated the gate instead of falling back to a safe default; (2) each
  interval is now clamped below its log window at startup instead of only
  being asserted safe in prose, so a misconfigured override can't open a
  permanent detection gap; (3) `tests/autoscaler-heal-scan-rate-limit-test.sh`
  was never wired into `ci.yml`'s test list, so it never actually ran in
  CI — fixed, plus a new `tests/autoscaler-scan-gating-inventory-test.sh`
  that enumerates every `scan_*` function and fails CI if a future one is
  added without either the gate or a deliberate, documented exception
  (closing the structural gap that let the original oversight happen
  three times over). `scan_named_destination_failures` also now calls
  `docker ps` once per invocation instead of once per source map (3x
  fewer calls). Operators upgrading need no action.

- **Follow-up: `scan_rejected_story_returns` reopened, then re-closed, the
  same class of gap.** This function was gated as part of the original
  fix above, sharing `NAMED_DESTINATION_SCAN_SECONDS` (60s) with the
  unrelated `scan_named_destination_failures`. Upstream reverted that
  gate for this function entirely (`471c3151`, "Keep story-return
  recovery responsive") because 60s made a player waiting on a stuck
  story return wait too long — a real complaint, but the fix reopened
  the original unbounded-`docker logs`-per-tick condition for this one
  function specifically (it also runs from a faster, separate 2-second
  background loop, `follow_director_travel_demand`, not just the main
  5-second loop). Fixed by giving it its own dedicated interval,
  `DUNE_AUTOSCALER_STORY_RETURN_RECOVERY_SCAN_SECONDS` (default 5s),
  instead of either sharing the slower interval or having no gate at
  all. Verified the default is safe with a real measurement, not just
  reasoning: `docker logs --since 10m dune-director` against live
  production took ~0.44s wall-clock, negligible CPU — under a 9% duty
  cycle even if the gate fired continuously every 5s. Operators
  upgrading need no action; the new env var is optional with a safe
  default. `tests/autoscaler-heal-scan-rate-limit-test.sh` extended to
  cover this function's gate directly (a mutation-tested Eight Hats
  review found the existing test suite would pass green even with the
  gate fully removed or degraded to a no-op interval of `0` — closed).

- **Corrected a systematic wrong `volume` value affecting live container
  capacity math for 70 of the 99 `raw_resource`/`refined_resource`/`component`
  catalog items** (issue #440). Every `refined_resource`/`component` item
  whose in-repo `volume` was exactly `1.0` was wrong — a placeholder that
  was apparently never replaced with a real measurement — except one
  (`T6RefinedResourceA`, genuinely 1.0). `raw_resource` items were
  unaffected (individually measured from the start; those values matched
  the same external verification source exactly, which is what made
  trusting that source for the volume correction, not just the earlier
  `stackSize` one, reasonable). Real values range from 0.1 (most
  components — a 10x understatement at the old placeholder) to 5 (large
  fuel canisters). This directly affects give/fill's live volume-clamp
  math (`quantityThatFitsByVolume`) — the old placeholder let more into a
  volume-capped container than the game's real per-unit accounting
  expects. Operators upgrading need no migration; no schema/env change.
  See `docs/console/base-inventory.md`'s curation note. Also bulk-curated
  `stackSize` for all 91 remaining `raw_resource`/`refined_resource`/
  `component` items using the same source (issue #431) — every item in
  those three groups now has a curated stack size except two that don't
  exist in the external source and weren't pursued further (issue #441,
  closed).

- **Corrected two wrong `stackSize` values shipped in the #430 give/fill
  stack-limit work: `Oil` and `SpicedFuelCell` are 500, not 499** (issue
  #430 follow-up). Both were seeded from `GENERATOR_TYPES`' refill table,
  which turned out to be a refill *policy* value, not the engine's real
  per-item cap. An operator challenge to validate against an external
  source (dune.gaming.tools's own item data feed) found the true limit is
  500 for both, matching `addonSeedJob.js`'s pre-existing value (issue #432
  had already flagged this exact contradiction). `MelangeSpice` 500 and
  both lubricants at 100 were independently confirmed correct against the
  same source. The generator-refill table's own 499 is left unchanged —
  it's a separate, already-live system; whether it should be raised to 500
  is its own live-verified decision. See
  `docs/console/base-inventory.md`'s curation note.

### Changed

- **Give/Fill item paths now adhere to the game's per-item stack limits**
  (issue #430). The game engine enforces a per-item max stack size (Spice
  Melange, Fuel Cell, and Spice-infused Fuel Cell all 500, lubricants 100 —
  externally verified against dune.gaming.tools, see the Fixed entry above
  for the correction of an initial wrong value), but every console give/fill
  path previously wrote the full requested quantity — up to 1,000,000
  units — into a single `dune.items` row, bypassing the engine's own stack
  validation. Stack limits are now curated in `runtime/data/admin-items.json`'s
  new optional `stackSize` field (exactly like `volume`; see
  `docs/console/base-inventory.md`'s curation note before adding more) and
  enforced everywhere the console inserts item rows, case-insensitively:
  Storage/Base-container Give and Fill and player Give **split** an
  oversized quantity across full stacks plus one final remainder stack,
  completing in one action bounded by the container's real capacity
  (remaining slots/volume; a 1,000-row runaway backstop shared by the
  whole operation, including across a Give Multiple batch, exists only to
  stop pathological million-row transactions), while the
  slot-grid Add Item path **clamps** to one full stack, matching its
  deliberate one-row-one-slot placement. Responses report the outcome
  honestly: `requested`/`given`/`clamped` plus new `stacks`,
  `insertedStacks`, `clampReason` (`volume`/`slots` = real capacity, final;
  `stack-rows` = only the per-operation cap, repeat the action to add more)
  and a human-readable `message`; the player-give path, care packages, and
  the batch stop reason all state a shortfall instead of implying full
  delivery, and fill-to-capacity claims "as much as fit" only when real
  capacity — not the row cap — was the boundary. Split rows on slot-capped
  inventories claim in-range free slots (Fill and player Give previously
  used `max(position_index)+1`, which after any high-end Give would have
  landed rows beyond `max_item_count`, outside the engine's slot grid).
  Items without catalogued stack data keep the previous single-row behavior
  unchanged. Operators upgrading need no migration; pre-existing over-limit
  stacks are not rewritten.

- **Tier 3 recovery-code login (BETA, behind `CONSOLE_TOTP_ENABLED`)** (RFC
  `docs/rfc-console-auth.md` §2.3). An operator who has lost their authenticator
  signs in with their password plus one unused recovery code (the code
  substitutes for the TOTP factor only, never the password). A successful
  recovery login does not grant a normal session -- it forces a restricted
  re-setup that enrolls a fresh TOTP secret and issues a fresh 10-code recovery
  set, invalidating all remaining old codes (§2.3). Recovery codes are
  single-use; a wrong password never consumes one. New audit events
  `auth.recovery-code-consumed` and `settings.totp-regenerated`. Inert while the
  flag is off (default). Credential rotation with scoped session invalidation
  is covered by the entry below.

- **Tier 3 credential rotation now revokes other password/TOTP sessions and
  requires fresh proof-of-possession (BETA, behind `CONSOLE_TOTP_ENABLED`)**
  (RFC `docs/rfc-console-auth.md` §2.3/§5, issue #407 phase 6).
  `POST /api/settings/admin-password` now requires a fresh TOTP code (in
  addition to the current password) before rotating the password whenever a
  second factor is enrolled -- the existing session cookie is no longer
  sufficient proof on its own. On success, every other password/TOTP-
  authenticated session is revoked (scoped invalidation: Discord- and future
  passkey-authenticated sessions are untouched); the acting session survives.
  Rejected attempts (wrong password, missing/wrong TOTP code) revoke nothing.
  This endpoint is now rate-limited the same way the login route already is
  (8 attempts/key, 32 global, 15-minute block), closing a gap where a stolen
  session cookie could otherwise be used to brute-force the TOTP factor with
  no throttling. New audit event `auth.password-changed.sessions-revoked`.
  Inert while `CONSOLE_TOTP_ENABLED` is off (default) or no second factor is
  configured. The settings-panel UI does not yet send a TOTP code with this
  request -- rotating the password via the UI while TOTP is enrolled will
  correctly fail with `totpRequired` until the frontend (phase 7) ships; the
  route itself already accepts a `totpCode` field. Frontend wiring and the
  documented rotation runbook (RFC §2.3) are later phases.

- **Tier 3 console auth (BETA, behind `CONSOLE_TOTP_ENABLED`, default OFF):
  password + mandatory TOTP with authenticator enrollment** (RFC
  `docs/rfc-console-auth.md` §2.3/§4). Adds the backend flow: a first password
  login with no second factor set up issues a short-lived, restricted enrollment
  session and returns `enrollmentRequired`; `POST /api/auth/2fa/setup` returns a
  TOTP secret + `otpauth://` URI; `POST /api/auth/2fa/confirm` verifies a code,
  commits the factor, and shows 10 one-time recovery codes once. Once enrolled,
  password login also requires a 6-digit code, verified with per-step replay
  prevention. **With the flag unset (default), password login is byte-identical
  to today (single factor)** -- the flag is off during incremental rollout until
  the console UI that drives enrollment lands (a later phase), and becomes the
  default then. Enrollment sessions are confined by an allowlist gate to the
  `/api/auth/2fa/*`, `/me`, and `/logout` endpoints only. New audit events:
  `auth.2fa.setup`, `auth.2fa.confirm`, `settings.totp-setup`, and `auth.login`
  now carries an outcome/reason. Recovery-code login and credential rotation are
  later phases.

- **Discord OAuth tier resolution is now fail-closed when the bot handoff is
  configured** (issue #401, RFC `docs/rfc-console-auth.md` §2.1). Three
  operator-visible behavior changes for handoff-configured installs:
  (1) a handoff failure of any kind (bot down, bad signature, stale payload)
  now denies the sign-in instead of silently falling through to the static
  `DISCORD_OAUTH_OWNER_ALLOWLIST` -- the fail-open privilege escalation the
  RFC's §1.1 describes; denials are recorded as `auth.handoff-denied` with a
  reason code and the denied user's id in the audit log.
  (2) `DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP` is no longer required to complete
  Discord sign-in when the handoff is configured -- the bot is the tier
  source; prune stale allowlist entries (see `.env.example`).
  (3) a half-configured handoff (some but not all of secret/URL/guild set,
  or a non-http(s) URL) disables Discord sign-in with a boot warning naming
  the problem, instead of silently behaving as if no handoff existed.
  Password sign-in and installs without any handoff config are unaffected.
  OAuth callback failures now render an HTML error page with a link back to
  the sign-in screen instead of raw JSON.
- **Security (CRITICAL, issue #403): `POST /api/auth/discord/exchange` no longer
  mints an owner session for any valid Discord token.** The endpoint (the
  fork-only Atrium single-auth flow) previously granted a full **owner** console
  session to anyone who could complete a Discord OAuth whenever the optional
  `ATRIUM_ALLOWED_DISCORD_USER_ID` gate was unset -- an unauthenticated-to-owner
  privilege escalation. It now (1) **fails closed** when that gate is unset
  (denies rather than granting a session) and (2) mints a read-only **observer**
  session instead of owner, even for the configured user -- the Atrium page gate
  authorizes on user id, not tier, so observer suffices. Operators using the
  Atrium flow must set `ATRIUM_ALLOWED_DISCORD_USER_ID`; console administration
  uses the password or Discord sign-in flows, not this endpoint. See
  `.env.example`.

- Merged `upstream/main` into this fork's `main` (issue #279), resolving 198
  commits of divergence and 23 real file conflicts (auth/policy/RBAC/Discord
  adapter surface). Notable outcomes:
  - Adopted upstream's opaque session-cookie design (`auth.js`) in place of
    this fork's own cookie-embedded-tier design. The fork's design allowed a
    signature-valid cookie whose session had no matching in-memory entry to
    be "resurrected" with the tier/identity embedded in the cookie itself --
    confirmed exploitable (anyone holding `sessionSecret` could forge an
    arbitrary-tier, including owner, session for an id that was never issued)
    and confirmed to defeat session revocation entirely (a tier downgrade or
    password rotation had no effect, since any Map eviction re-synthesized
    the original tier from the cookie). See CRITICAL issue #309.
  - Adopted upstream's `policy.js` (validated policy documents, atomic
    persistence to `runtime/generated/iam-policies.json`, an explicit
    owner-lockout guard on `settings:write`) in place of this fork's version,
    which had none of the three and could not actually persist a policy
    change across a restart.
  - Adopted upstream's path-traversal fix in `httpSafety.js`'s
    `safeStaticTarget()` (real `path.relative()` containment check; the
    fork's own string-prefix check silently broke static asset serving on
    Windows and could be tricked by a sibling directory sharing a prefix).
  - Found and fixed 4 Discord adapter routes (`ANNOUNCEMENTS`, `MAINTENANCE`,
    `LOGS`, `MAP_STATE`) that had no authorization capability check at all in
    this fork -- upstream's independent implementation of the same routes
    correctly gates all four. See issue #315.
  - Kept this fork's own `duneDb.js` container-health implementation
    (`addonOpsContainerHealth()`) over upstream's `services/containerHealth.js`
    -- confirmed via live testing (issue #246) that `docker stats` has no
    `--filter` flag; upstream's version passes one anyway and does not work.
  - Kept this fork's own self-scoped-capability design
    (`SELF_SCOPED_CAPABILITIES`/`requireSelfScopedCapability()` in
    `integrations/discord/policy.js`, FINDING-LINK-2) -- upstream has no
    equivalent fix and still tier-gates `PLAYER_LINK_WRITE`.
  - Corrected a merge-introduced bug where `OPS_*` Discord capabilities were
    initially added to the `moderator` tier following the surrounding
    `*_READ` pattern, before upstream's own test
    (`discordPolicy.test.js`, "OPS capabilities are granted only to admin and
    owner tiers") caught that this is deliberately admin/owner only.
  - All 23 conflicts resolved with real test verification at each step
    (1312/1313 `console/api` tests passing -- the 1 failure is a
    known-good local-`HEAD`-vs-working-tree artifact of the merge being
    uncommitted at test time, not a real regression; full `console/web`
    TypeScript build + Vite bundle succeeds).

### Added

- Two new addon-bridge test suites closing a real, previously-untested gap
  (#308): `console/api/test/bridgeActionContract.test.js` asserts every
  `ops.*` addon-bridge action's real handler function (called directly, no
  HTTP) returns a response shape carrying its own unique discriminator field
  and none of the other actions' — the exact class of dispatcher-wiring bug
  (e.g. an `if`-chain reordering) that could silently route one action's real
  call to a different action's response shape without a hard crash.
  `console/api/test/bridgeActionDispatch.test.js` spawns the real
  `src/server.js` and asserts every documented `ops.*` action responds 200
  over the actual HTTP bridge route individually — this is the test that
  would have caught the real 2026-08-10 `containerHealth` incident (a missing
  `if (` causing a hard `SyntaxError` at module-import time), confirmed by
  directly reproducing that exact syntax error against current code and
  observing this new test fail with a clear, isolated signal instead of the
  original incident's opaque, unrelated-looking timeout. Both tests are
  complementary, not redundant — verified each independently by intentionally
  breaking the corresponding defect class and confirming a real failure, then
  restoring.
- Two new addon-bridge actions, `ops.health.postgres` and `ops.health.rabbitmq`
  (`addonOpsPostgresHealth()`/`addonOpsRabbitmqHealth()` in `duneDb.js`), for
  the `dune-ops-observability` addon's per-container metrics grid rebuild
  (addon repo issue #133). Both are pure PromQL reads against the
  already-deployed, already-scraped `dune-postgres-exporter`/
  `rabbitmq_prometheus`-plugin metrics (part of the existing opt-in
  `dune metrics start` stack — no new container, exporter, port, or secret).
  Queries are lifted directly from `runtime/metrics/rules/postgres.yml`'s and
  `rabbitmq.yml`'s own alert expressions, not invented separately, so a UI
  number and an Alertmanager warning always describe the identical
  underlying query. `promScalar()` gained an injectable `fetchImpl` parameter
  (defaults to the real `fetch`) and a new sibling `promVector()` for
  naturally per-instance queries (RabbitMQ's two brokers) — both exported
  for direct unit testing without a live Prometheus instance.
- Discord OAuth as primary sign-in method on the login page. Password login is
  available as a secondary, collapsible option when OAuth is configured.
- Local static file mount (`runtime/local-static` → `/app/web-dist/atrium`)
  so operators can serve custom pages from the console domain. Directory
  is gitignored — content is per-deployment and never pushed upstream.
- Atrium page access control: the `/atrium/` path requires a valid session
  and checks `ATRIUM_ALLOWED_USER_ID` against the session's Discord user ID.
  Unauthorized users see a friendly access-denied page.
- `POST /api/auth/discord/exchange` endpoint — accepts a Discord Bearer
  access token, validates it, and returns a console session cookie + CSRF.
  Used by the Atrium page for single-auth flow. Optional user-ID gate via
  `ATRIUM_ALLOWED_DISCORD_USER_ID` env var.
- Static file server now resolves directory paths to `index.html`
  (`/atrium/` → `/atrium/index.html`).
- RBAC Phase 3 — signed handoff tier resolution (Mechanism B, #135). The console
  can now resolve a Discord user's effective tier for the configured home guild
  by calling the ACP bot's `resolve-console-tier` endpoint and verifying the
  HMAC-signed response. No unsigned tier claim can produce a tiered session.
  New module: `console/api/src/integrations/discord/handoff.js`. New config keys
  in `.env.example`: `DISCORD_BOT_HANDOFF_SECRET`, `DISCORD_BOT_HANDOFF_URL`.
- When the handoff is not configured (no secret, no URL, or no home guild), the
  OAuth callback falls back to Phase 2's owner-bootstrap gates — zero new
  required config, no operator breakage (Strict Requirement 0).
- RBAC Phase 4 — route & panel capability gating. Server-side `rbac.js` enforces
  tier-based access on every API route (160+ entries, exact + regex patterns);
  `/api/auth/me` returns per-tier capabilities. Client-side `App.tsx` filters
  navGroup tabs by capability (UX only — server remains authoritative). 40
  unit tests covering tier ladder, capability sets, fail-closed session
  resolution, route pattern matching, and tier-appropriate gating.
- `GET /api/integrations/discord/catalog` — Discord command catalog endpoint,
  Phase 1 of the automated command-discovery design
  (`docs/rfc-command-discovery.md`, issue #337). Returns a machine-readable
  catalog (names, descriptions, capabilities, minimum role tier, param shape)
  for every live Discord adapter route, composed from the existing
  `DISCORD_LIVE_ADAPTER_ROUTES`/`DISCORD_CAPABILITIES` tables rather than a
  second hand-maintained copy. `buildCommandCatalog()` asserts full,
  bidirectional coverage against the live-route list and throws on drift —
  intended to replace the bot repo's (`arrakis-control-panel`) manually
  reconciled route classification, which has required five separate
  corrections to date. Bearer-token auth only, matching `/health` (read-only
  route metadata, not game or player data). `/health` also gains a new
  `protocolVersion` field for future version-negotiation. New
  `policy.js` export: `minTierForCapability()`, so this and any future
  consumer can derive a capability's minimum tier from the real
  `CAPABILITY_BY_TIER` table instead of hand-maintaining a parallel one.
  Phases 2-4 (bot-side generator, bot runtime consumption, dynamic
  refresh/autocomplete) are separate, future work — not included here.

### Security

- Cherry-picked upstream `3ca8c4c` ("fix(backups): preserve env ownership during scheduled
  tasks", upstream v1.3.67) — `.env` is no longer silently rewritten as root-owned when
  a systemd timer triggers Compose project-name resolution. Existing non-root-owned `.env`
  files now have their ownership preserved (`chown --reference`) before the atomic `mv`
  replacement, and when the project name is already correct the function is a no-op
  (no file write at all). Documented as INC-2026-07-27-001.
- Session cookies now carry the user's tier and ID in the HMAC-signed payload. When
  the console restarts and in-memory sessions are lost, the synthesized session
  preserves the original tier instead of defaulting to owner (#157). Legacy cookies
  (pre-RBAC or plain session-id format) continue to synthesize as owner — backward
  compatible per Requirement 0.
- Session cookies (`asc_session`) and OAuth state cookies (`discord_oauth_state`) always
  include the `Secure` flag by default. Operators running the console locally over plain
  HTTP can set `ADMIN_SECURE_COOKIES=0` in `.env` to opt out.
- **Grafana admin password is now auto-generated on first `dune metrics start`/`restart`, replacing the static, checked-in `admin`/`admin` default** (#307). `GF_SECURITY_ADMIN_PASSWORD` previously had no generation mechanism at all, unlike every other cross-process secret in this repo (RMQ, alert-relay token, FLS API key all use `openssl rand -hex`). New `ensure_grafana_password()` in `runtime/scripts/metrics-stack.sh` mirrors the existing `ensure_alert_relay_token()` pattern exactly: `openssl rand -hex 16` on first use, written to `runtime/secrets/grafana-admin-password.txt` with `chmod 600`, exported as `METRICS_GRAFANA_PASSWORD` so Docker Compose's existing `${METRICS_GRAFANA_PASSWORD:-admin}` fallback picks up the real value transparently — no `docker-compose.metrics.yml` change needed. Idempotent (`[ ! -s "$password_file" ]` guard): an existing deployment's next `dune metrics start`/`restart` gets a real password generated silently, with zero risk of locking out an operator who already changed it manually (their existing `.env`-set `METRICS_GRAFANA_PASSWORD`, if any, still wins per Docker Compose's own env-var precedence). 5 new tests in `tests/metrics-stack-unit.sh`, mirroring the existing alert-relay-token test block exactly (auto-provision, mode 600, correct byte length, not the literal string `"admin"`, and idempotency across a second `start`).

### Fixed
- **Every raw `docker run`-managed container now carries an explicit `com.docker.compose.project` label** (#246). `dune-postgres`, `dune-rmq-admin`, `dune-rmq-game`, `dune-director`, `dune-text-router`, and every `dune-server-*` game instance are started by this repo's own orchestration scripts (`start-postgres.sh`, `start-rabbitmq.sh`, `start-director.sh`, `start-text-router.sh`, `start-server-gateway.sh`, `start-server-overmap.sh`, `start-server-survival-1.sh`, `spawn-server.sh`), not `docker-compose.*.yml` — so they previously had no Compose project label at all (`dune-postgres` had the *wrong* one, `postgres`, inherited from an unrelated Compose invocation on the same host). This made them invisible to any bridge action scoped by that label, including `ops.health.containers` (#240/#244) — an operator or addon querying per-container health would see only the Compose-managed side-services (console, metrics stack), never the actual game server, database, or message broker containers, with no indication anything was missing. Every affected script now passes `--label "com.docker.compose.project=${DUNE_COMPOSE_PROJECT_NAME}"` (already resolved and exported by `runtime-env.sh`, which every one of these scripts already sources). Zero-risk on upgrade: every script already `docker rm -f`s and recreates its container on every start, so the label takes effect the next time each container naturally restarts — no separate migration step, no change to any running container until then. New static test `runtime/tests/test-container-compose-labels.sh`, wired into CI, verifies every raw-`docker run` container's invocation carries this label.
- **Broadcast enabled via env var** (#214). `discordWritesEnabled()` now checks `DUNE_DISCORD_WRITES_ENABLED=1` instead of hardcoding `false`.
- **LOGS / MAP_STATE / MAINTENANCE routes now have real handlers** (#211, #213). Three adapter routes caused 8 bot slash commands to 404. LOGS tails container logs; MAP_STATE returns per-map status; MAINTENANCE runs `dune ready`.
- **Backups + Announcements wired to real data** (#212). `/dune data backups` now runs `dune db list`. `/dune ops announcements` reads from `services/playerAnnouncements.js`. Both previously returned empty stub arrays.
- **Backups + Announcements wired to real data** (#212). `/dune data backups` now runs `dune db list`. `/dune ops announcements` reads from `services/playerAnnouncements.js`. Both previously returned empty stub arrays.

- Item display names in `playerInventory`, `playerOwnedStorageQuery`, `guildStorageQuery`,
  `searchItemsInContainers`, and `searchItemsInPlayerInventory` now resolve against the
  `adminItemMetadata()` catalog instead of showing raw `template_id`s. Added shared
  `enrichWithDisplayName()` helper. Fixed `ContainerVehicle` name conflict with
  `admin-vehicle.json` preferring `admin-items.json`'s display name.
- Storage and item-find embeds now match Core's actual response payload shape
  (`{grouped, rows, count}`) instead of the never-implemented `{groups, matches}` contract.
  Added `containersAsGroups()` helper for container rows.
- Building types (Sub-Fief Console, Small Storage Container, Fabricator, etc.) now resolve
  to real display names via `adminBuildingMetadata()`/`resolveBuildingDisplayName()` instead
  of raw `building_type` IDs. Catalog individually verified against `dune.gaming.tools`.
- Non-storage placeables (Water Shipper Door, Blood Purifier) no longer appear in container
  listings — added `EXISTS (select 1 from dune.inventories...)` filter to
  `playerOwnedStorageQuery()` and `guildStorageQuery()`.
- Fixed `verify/characters/unlink` routes: repointed from the never-existent
  `player-links-*` routes to Core's real `players/link/verify`, `players/accounts/list`, and
  `players/accounts/unlink`. Removed broken `playerLinks()`/`playerUnlinkV2()`.
- Phase-one 1:1 linking constraint: `linkPlayerProvider()` and `linkAdditionalAccount()`
  reject linking a second character to the same Discord account with a lore-styled error
  message.
- Same-character re-link short-circuit: re-linking an already-linked character is now an
  immediate no-op (`{ok: true, alreadyLinked: true}`) with no whisper, no Steam OAuth
  round-trip, and no rejection at the end of a pointless flow.
- `players-accounts-list` and `players-accounts-unlink` added to `config.js`'s runtime
  `paths`/`methods` object and `UPSTREAM_CONTRACT` — previously added to
  `DEFAULT_PATHS`/`DEFAULT_METHODS` but never to the runtime object (same class of gap as
  the `players-link-verify` bug).
- `formatLinkEmbed` now checks `payload.alreadyLinked` first, showing an "Already Linked"
  message with Core's verbatim lore text instead of the generic "Character Linked" embed.

### Added

- Engine reverse-engineering deliverable (issue #148, Phases 1-4): `docs/engine/command-catalog.md`
  now maps the full Funcom engine admin-command surface (all 861 compiled-in
  command names, classified by domain; regenerable via
  `docs/engine/generate-command-catalog.py`). Phase 2 verified the FLS
  ServerCommand channel is a narrow allowlist (26 live probes rejected "unknown Server
  Command"; positive-control KickPlayer dispatch proved the probe path) — the 855-command
  `UDuneServerCommandsCheatManager` cheat-exec table is not reachable over FLS, so no
  engine-native container-fill command exists. Phase 3 documents the complete FLS
  transport contract (rabbitmq exchange `heartbeats`/routing `notifications`,
  `fls_backend` identity, two-hop base64 envelope, per-command parameter contracts).
  Phase 4 scoped console features to the verified surface (11 of the 13 FLS-VERIFIED
  commands exposed in the console UI) and filed #149 for the one gap worth a console
  action (engine-native `ServiceBroadcast` restart-warning is CLI-only today;
  `SpecializationXP` is already covered by the console's `specialization-max` DB path).
- Atrium console Storage tab: new "Apply Fills (Restart Survival)" action that restarts the
  survival game server via the existing `POST /api/server/restart-service` endpoint after a
  danger-styled confirmation dialog warning that all connected players will be disconnected.
  Container fill rows inserted into `dune.items` are claimed by the game engine only on
  server startup — proven via the `dune.item_audit_log` audit trigger (bulk claim bursts at
  2026-07-31 04:40:52Z and 05:01:44Z, both startup reads; a live leave-and-return test
  showed no engine claim on actor respawn). Documented as INC-2026-07-31-001.
- `POST /api/storage/{storageId}/fill-item` endpoint: fills a container (placeable storage
  or container vehicle) with refined resources or components, respecting both item-slot
  and volume limits. Restricted to items classified as `refined_resource` or `component`
  in `admin-items.json`. Sets `volume_override` on inserted items. Added `fillItemToStorage()`
  in `duneDb.js`, `resolveFillableCatalogItem()`/`resolveItemVolume()` in `adminCatalog.js`.
- Extended `GET /api/storage` to include container vehicles (from `dune.vehicles` +
  `dune.actors`) alongside placeable storage buildings. Each row now has a `type` field
  (`"placeable"` or `"vehicle"`).
- Added `group` and `volume` fields to 75 items in `runtime/data/admin-items.json`
  (21 refined resources, 54 components) for use by the fill-item endpoint.
- Console RBAC Phase 2 (issue #151): optional Discord OAuth sign-in for the
  Web Console. New `GET /api/auth/discord/start` + `/api/auth/discord/callback`
  routes, `/api/auth/me` identity endpoint, tiered sessions
  (`owner`/`admin`/`moderator`/`player`) on the existing HMAC session cookie,
  and a Discord sign-in button on the login screen when configured. Fully
  opt-in — with no `DISCORD_OAUTH_*`/`DISCORD_HOME_GUILD_ID` env vars set,
  the console behaves exactly as before (password sign-in, single owner
  session). Owner-tier bootstrap is fail-closed: requires
  `DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP=1`, home-guild membership, and the
  user's snowflake in `DISCORD_OAUTH_OWNER_ALLOWLIST`; an empty allowlist
  denies all Discord owner sessions, with the admin password remaining the
  owner fallback. `DISCORD_OAUTH_CLIENT_SECRET` may live in
  `runtime/secrets/discord-oauth-client-secret.txt` (never auto-created).
  Implemented behind the plan in
  `docs/security/console-rbac-implementation-and-testing.md` (Phase 2 of 5);
  role-mapped tiers await Phase 3's signed bot handoff (#135).

### Fixed
- **Broadcast enabled via env var** (#214). `discordWritesEnabled()` now checks `DUNE_DISCORD_WRITES_ENABLED=1` instead of hardcoding `false`.
- **LOGS / MAP_STATE / MAINTENANCE routes now have real handlers** (#211, #213). Three adapter routes caused 8 bot slash commands to 404. LOGS tails container logs; MAP_STATE returns per-map status; MAINTENANCE runs `dune ready`.
- **Backups + Announcements wired to real data** (#212). `/dune data backups` now runs `dune db list`. `/dune ops announcements` reads from `services/playerAnnouncements.js`. Both previously returned empty stub arrays.
- **Backups + Announcements wired to real data** (#212). `/dune data backups` now runs `dune db list`. `/dune ops announcements` reads from `services/playerAnnouncements.js`. Both previously returned empty stub arrays.

- Adopted upstream's revert of a Compose `name:` pin that this fork had
  added and upstream correctly reverted: hardcoding a project name
  would have silently orphaned existing operators' game/database
  volumes on their next update if their install directory wasn't named
  exactly `dune-awakening-selfhost-docker` (#126, adopting upstream
  `443152d`).
- Adopted upstream's fix for a gitleaks configuration regression this
  fork had introduced: pointing `--config` at `.gitleaks.toml` without
  `[extend] useDefault = true` silently replaced gitleaks' entire
  built-in detection ruleset with just this repo's allowlist, disabling
  real secret detection on that CI scan path. Verified first-hand with
  a synthetic AWS-key-format test before and after the fix (#126,
  adopting upstream `1bbc3b6`, which also adds a permanent regression
  test guarding against this exact class of bug recurring).
- Fixed `tests/security-pr-checks.sh`'s gitleaks changed-file scan
  never loading this repo's own `.gitleaks.toml` allowlist at all (it
  was resolving relative to a throwaway staging directory, not the
  real repo root), causing false-positive blocks on legitimate,
  already-allowlisted content (#108).
- Fixed `console/web`'s container-status-line parsing
  (`isHomeStopComplete`, `hasRestartStopSignal`, `hasRestartStartSignal`,
  `isHomeStartComplete`) silently failing to match `docker ps`-style
  output padded with multiple spaces/tabs between the container name
  and its status (#108).

### Documentation

- Added `docs/incidents/INC-2026-07-31-FILL-ITEMS-VISIBLE-ONLY-AFTER-RESTART.md`
  documenting the investigation proving that fill-item rows inserted into `dune.items`
  for container inventories are claimed by the game engine only on server startup
  (audit-trigger burst evidence plus a live leave-and-return test with no engine claim),
  and the "Apply Fills (Restart Survival)" console action that makes the required
  restart explicit. Documented as INC-2026-07-31-001. Relates to the prior row-shape
  fixes (`be5081a`, `65dd632`, `c5c486f`), which were confirmed not to resolve in-game
  visibility on their own.
- Revised `docs/security/audit-2026-07-04.md` following direct,
  detailed technical review from the upstream maintainer. Corrected
  several severity ratings that had conflated verified vulnerabilities
  with privileged architecture, defense-in-depth opportunities, and
  hypothetical post-compromise impact; corrected specific factual
  claims (this codebase does not have a session-fixation
  vulnerability, the Funcom token file is already `0600` not `0644`,
  the self-update helper does not use Docker's `--privileged` flag,
  CSRF-on-GET is not a vulnerability here since no GET route mutates
  state); added exact reviewed commit SHAs and an explicit
  classification (verified / architectural risk / defense-in-depth /
  already remediated) to every finding (#125).
- Corrected `docs/security/generated-command-auth-token.md`, which
  described a generated-token architecture as currently active when
  it was in fact reverted by the upstream maintainer on 2026-07-07 —
  added a prominent status banner stating the actual current state
  and why the generated-token approach was reverted, rather than
  leaving a stale document that could mislead a future contributor
  into reintroducing the same regression (#125).

## v1.3.65 (upstream base, this fork's `main` as of this changelog's creation)

Everything prior to this changelog's creation is upstream `Red-Blink`
history plus this fork's own accumulated feature work (Discord OPS
route wiring, Spice Melange resource-summary rework, Steam-link
character linking on the bot side, the SteamCMD CDN outage incident
report, and others) — not individually itemized here since this file
did not exist yet to capture them as they happened. See `git log` and
the PRs referenced in `docs/security/`, `docs/discord-integration/`,
and `docs/incidents/` for that history.
