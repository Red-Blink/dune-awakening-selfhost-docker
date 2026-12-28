# Care Package and Welcome Back Recovery

**Status:** Current | **Last Updated:** December 2026

The **Care Package** page gives players a set of items, XP and an optional
message, either when you choose or through automatic rules. **Welcome Back**
recovery is a separate tool on the player's **Admin** tab, described
[below](#welcome-back-recovery).

## Packages

Create a package on the **Create** tab, then edit it on **Configure** and choose
**Save Package**. A package can contain:

| Content | Limits |
|---|---|
| Items | Up to 25 entries, quantity 1 to 1,000,000 each. Always Grade 0, with no augments |
| XP | 0 to 100,000,000 |
| Send Message | Optional private whisper, up to 500 characters. The text `Welcome to the server` is treated as empty |

You can keep 12 packages. Granting one needs at least one item or some XP.

## Automatic grants

On the **Auto Grant** tab, pick a package and a **Grant When** condition, then
choose **Create Rule**. A new rule starts off. Turn on its **Rule** switch to use
it. You can have up to 24 rules; the page refuses a second First Online rule, or
a second Last Seen rule with the same number of days.

| Condition | Who receives the package |
|---|---|
| First Online | Any online player who has never had a first-online package. This includes long-standing players, not only new ones. Each player gets one first-online package in total, whichever package it is |
| Last Seen | A player not seen for **Days Ago** days (1 to 3650, default 30). The Console notes them while they are offline and grants the package when they are next online. Each player gets a given package once |

The Console scans every **Check Every** seconds (60 to 3600, default 60) while
**Care Package** is on and at least one rule is on. Saving an enabled rule turns
**Care Package** on.

**To stop automatic grants, turn every rule off.** While any rule is on, the
saved setting reads back as on, even after you switch **Care Package** off.

## Manual grants

On the **Manual Grant** tab, choose a package and an online player, then
**Grant Package**. **Advanced manual player ID override** takes an ID instead,
which must match exactly one player, online or not.

Manual grants work whether **Care Package** is on or off, and can be repeated.
The exception is a package used by an enabled First Online rule: the grant is
skipped if the player already has a first-online package, and otherwise counts
as their one.

## Changing a package

Packages have no version numbers. Automatic grants remember a package by its
internal ID, so editing or renaming it does not send it again. To send new
contents to everyone, create a package under a new name and point a rule at it.
First Online still won't repeat for players who already had one.

## Delivery

Plan on the player being online. Items and XP are normally sent as game
commands. Some catalog items are written straight to the database instead and
may need a relog. Physical schematics require an online player. A database
grant can deliver fewer than requested, and the result says why.

Before each item, the Console checks the player's backpack slots and volume,
counting earlier commands that have not appeared yet. An item that does not fit
fails by itself; the other items and XP are still delivered. The check is best
effort: if the backpack cannot be read, the command is still sent.

The message is not sent while every item so far lacked room.

## Failures and retries

| Result | Meaning | What happens next |
|---|---|---|
| Succeeded | Everything was accepted | Not sent again by rules |
| Some succeeded, some failed | At least one part failed | If any item or XP was delivered, rules do not send it again. Give the missing items by hand |
| Failed | Every part failed | Rules try again at the next scan while the player still qualifies |

A game command whose backpack delivery could not be verified counts as
delivered, with a warning. Check the character's inventory before sending it
again.

**Retry** is in the **Details** dialog of a failed entry. It resends the whole
package. It does not pass the player's online status, so a schematic fails
again, and the message can fail too. Use a manual grant in those cases. The API
also accepts a retry of a partly failed grant, which can duplicate items.

## Grant history

**Grant History** shows the 10 newest entries, without skips. At 8 MiB, the
Console trims the history file to at most the latest 500 entries and keeps
compact receipts of successful grants for eligibility.

**Clear can make players eligible again.** It empties the history file.
First-online claims and existing receipts are kept, but grants recorded only in
history are forgotten. A rule can then send such a package to the same player
again. Turn the rules off first if that matters.

## Permissions

Viewing needs `carepackage:read`. Changes need `carepackage:write-config`
(packages, rules, on/off), `carepackage:grant` (manual, retry and bulk grants),
`carepackage:scan` (run a scan) or `carepackage:clear-history`. See
[Console IAM](../console-iam.md) and [API Keys](api-keys.md). Addons grant items
through a [separate path](../addons/addon-item-grants.md).

## Welcome Back recovery

This recovers the game's returning-player reward when the game logs that it
failed to grant the award packs. It appears as a **Welcome Back** row under
**Players → Admin → Repair** (see [Players](players.md)). Players without a
recorded failure see no row.

The Console looks for failures about once a minute in the map server logs. It
only records one for an active character that is the account's only character,
has a pending reward, and is running on the game build the packages were made
for.

1. Ask the player to check **Rewards** and their backpack.
2. Make sure the player is fully offline.
3. Choose a **Research tier** (1 to 6) and review the item list. The suggested
   tier is the highest tier of the recognised research the character has bought.
   It is only a suggestion, and there may be none.
4. Choose **Recover Package**, confirm that Rewards is empty and they received
   no items, then **Confirm and Queue**.

Delivery writes items directly to the backpack while the player is offline, no
sooner than five minutes after the failed claim. Only what fits is delivered;
the rest follows on later logouts after the player makes room. The row shows
progress and why delivery is waiting. It stops if the character or the game's
reward record changes. A queued recovery cannot be undone.

Each return event can be recovered only once, and each delivery is recorded in
the same database transaction as its items. A late delivery from Funcom could
still duplicate items, which is why the confirmation matters.

Recovery requires a signed-in browser session with both `players:repair` and
`players:give-item`. API keys are refused.

## Routes and storage

See the [API reference](API-REFERENCE.md#care-package-system). Run a scan and
bulk grant have no button on the page. Welcome Back uses `GET` and `POST
/api/players/{playerId}/welcome-back` and the database table
`console_welcome_back.recoveries`. Care Package state is in
`runtime/generated/`, in `care-package.json` and other `care-package-*` files.
Self-update backs them up.
