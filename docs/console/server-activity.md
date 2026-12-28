# Server Activity

**Status:** Current | **Last Updated:** December 2026

The **Server Activity** page (marked **Experimental**) shows incoming
transfers, Solari Credit wallet changes, player sessions, and the game's cheat
flags.

## Who can see it

You need both an **owner** or **admin** account and the `admin:activity:read`
action, which the default owner and admin policies grant. A custom
[IAM policy](../console-iam.md) can deny it, but granting it to another tier
does not open the page. Without access, the sidebar entry is hidden and the
routes return 403. The Console learns your access at sign-in and page load, so
reload after a policy change.

[API keys](api-keys.md) cannot use Server Activity, whatever their scopes.
Inspecting an incoming character also requires `players:read`.
Changing the wallet alert threshold also needs `admin:activity:configure`.

## Where the data comes from

| Data | Source | Kept by the Console |
|---|---|---|
| Incoming character counts | Game database | Detection date, never pruned |
| Arrival snapshots | First observed character on this server | 90 days |
| Console import receipts | Console server transfer | 90 days |
| Wallet samples | Hourly Console snapshot | 7 days |
| Add Currency records | Console action | 7 days |
| Sessions | Console observation | 30 days after a session ends |
| Daily peak online | Console observation | 30 days |
| Cheat flags | Game's own cheat log | Read only, not pruned |

History starts when recording starts, and nothing is sampled while the Console
is not running. Sessions are observed every 10 seconds. Wallet checks run at
startup and every 5 minutes. The Console saves wallets once per UTC hour and
removes expired records during the check.

## Transfers

- **Incoming Characters** lists characters whose game transfer count is above
  zero, 25 per page. The counts can include transfers on other servers. **Last
  Detected** is when the Console noticed a new or higher count, not when the
  character arrived. Counts found on the first scan show **Unknown**.
- Choose **Inspect Arrival** to compare **First Observed** with **Current**.
  Check level, XP, wallet balances, carried coins, items and equipment, augment
  grades and rolls, skills and research. Use **Previous Arrival** and **Next
  Arrival** to move between saved snapshots of the same character. Deleting a
  character leaves its snapshot intact until expiry. A new character on that
  account does not take its place.
- The Console listens for a database notification when the game commits a
  completed import. It also checks at startup and every five seconds, including
  when a database restricts triggers. Capture runs in a separate transaction
  without needing an open browser. **Detected** and **Captured** show when
  the Console noticed the count and read the profile on this server. A player
  might already have played, especially after downtime.
- Existing counts start without snapshots. A new or higher count gets one
  observation, even when the count jumps by several transfers. If character
  data is still loading, the Console retries for up to 45 seconds. A missed
  capture stays unavailable. Refresh Activity to see a pending result.
- Large profiles show a partial-data warning. Each snapshot can include up to
  500 item stacks, 32 wallet balances, 500 skills and 2,000 research entries.
  **Check Roll Data** highlights malformed roll values for manual review.
  A warning alone does not establish cheating.
- **Console Imports** lists receipts for completed server transfers run from
  this Console, 25 per page. Opening one shows each character's **Source**,
  **Before Import**, and **After Import** snapshots (wallet balances, carried
  Solari Coins, augmented items and their stored rolls) and any imported bases.
  Up to 50 augmented items are listed per snapshot. **Check Roll Data** marks an
  augment with a non-numeric roll value.
- **Transfer Ledger** shows the latest 100 character and base ledger entries.

## Economy

The chart and **Wallet Samples** show hourly Solari Credit balances for the
selected character, or the server total for **All Characters**. A change is the
net difference between two samples, so it hides movements that cancel out.

### Wallet alerts

An alert appears when a balance rises or falls by at least the threshold between
two samples no more than 2 hours apart. The newest 100 are shown.

- The default threshold is **1,000,000**. It accepts whole numbers from 0 to
  1,000,000,000,000. **0 disables wallet alerts.**
- One server-wide threshold. Alerts are calculated when the tab loads, so a
  new value also applies to retained samples.

The **Context** column lists what else was recorded in the same interval:

| Context | Meaning |
|---|---|
| Console Transfer in Interval | A Console import receipt falls between the samples |
| Admin Adjustments in Interval | Net Solari changed with Add Currency on the [Players](players.md) page, and the change left after it |
| Exchange Activity in Interval | Recorded [Exchange](exchange.md) order value, with a **View Transactions** button |
| Source Unverified | No Console transfer or admin adjustment was recorded |

An alert only says a balance changed by a large amount. It is **not proof of
cheating**. Context entries show timing, not cause. Exchange order value is not
a wallet settlement, which can happen later. Exchange context also needs
`exchange:read` and recorded Exchange history.

## Sessions

- The daily table covers the last 30 days by UTC date: **Observed Logins**,
  **Average Completed Session**, and, for All Characters, **Peak Online**.
- **Recent Sessions** shows up to 100 sessions. A reconnect within about 5
  minutes, such as a map handoff, stays in the same session. **Observed Time**
  counts only time between samples no more than 30 seconds apart.
- Selecting a character adds **Character Progress**: hourly level, XP, and
  Solari Credit with changes over the last 7 days. A change is left blank when
  samples are more than 2 hours apart, and an XP change also when the character
  pawn differs.

## Cheat Flags

These are flags the game records itself. The Console does not create, change, or
clear them. As the page says, **a flag marks an event for review and is not
proof of cheating.**

Severity is the Console's own grouping:

| Severity | Flags |
|---|---|
| High | Item duplication (vehicle store, vehicle restore, suicide after travel), duplicated Exchange order, negative Solari (balance or Exchange) |
| Review | Item action while saving was off, fell under the map, forced respawn, died where death is disabled, and any type the Console does not recognise |
| Info | Player died |

Filter by character, severity, or flag type. Newest first, 50 per page.

**View Details** appears for some death-related flags when a death record lies
within 2 seconds and the match is unambiguous. It shows map, coordinates, cause,
and, when available, NPC deaths in the prior 24 hours (possibly **Partial
History**). For **Fell Under the Map** this is a *nearby* death: the flag itself
has no location. If the game database has no cheat log, the tab says so.

## For developers

Code: `console/api/src/services/serverActivity.js` and `cheatFlagContext.js`.
General API conventions are in the [API reference](API-REFERENCE.md).

### Routes

`GET /api/server-activity` takes a `view` parameter (default `transfers`):

| `view` | Query parameters |
|---|---|
| `transfers` | `before` (receipt id), `gamePage` (from 0) |
| `receipt` | `id`, `offset` (0 to 499; returns 10 rows) |
| `economy` | `account` (0 = all), `q` (character name search) |
| `sessions` | `account`, `q` |
| `cheat-flags` | `account`, `q`, `type`, `severity` (minimum: `info`, `review`, `high`), `before` (flag id) |
| `characters` | `q` (returns up to 40 names) |

`POST /api/server-activity/alerts` takes `{"threshold": "1000000"}`, a string of
digits. It is rate limited and audited as `admin.activity.configure`.

**View Transactions** calls `GET /api/exchange/transactions` with `account`,
`from`, and `to` (at most 2 hours apart), with the same access rules.

### Tables

Created in the `dune` schema, all prefixed `console_activity_`: `settings`,
`transfer`, `game_transfer`, `session`, `day`, `wallet`, and `wallet_event`.
