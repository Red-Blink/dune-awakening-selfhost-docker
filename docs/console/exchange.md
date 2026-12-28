# Market Board (Exchange)

**Status:** Current | **Last Updated:** September 2026

The Market Board is a **read-only** view of the in-game CHOAM exchange. It reads the
game's own exchange tables (the game writes them; the console never mutates them) so
an admin can see what is currently listed for sale — prices, stock, and sellers — at
a glance, using the Console's theme and components.

See [API-REFERENCE.md](API-REFERENCE.md#market-board) for the endpoint contract.

The panel has four tabs: **Exchange** (the read-only board below), **Bot
Items** (the Market Bot's editable catalog — see [Bot items](#bot-items-catalog-overrides)), **Instant Buyback**
(items the bot buys right after a player lists them — see [Instant Buyback](#instant-buyback)),
and **Transactions** (completed-order activity). Switching tabs keeps filters and
unsaved Bot Items. If the active seed plan or saved item overrides change while an edit is open, the editor keeps the original draft available for review and pauses saving until the current plan is reloaded. Above the tabs, accounts with Market Bot access see the next
reseed, the next buyback, and whether safety backups are on. Accounts with write access can start both runs. **Seller Filters** and **Market Bot Settings** work the same from every tab.

## What it shows

The board shows **one row per item** with its grades, **best price**, **stock**, and
**listing count**. Item name, category, tier, and icon come from the local
`runtime/data/admin-items.json` catalog (`template_id` falls through as the name when
the catalog has no entry). **Player vs. Bot** compares the cheapest player listing with
the bot price of the **same grade** and names that grade.

Four tiles filter the board: all items, items sold by players, items sold by bots, and
items that players offer below the bot price. Search applies while typing; category,
tier, and grade narrow the list further.

Selecting an item opens its details beside the list: the individual sell orders per
grade with their resolved seller, the recorded sale prices of the last 30 days, and
links to the item's bot price and its transactions. **Hide Seller** adds the seller to
the blacklist described under [filter configuration](#filter-configuration-seller-filters).

### Seller resolution

A listing's seller (`owner_id`) is resolved the same way the Players page resolves a
character: `dune.actors.owner_account_id → dune.player_state.character_name`, falling
back to the actor's `class`, then `Unknown`. `player_state` is the decryption view, so
this works without touching encrypted account data.

## Bot listing identification

This is the one piece worth understanding before trusting the `Bot listings` filter.

- The **only** database-level signal that an order is not a real player's is
  `dune.dune_exchange_orders.is_npc_order` (a boolean).
- Every `is_npc_order = true` order belongs to the in-game CHOAM broker NPC (a single
  actor whose class is `Revy`). External market-bot tools operate by posting their
  sell orders **as this NPC**, so in practice `is_npc_order = true` is *the bot
  channel*.

Consequences, by design:

- `is_npc_order = true` lumps the game's own NPC vendor together with any bot posting
  through it — you **cannot** distinguish one bot tool from another at the database
  level.
- A bot that instead lists through a **normal player account** would be classified as
  a *Player* listing, not a *Bot* listing. So `is_npc_order` alone is a **necessary
  but not complete** definition of "bot".

To cover that gap without a schema change, the board lets an admin widen the
definition with a configurable **allowlist of bot owner ids** (see below). The
effective rule is:

- **bot** = `is_npc_order` **OR** `owner_id ∈ botOwnerIds`
- **player** = not a bot (not `is_npc_order` and not in `botOwnerIds`)
- **all** = no owner filter

The board defaults to **All Items**; switch to **Sold by Players** to focus on
real player activity (most servers are dominated by NPC/broker stock) or **Sold by
Bots** to see only bot/broker stock.

## Filter configuration (Seller Filters)

**Seller Filters** opens a small overlay with two editable lists:

- **Bot user ids** — owner ids to treat as bot listings, unioned with `is_npc_order`
  as described above. Use this to capture bots that post through player accounts, or
  bots run by other tools. The in-game broker (Revy) appears here as a built-in,
  removable entry: it is classified as a bot via `is_npc_order` rather than an id, and
  removing it (persisted as `includeNpcBroker: false`) stops treating its orders as
  bot — they then fall under player/all like any other seller. Restore it any time.
- **Blacklisted ids** — owner ids to hide from the market entirely. A blacklisted
  seller is excluded from **every** view and every owner filter (including "All").

Both lists are stored **console-side only**, in
`runtime/generated/exchange-config.json` — **no game data is changed**. Ids are
validated as numeric owner-id strings, deduped, and length-capped. Saving the config
is a mutation: it is rate-limited and written to the audit log (only the id counts
are recorded, no personal data). Blacklisting is a moderation action — it changes
what the market shows — which is why every change is audited.

## Transaction history

The **Transactions** tab shows completed orders as they were recorded, newest first.
Tiles report the number of sales, units, per-unit-price × quantity value, and the
average sale, each compared with the period before when recording covers it. A chart
shows the sales over time by party; selecting a column or one of the top items filters
the table. Filters cover item or owner, period, party type, and exchange. Opening a row
shows its order references. **Export CSV** saves up to 10,000 filtered rows in one bounded request. Formula-like text is escaped for spreadsheet safety, and separators and quotation marks are quoted. Re-export from the Console if a spreadsheet application rewrites the CSV. PostgreSQL
`bigint` ids and amounts stay decimal strings through the API and are formatted in the
browser without JavaScript number rounding.

Recording is installed automatically when the Console starts. The history
lives in the Console-owned `console_market_history.transactions` table, outside
the `dune` schema. A lightweight trigger on
`dune.dune_exchange_fulfilled_orders` captures both new completion rows and the
positive delta when Funcom aggregates a later partial sale by increasing an
existing row's `stack_size`. It snapshots the primary, source, and original
order references and owners, the raw completion type, item, grade, durability,
per-unit price, and exchange id. The UI deliberately labels the primary order
owner as the transaction's **Party** rather than guessing buyer/seller roles:
the fulfilled-order table does not preserve a buyer id for every completion
path. Raw references remain available for future verified completion-type
mapping and market-price recommendations.

Capture is observability only. The trigger catches its own errors and returns
the game row unchanged, so missing custom objects or future schema drift cannot
reject an in-game purchase. The Console reconciles the trigger every five
minutes because a game migration that recreates the fulfilled-orders table
would remove attached triggers. Existing fulfilled rows are not backfilled:
they may represent aggregated activity with no trustworthy event time, so
presenting them as new transactions would be misleading.

History is retained indefinitely by default and is included in normal full
database backups. Set `ADMIN_MARKET_HISTORY_RETENTION_DAYS` to a value from 7
through 3650 to remove older history during reconciliation; `0` keeps all
records. Blacklisted Exchange owner ids are omitted from the Transactions tab,
and configured bot owner ids are classified as **Market Bot** while native
`is_npc_order` rows remain a separate **NPC Broker** party type.

## Market Bot

**Market Bot Settings** opens the console-managed **Market Bot**
(ported from [jeffstokes72/eda-exchange-bot](https://github.com/jeffstokes72/eda-exchange-bot),
which itself ports Easy Dune Admin's exchange seeder — the same engine the EDA
Exchange Bot addon drives through the scheduler bridge, now first-class):

- **Market reseed** stocks the CHOAM exchange with NPC sell listings from the
  **active seed plan** (the bundled catalog at `runtime/data/market-seed-plan.json`
  by default, or an operator-named CSV-backed list; [what the bundled plan leaves out, and why](market-seed-coverage.md)) at a configurable price
  multiplier. Every run is **backup → clear the bot's own listings on that
  exchange → seed**; player listings are never touched. Standalone augment items
  are seeded with their stat rolls pinned to the bottom 20% of their ranges; the
  schedule's **augment pricing** option sells them either below their schematics
  (half the pattern's price at the same grade — the default) or at the plan's
  original prices. Either way, buying the pattern and crafting for a better roll
  stays the premium path.
- **Named seed plans** let the operator keep more than one seeding list. The
  Market Bot window has a seed-plan dropdown, a friendly-name field, and **Set
  as Active Plan** to choose which list reseeds and buyback caps use. **Download
  CSV** exports the selected plan with the Items tab's edits applied (prices,
  listing counts, on/off switches, and added items). The destination server
  applies its own schedule and item overrides to the imported plan. **Upload CSV** imports a file
  from the operator's computer as the current seeding list (creates or replaces
  a named custom plan and makes it active). **Save as New Plan** stores the
  selected plan plus the Items edits as a new named plan without making it
  active. The bundled plan is read-only and is never overwritten; custom plans
  live in `runtime/generated/market-bot/plans/`. CSV columns are `template_id`,
  `display_name`, `kind`, `stack_size`, `price`, `category_mask`,
  `category_depth`, `quality_level`, `special_boost`, `listings`,
  `durability_cur`, `durability_max`, and `enabled` (`false` keeps the row in the
  plan but the bot skips it; the Items tab can switch it back on; blank means
  on). Uploads must be UTF-8 CSV
  with only those columns: extra metadata, SQL/JSON/HTML, spreadsheet formulas,
  and non-numeric cells are rejected. Missing fields are filled from the bundled
  catalog; a `template_id` without a grade expands every bundled grade of that
  item. Unsafe template ids are rejected.
- **Category multipliers** (1–5x, default 1 = no change) additionally scale the
  seeded prices of three endgame categories on top of the base price multiplier:
  **augments & augment schematics** (matched by template, so the augment pricing
  discount and the multiplier always agree on what an augment is), **ranked
  armor** (worn gear at grades 1–5, including stillsuits and radiation suits),
  and **ranked weapons** (grades 1–5). Armor and weapons are identified by the
  exchange's own taxonomy — the top-level category in the high byte of
  `category_mask` (0 = armor/garments, 1 = weapons) — so grade-0 stock of the
  same gear and every other catalog row keep the base multiplier alone. The
  multiplier is applied before the usual stepped price rounding, and relative
  pricing within a category is preserved (a discounted augment item stays at
  half its pattern's price when both are boosted).
- **Commodity stacks** let the operator set how many full listings of selected
  base-useful commodities each reseed writes (1–20, default 2 — the bundled
  plan's `listings_per_grade`). Units per stack stay at the plan maximum, so
  10 Fuel Cell stacks is 5,000 units. The allowlist is power fuels and
  lubricants, windtrap filters, spice (melange, residue, flour sand, spice
  sand), refining ingots, building materials, schematic pattern fragments, and
  iodine pills. Everything else keeps the plan default. Buyback caps are
  per-unit and do not change.
- **Remove NPC listings** (unseed) empties the bot's own listings on the selected
  exchange without reseeding — the "clear market" ability the EDA bot had before
  Market Bot became console-native. The console counts the bot's listings
  read-only first and only takes a backup + clears when there is something to
  remove. Player listings and pending seller "Take Solari" payments are never
  touched (payments are owned by the seller, not the bot). The seed schedule is
  left as-is, so an **enabled** reseed schedule repopulates the market on its
  next run; disable the schedule to keep the market unseeded.
- **Buyback sweeps** buy player sell listings whose per-unit ask is at or below the
  buyback percentage (1–500%) of the chosen **price basis** — seeded NPC price at that
  listing's grade (default), or the live player-market average / lowest ask with
  seeded fallback. The buyback schedule carries its own category multipliers
  (they may differ from reseed on purpose). The reconstructed seeded basis still
  uses the **reseed** schedule's augment pricing (discounted vs original) so
  ready-made augment caps track what the bot actually lists. Whole listed stacks are
  bought in one pass, sellers are paid through never-expiring "Take Solari"
  payment entries, and concurrent sweeps are safe at the database level
  (`FOR UPDATE ... SKIP LOCKED`). Every run probes eligibility with a read-only
  query first and only takes a backup + sweeps when something qualifies.
  **Probe eligibility** can be run on demand without a backup and explains the
  result with counts for eligible listings, asks above the price threshold,
  templates missing from the seed plan, and invalid-price or empty-stack rows.
- **Buyback Sweep Log** records what the bot did with player sell listings.
  Purchases are `0x0` / success. On a write sweep, leftover eligible listings
  are `0x5` (past Max Buys) or `0x6` (SKIP LOCKED / concurrent sweep), ranked
  from how many purchases happened before that row — so a cheaper locked
  listing is not mislabeled as Max Buys when the loop filled with later rows.
  Idle ticks with player listings and **Refresh log (dry-run)** also classify
  eligible rows (`0x0`), Max Buys leftovers (`0x5`), and skip reasons (`0x1`
  price too high, `0x2` no reference price, `0x3` invalid price, `0x4` invalid
  stack). Dry-run never emits `0x6`. Eligible listings take a top-N cap of
  1000, then leftover budget fills skip reasons; stored batches reserve room
  for leftovers so Max Buys / skipped-locked rows are not crowded out by
  purchases. An empty exchange skips classify. Idle classify on an unchanged
  overpriced board is throttled to at most hourly. Batches are stored in
  `runtime/generated/market-bot/buyback-log.json` (20 most recent, dropped
  after 5 days). The scheduler prunes expired batches at most hourly even when
  buyback is disabled.
- **Dune Docker Player Portal** evaluates current listings during the existing
  private portal sync (at most once per 60 seconds) and shows each Steam-linked
  player their per-unit ask, the server's current maximum, eligibility or exact
  skip reason, and recent buyback outcomes. Seller actor IDs remain local: the
  console matches them against the requested Steam-linked character and removes
  the IDs before uploading the player-scoped snapshot. Other players' listings
  and raw Steam IDs are never published.
- **Backup labeling and retention**. With Safety Backups enabled, the Console
  takes a database backup before sweeps, reseeds and NPC listing removals that
  change the market. The filename includes the origin (for example
  `<server-slug>-market-bot-buyback-<YYYYMMDD-HHMMSS>.backup`; the sidecar's
  `backup_origin` records `market-bot-seed`, `market-bot-buyback`, or
  `market-bot-unseed`), and the Backups page shows them as **Market Bot
  Backup**. Because schedules mint backups unattended, only the **5 newest**
  Market Bot backups are kept: after every successful Market Bot backup, older
  ones are pruned by the sidecar origin — including unlabeled ones written by
  earlier releases. Manual, automatic, and safety backups are never candidates.
  Set `DUNE_MARKET_BOT_BACKUP_KEEP` to change the count. The backup taken when
  Instant Buyback is turned on has its own origin, `instant-buyback`, and its own
  count (`DUNE_INSTANT_BUYBACK_BACKUP_KEEP`, 5 by default), so scheduled runs never
  push it out.
- **Safety Backups toggle**: the **Safety Backups** block above the Market Bot
  tabs turns these backups off for the whole bot — buyback, reseed, and NPC
  listing removal, scheduled and manual, including the backup taken when
  enabling Instant Buyback. It is on by default. Turning it off
  asks for confirmation and the server requires the phrase
  `DISABLE MARKET BOT BACKUPS`, while turning it back on needs none. The setting
  lives in `runtime/generated/market-bot/settings.json`; a missing or corrupt
  file keeps backups on. A run that skipped its backup says so in its run
  summary, its audit entry (`backupSkipped: true`), and its Buyback Sweep Log
  batch. Existing backups are left alone.
- **Optional content**: items from a game update are tagged in the bundled plan
  (`content: "1.6.0"`) and left out of reseeds and buyback until the pack is
  switched on under **Optional Content** in the Market Bot window. Packs are off
  by default, so a server on an older game version never lists items it doesn't
  know; turn one on after the server runs that version. The switch is stored as
  `contentPacks` in `runtime/generated/market-bot/settings.json`, where anything
  but a known id counts as off. It matches by template id, so custom CSV plans
  follow it too. While a pack is off, buyback reports player listings of its
  items as having no reference price. Switching off doesn't remove existing
  listings; they go on the next reseed or with **Remove NPC listings**. Bot Items
  has a **Content** filter and marks items whose pack is off; per-item settings
  are kept either way.
- **Schedules** run unattended inside the console API process (no browser page needs
  to stay open) and survive restarts. They are console-owned and authorized by RBAC
  at save time. Seed and buyback share one running lock, so they can never write the
  exchange concurrently.

### In-game weapon categories

The CHOAM client filters listings with Funcom's
`dune.get_exchange_orders_by_mask(mask, depth)`, which is a **prefix** match
on `category_mask` at the selected folder depth. The Weapons tab's depth-2
folders are Melee (0), Ranged (1), Ammunition (2), and Unique Schematics (3)
in the game's category hierarchy.

The legacy seed mapping placed melee under folder 0 at depth 3, but
left each ranged type as a depth-2 sibling (`pistol=2` … `lasgun=13`,
`ammunition=14`). Seeded Maula pistols therefore sat at `0x01020000` depth 2
— the Ammunition folder — and were the only items that folder showed, while
Ranged Weapons (`0x0101xxxx`) was empty. Unique schematics already used
folder 3 correctly (Maula patterns at `0x01030200`).

The legacy type codes are not the client's folder order either, so seed,
buyback and CSV load map each one to its real depth-3 folder under Ranged
Weapons (Maula `0x01010000`, Karpov `0x01010100`) and move ammunition to
`0x01020000`. Every bundled row uses the folder the game itself assigns,
checked against the client's category tree and a live exchange.

The gun remap applies only to `equippable`
rows, so a custom schematic sitting in Unique Schematics (`0x01030000`
depth 2) is not pulled into Ranged Weapons subtype 3. This Console seeds
from a static plan, so it corrects the map before use. A reseed is required
for already-listed NPC orders to pick up the new masks.

The game also appears to correct categories itself. Its
`try_update_exchange_categories_hash` function compares a category hash with
`dune_exchange_categories_hash` and, on a mismatch, returns every listed item's
category so the server can rewrite it with `update_sell_orders_categories`. Each
reseed sets that hash to 0, and listings on a live server had the corrected
folders after its maps restarted. Masks in a custom plan exported before this
change stay as written until then, so re-export the CSV from the bundled plan to
pick up the corrected folders.

### In-game vehicle categories

The Vehicles tab's depth-2 folders are One-Man Groundcar (0), Buggy (1), Light
Ornithopter (2), Medium Ornithopter (3), Carry-all (4), Sandcrawler (5), and
Unique Schematics (6). The legacy mapping had no treadwheel category,
so Lost Harvest Treadwheel parts were filed under Sandcrawler (`0x0205xxxx`)
with the same depth-3 slots Sandbike uses (chassis, hull, engine, PSU, treads,
utility). Unique Treadwheel schematics used Sandcrawler's unique slot
(`0x02060500`). Funcom's CHOAM UI treats Treadwheel as a One-Man Groundcar
alongside Sandbike, so those parts showed up in Sandcrawler.

The bundled seed plan, plus seed/buyback/CSV load, now move `Treadwheel*`
equippables to One-Man Groundcar (`0x0200xxxx`, same depth-3 slot) and
`Treadwheel*` unique schematics to the One-Man unique slot (`0x02060000`).
The remap keys off the `Treadwheel` template-id prefix and kind, so real
`Sandcrawler*` parts and unique schematics stay in folder 5. Other CHOAM
tabs (Garments, Utility, Augmentations, Misc) already match their intended
folder families; ranged weapons were corrected separately. A reseed is
required for already-listed NPC orders to pick up the new masks.

### In-game augmentation categories

The Augmentations tab's depth-2 folders are Garment (0), Melee (1), Ranged (2),
Tool (3), Vehicle (4), Misc (5), and Unique Schematics (6). Game version 1.6.0
added Tool and Vehicle, which moved Misc from 3 and Unique Schematics from 4.

### 1.6.0 (Polar Cap) rows

The 1.6.0 rows come from the public test client's item tables and follow the
plan's existing Tier 6 rules: 25x vendor price for rare gear, 5x for standard
gear, and the fixed schematic and augment price ladders. Augment grades start at
the minimum grade in each augment's client asset. The plan leaves out
items tagged `Items.ExcludeFromExchange`, placeholder and cut items, cosmetics,
building sets, schematics that aren't unique, and schematics with no exchange
folder. It also leaves out
Glacial Ice and Processed Ice: their vendor prices are 1 and 901 but one refines
into the other 1:1, so buyback would pay for a free loop. Add them under Bot
Items once their prices are settled.

33 Polar Cap schematics are sold by the game's own vendor only for Processed
Ice or House Scrip (`vendor_pricing.polar_cap_scrip_or_ice_templates`). The
bundled plan ships their rows (105, one per grade) with `enabled: false`, so
the bot never lists them unless you ask it to. To sell one for Solari, switch
on the Polar Cap content pack, then find the row under **Bot Items** (it carries
a **Vendor-Only** tag), set a price and switch it on. Bot Items never offers
them under **Add Item**, because they're already plan rows.

Buyback skips these schematics even when their rows are on: players buy them
for Scrip or Ice, so buying them back would turn Scrip or Ice into Solari. To
allow it, turn on **Buy Back Vendor-Only Schematics** under **Optional
Content**. That stores `vendorOnlyBuyback: true` in
`runtime/generated/market-bot/settings.json`; anything else counts as off.
Buyback then takes only the grades whose rows you switched on. The switch keys
off the template list, so custom CSV plans follow it too.

The Market Bot keeps buyback below the lowest reference Solari vendor price
for the item's exact grade. This applies to every buyback price basis and
leaves seed listing prices as configured. The reference comes from explicit
purchase offers and the verified Potent Thermo-cap vendor tag rule in Steam
build 27097626 and applies to game server build
2196818 (1.6.0.1). Game server build 2201293 (1.6.0.2) uses the same reference
on the assumption that those purchase offers are unchanged. On server builds
2205802 (1.6.05.0) and 2207598 (1.6.05.1), all 305 reference prices matched
Steam client builds 27415414 and 27483329. On both builds, two additional
grade-zero mural patents each have a vendor price of 10,000 Solari. The
9,999 Solari cap is for reference only. The game excludes both patents from
the Exchange, so the bot cannot list or buy them even with a custom plan.

The reference records the lowest positive base-price × vendor-factor result
for each template and grade, rounded down. Other game builds use the
operator's configured buyback basis.

### Bot items (catalog overrides)

The **Bot Items** tab, alongside the read-only **Exchange** tab, lets an admin
edit the Market Bot's sellable catalog per item, beyond the reseed schedule's
category-wide multipliers and its ~30-item commodity stack allowlist.

An item's grades share one row that opens to the price of each grade. **Plan
Price** is the editable value. **In-Game Price** is what the next reseed asks for
it: the plan price scaled by the reseed schedule's multipliers, with discounted
augments priced from their schematic. **Best Player Price** is the cheapest live
player listing of that grade.

Selected rows can be switched on or off, repriced by percent or to a fixed price,
or reset to the plan. Bulk actions only reach rows that match the current filters.
**Review Changes** lists every edit with its old and new value before saving.
Saved edits reach the market with the next reseed.


- **Overrides** — enable, disable, reprice, or change the listing count of a
  seed-plan row. A disabled grade is excluded from both reseed and buyback.
- **New items** — add a template not in the bundled plan at all. New items can
  only be picked from `runtime/data/admin-items.json` (the same catalog behind
  Give Items / Care Packages), never typed freely. `buildings`, `contracts`,
  and `emotes` categories are excluded from the picker. Any template id in the
  seed plan's own `unsafe_template_ids` list (NPC-only weapon variants,
  story-unique items, etc., flagged by the upstream generator) is hard-blocked
  from both the picker and from being edited if it already exists as an
  override.
- A row set back to its plan values stores no override, so it follows later plan
  updates again.
- Overrides are stored console-side in `runtime/generated/market-bot/items.json`
  (`{ overrides: { <template_id>: { enabled, price, listings } }, newItems: {
  <template_id>: { name, category, price, listings, ... } } }`) and are never
  written back into the bundled `market-seed-plan.json`. They are merged in at
  read time for both the reseed run and the buyback price caps, so a
  disabled/repriced item's buyback cap always agrees with what the bot
  actually lists.
- `GET /api/exchange/market/items` returns the merged, display-ready catalog;
  `GET /api/exchange/market/items/catalog` backs the "add item" picker;
  `POST /api/exchange/market/items` saves overrides/new items/removals in one
  batch. Reads use the `exchange:market` action, saves use
  `exchange:market-write` — the same actions as the reseed/buyback schedule
  routes.

### Instant Buyback

The **Instant Buyback** tab holds a buy-only list. Each entry is an item, an exact
grade, and the most the bot pays per unit. About once a second the console checks
for player listings that match and buys them, normally within one to two seconds of
the listing. Turning it on also buys matching listings that are already there.

- The bot pays the **price the player asked**, not the maximum. More expensive
  listings stay on the market. Only whole listings are bought, and the seller
  collects through "Take Solari" as with the scheduled buyback.
- **One exchange.** The bot buys only on the selected exchange. "Global" is an
  exchange of its own, not all of them, and the game adds an exchange such as Harko
  Village only when a player first uses it. The tab says so when matching listings
  are on another exchange.
- Entries are never seeded. To sell an item as well, use Bot Items.
- **The scheduled buyback skips these items** on the same exchange, so a listing
  has one buyer and one price. The Buyback Sweep Log and the player portal show
  "instant buyback" with the maximum price for them.
- **Backup on activation**. With Safety Backups on (the default), switching
  Instant Buyback from Off to On takes one full database backup. A failed backup
  leaves it off. Turning Safety Backups off also skips this activation backup.
  Purchases, price edits, restarts and **Resume** never trigger a backup. Each
  purchase and its spending record commit together or roll back together.
  Schedule regular database backups to protect progress after activation.
- **Currencies stay excluded.** Processed Ice, Solari, items the game keeps off the
  Exchange, and items the plan marks unsafe are refused, as everywhere in the Market
  Bot, also if a later game update blocks an item that is already on the list.
  Schematics a vendor sells only for Processed Ice or House Scrip need **Buy Back
  Vendor-Only Schematics**, as in the scheduled buyback.
- **Vendor prices**: where the reference vendor price is known for the installed
  game build, the bot stays below it, as in the scheduled buyback. The tab also
  warns when the maximum is above the price the bot itself sells for, because players
  could then earn Solari in a loop.
- **Daily Solari Limit** caps what the bot spends per UTC day and is required. A
  listing that no longer fits is skipped; smaller ones are still bought.
- **Automatic pause**: after the set number of purchases within an hour (100 unless
  you change it), the bot pauses until an admin presses **Resume**.
- **Partly sold listings**: the game keeps the original stack size on the order
  after a partial sale. Instant Buyback pays for the units that are really left.
  If exactly one unit seems to be left, that number is not reliable, so the
  listing stays.
- Purchases appear under **Recent Instant Purchases** (last 50), in the audit log,
  and in the Transactions tab. They are not added to the Buyback Sweep Log.

The list is stored in `runtime/generated/market-bot/instant-buyback.json`. A missing or
damaged list buys nothing. A database problem is shown in the tab, and the bot tries
again after 30 seconds.

#### Spending record

The day's spending, the pause, and every purchase are stored in the game database
(schema `console_instant_buyback`), in the same transaction as the purchase. Every
purchase first locks one row there, so several consoles share one budget and a crash or
restart cannot lose spending. The bot buys nothing while the record is missing, cannot
be read, or shows less spending than its purchases add up to.
#### After a restore

Console and CLI database and system restores block Instant Buyback before replacing
the database. A restored spending record starts paused. Review the purchases, prices
and limits, then select **Resume**. If the backup predates the spending record
(including the first activation backup), save **Off**, then save **On** to
initialize a new record. Check the daily budget before reactivating.

A failed or interrupted restore keeps purchases blocked across Console restarts.
Correct the restore error and retry from a verified backup. The host marker in
`runtime/backups/.instant-buyback-restore` is separate from the restored files.
For a manual restore outside the Console or CLI, pause buyback and stop all
Console workers first. Verify the restored state before restarting them.

#### If something was bought by accident

1. Press **Pause Now**. It waits for a purchase that is already running, so nothing is
   bought once the page shows the pause. The settings stay as they are, and the
   scheduled buyback does not take over the items.
2. Correct the price or remove the item, then save. Raising a price while the bot runs
   asks for confirmation.
3. **Export 30 Days** lists every purchase with seller, item, units, price, and the
   maximum at that time.
4. Restoring a database backup rewinds the entire world, including unrelated
   progress. Check the timestamp and scope before deciding to restore. If you do,
   follow [After a restore](#after-a-restore).
5. If you kept the current database, review the prices and select **Resume**.

### EDA Exchange Bot retirement

EDA Exchange Bot is retired because Market Bot is now part of the console. On the
first startup after upgrading, the console validates and copies any surviving EDA
seed and buyback schedules into `runtime/generated/market-bot/`, changes their
source to `console`, backs up the old addon under
`runtime/backups/market-bot-eda-retirement/`, and removes the addon. If EDA was
already uninstalled, the console creates clean disabled Market Bot schedules; game
database listings are not changed. A malformed legacy schedule postpones removal
instead of discarding it, and an interrupted cleanup is retried on the next startup.

Reads and the eligibility probe require the `exchange:market` action; the dry-run log refresh, schedule
saves, run-now, and log clear require `exchange:market-write`. Neither is granted to the viewer tiers
that receive `exchange:read`, so by default only the admin tier (`exchange:*`) sees
the Market Bot button at all. All mutations are rate-limited and audited.

## Scope

The board itself is strictly read-only over game data — it only *classifies and
hides* listings. The Market Bot above is the deliberate exception: its seed and
buyback runs write the game's exchange tables, always behind an explicit RBAC
action, a confirmation dialog for manual runs and an audit entry. With Safety
Backups on, the Console backs up the database before those runs and once when
you enable Instant Buyback. Individual purchases never trigger a backup.
