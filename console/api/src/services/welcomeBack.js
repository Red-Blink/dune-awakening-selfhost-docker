import { randomUUID } from "node:crypto";
import { constants, readFileSync } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  adminItemMetadata, giveItemToPlayer, inventoryVolumeState, checkPlayerGrantCapacity
} from "../duneDb.js";
import { quantityThatFitsByVolume } from "../duneDb/capacityDecision.js";

// Static data from the matching Windows and Linux DA_ReturningPlayerRewards.
// SDT_TechTreeCategories and node assets are a suggestion, not an award decision.
const { revision, tiers } = JSON.parse(readFileSync(new URL("./welcomeBackPackages.json", import.meta.url)));
const research = JSON.parse(readFileSync(new URL("./welcomeBackResearch.json", import.meta.url)));
const ledger = "console_welcome_back.recoveries";
const graceSeconds = 300;
const maxTail = 2 * 1024 * 1024;

export function suggestedTier(items) {
  if (!Array.isArray(items)) return null;
  let highest = 0;
  for (const item of items) {
    if (item?.UnlockedState === "Purchased" && Object.hasOwn(research, item.ItemKey)) {
      highest = Math.max(highest, research[item.ItemKey]);
    }
  }
  return highest || null;
}

export function grantFailure(line) {
  // Use the engine's fixed error channel, never chat or a generic FLS timeout.
  const m = /^\[(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d):(\d{3})\](?:\[[\d ]+\]){1,5}LogDuneCharacter: Error: [^\r\n]{0,400}GrantReturnRewards[^\r\n]{0,300}Failed to grant returning-player award packs for the character ([\w-]+) belonging to the player ([a-zA-Z0-9_]{3,64})\s*$/.exec(line);
  if (!m || !m[8].toLowerCase().includes("-" + m[9].toLowerCase() + "-")) return null;
  const at = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${m[7]}Z`);
  return Number.isFinite(at.getTime()) ? { user: m[9].toLowerCase(), at } : null;
}

// Read only the tail of native map logs. Never retain the raw line, account
// name or FLS URL. An unmatched report cannot authorize any delivery.
async function failures(root, since) {
  const dir = join(root, "runtime/game");
  const hits = new Map();
  for (const map of await readdir(dir, { withFileTypes: true })) {
    if (!map.isDirectory()) continue;
    const logs = join(dir, map.name, "Saved/Logs");
    let names;
    try { names = await readdir(logs); } catch { continue; }
    for (const name of names.filter(n => /^DuneSandbox(?:_PIDX-\d+)?\.log$/.test(n))) {
      const handle = await open(join(logs, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
      if (!handle) continue;
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.mtimeMs < since) continue;
        const offset = Math.max(0, info.size - maxTail);
        const buf = Buffer.alloc(info.size - offset);
        const { bytesRead } = await handle.read(buf, 0, buf.length, offset);
        for (const line of buf.toString("utf8", 0, bytesRead).split("\n")) {
          if (!line.includes("Failed to grant returning-player award packs")) continue;
          const hit = grantFailure(line);
          if (hit && hit.at.getTime() >= since && (!hits.has(hit.user) || hits.get(hit.user) < hit.at)) hits.set(hit.user, hit.at);
        }
      } finally { await handle.close(); }
    }
  }
  return hits;
}

const units = items => Object.values(items).reduce((sum, q) => sum + q, 0);
function validTier(tier) {
  return Number.isInteger(tier) && Object.hasOwn(tiers, tier);
}

// Use the same catalog and new-stack semantics as offline Give Item. Always
// plan from the persisted remainder, even after the player consumes a batch.
export function deliveryPlan(tier, remaining, slots, volume, catalog = adminItemMetadata()) {
  if (!validTier(tier) || !Number.isSafeInteger(slots) || slots < 0 || !Number.isFinite(volume) || volume < 0) {
    throw new Error("Unable to verify the package or backpack limits.");
  }
  const rest = { ...remaining };
  const batch = [];
  for (const [id, q] of Object.entries(rest)) {
    if (!Object.hasOwn(tiers[tier], id) || !Number.isSafeInteger(q) || q < 1 || q > tiers[tier][id]) {
      throw new Error("The saved package no longer matches this game build.");
    }
  }
  for (const templateId of Object.keys(tiers[tier])) {
    const q = rest[templateId];
    if (!q) continue;
    const { stackSize, volume: unit } = catalog.get(templateId) || {};
    if (!Number.isSafeInteger(stackSize) || stackSize <= 0 || !Number.isFinite(unit) || unit < 0) {
      throw new Error("A reward item is missing stack or volume data.");
    }
    const quantity = Math.min(q, slots * stackSize, unit > 0 ? quantityThatFitsByVolume(volume, 0, unit) : q);
    if (quantity <= 0) continue;
    batch.push({ templateId, quantity });
    slots -= Math.ceil(quantity / stackSize);
    volume = Math.max(0, volume - unit * quantity);
    if (quantity === q) delete rest[templateId];
    else rest[templateId] -= quantity;
  }
  return { batch, rest };
}

async function installed(db) {
  return (await db.query("select to_regclass('console_welcome_back.recoveries') is not null as present")).rows[0].present;
}

async function install(db) {
  await db.transaction(async tx => {
    await tx.query("select pg_advisory_xact_lock(hashtext('console_welcome_back'))");
    await tx.query("create schema if not exists console_welcome_back");
    await tx.query(`create table if not exists ${ledger} (
      id uuid primary key, character_id bigint not null, account_id bigint not null, pawn_id bigint not null,
      event_at timestamptz not null, prior_award timestamptz, failed_at timestamptz not null,
      state text not null default 'review' check(state in ('review','approved','partial','complete','stopped')),
      revision integer not null, suggested integer, tier integer check(tier between 1 and 6),
      remaining jsonb, reviewed_at timestamptz, completed_at timestamptz,
      checked_at timestamptz, reason text,
      unique(account_id,event_at), unique(character_id,event_at)
    )`);
    await tx.query(`create unique index if not exists welcome_back_active on ${ledger} (account_id)
      where state in ('approved','partial')`);
  });
}

const buildCheck = `exists(select 1 from dune.farm_state where alive and ready and revision::text = $1::text)
  and not exists(select 1 from dune.farm_state where alive and ready and revision::text is distinct from $1::text)`;

export async function detectFailures(db, root) {
  const present = await installed(db);
  const candidates = (await db.query(`select ps.id, ps.account_id, ps.player_pawn_id, lower(ac."user") as owner,
      ps.last_returning_player_event_time::text as event_at,
      extract(epoch from ps.last_returning_player_event_time)*1000 as since,
      a.properties #> '{TechKnowledgePlayerComponent,m_TechKnowledge,m_TechKnowledgeData}' as knowledge
    from dune.player_state ps join dune.accounts ac on ac.id=ps.account_id
    join dune.actors a on a.id=ps.player_pawn_id
    where ps.character_state='Active' and ps.last_returning_player_event_time is not null
      and (ps.last_returning_player_awarded_time is null or ps.last_returning_player_awarded_time < ps.last_returning_player_event_time)
      and (select count(*) from dune.player_state other where other.account_id=ps.account_id)=1
      and ${buildCheck}
      ${present ? `and not exists(select 1 from ${ledger} r where r.account_id=ps.account_id
        and (r.event_at=ps.last_returning_player_event_time or r.state in ('approved','partial')))` : ""}`, [revision])).rows;
  if (!candidates.length) return present;
  const hits = await failures(root, Math.min(...candidates.map(c => Number(c.since))));
  let ready = present;
  for (const c of candidates) {
    const failed = hits.get(c.owner);
    if (!failed || failed.getTime() < Number(c.since) || candidates.filter(p => p.owner === c.owner).length !== 1) continue;
    if (!ready) { await install(db); ready = true; }
    await db.query(`insert into ${ledger}
      (id,character_id,account_id,pawn_id,event_at,prior_award,failed_at,revision,suggested)
      select $1,id,account_id,player_pawn_id,last_returning_player_event_time,last_returning_player_awarded_time,$5,$6,$7
      from dune.player_state where id=$2 and account_id=$3 and player_pawn_id=$8
        and last_returning_player_event_time=$4::timestamptz and $5::timestamptz <= now()
        and (last_returning_player_awarded_time is null or last_returning_player_awarded_time < last_returning_player_event_time)
      on conflict do nothing`, [randomUUID(), c.id, c.account_id, c.event_at, failed, revision, suggestedTier(c.knowledge), c.player_pawn_id]);
  }
  return ready;
}

function summary(row) {
  if (!row) return { state: "none" };
  return {
    id: row.id, state: row.state, tier: row.tier, suggested: row.suggested,
    eventAt: row.event_at, failedAt: row.failed_at, completedAt: row.completed_at,
    remaining: row.remaining ? units(row.remaining) : null,
    total: row.tier ? units(tiers[row.tier]) : null,
    reason: row.reason
  };
}

export async function recoveryStatus(db, pawn) {
  if (!await installed(db)) return summary(null);
  const { rows } = await db.query(`select r.* from ${ledger} r join dune.player_state ps
    on ps.id=r.character_id and ps.account_id=r.account_id and ps.player_pawn_id=r.pawn_id
    where r.pawn_id=$1 and (r.state <> 'review' or (ps.last_returning_player_event_time=r.event_at
      and ps.last_returning_player_awarded_time is not distinct from r.prior_award))
    order by r.event_at desc limit 1`, [pawn]);
  const result = summary(rows[0]);
  if (result.state === "review") {
    result.options = Object.entries(tiers).map(([level, items]) => ({
      tier: Number(level), types: Object.keys(items).length, units: units(items),
      items: Object.entries(items).map(([key, quantity]) => ({
        name: adminItemMetadata().get(key)?.name || key, quantity
      }))
    }));
  }
  return result;
}

async function lockedCharacter(tx, r) {
  const { rows } = await tx.query(`select e.online_status::text as status,
      (e.last_returning_player_awarded_time is not distinct from r.prior_award
        and case when r.state='partial' then e.last_returning_player_event_time is null
                 else e.last_returning_player_event_time is not distinct from r.event_at end
        and e.player_pawn_id=r.pawn_id and e.character_state='Active'
        and (select count(*) from dune.player_state x where x.account_id=e.account_id)=1) as unchanged,
      (now() >= r.failed_at + $3::int * interval '1 second') as settled,
      (r.revision::text=$1::text and ${buildCheck}) as compatible
    from dune.encrypted_player_state e join ${ledger} r on r.account_id=e.account_id and r.character_id=e.id
    join dune.actors a on a.id=r.pawn_id and a.class ilike '%PlayerCharacter%'
    where r.id=$2 for update of e, a`, [revision, r.id, graceSeconds]);
  return rows[0];
}

async function lockRecovery(tx, id) {
  await tx.query("set local lock_timeout='1500ms'");
  // A competing worker may be inserting a large batch. Leave its status and
  // balance alone instead of timing out and reporting a spurious retry.
  return (await tx.query(`select * from ${ledger} where id=$1 for update skip locked`, [id])).rows[0];
}

export async function approveRecovery(db, pawn, { id, tier, emptyConfirmed }) {
  if (emptyConfirmed !== true || !validTier(tier) || typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) {
    throw new Error("Confirm the empty rewards list and select a valid research tier.");
  }
  return db.transaction(async tx => {
    const r = await lockRecovery(tx, id);
    if (!r || String(r.pawn_id) !== String(pawn) || r.state !== "review") {
      throw new Error("This recovery is no longer awaiting confirmation. Refresh the player.");
    }
    const player = await lockedCharacter(tx, r);
    if (!player?.unchanged || !player.compatible) throw new Error("The return event or game build changed. Check the original reward again.");
    if (player.status !== "Offline") throw new Error("Wait for the player to log out completely.");
    const result = await tx.query(`update ${ledger} set state='approved',tier=$2,remaining=$3::jsonb,reviewed_at=now(),
      reason='Waiting for the next automatic backpack check.' where id=$1 and state='review' returning *`,
    [id, tier, JSON.stringify(tiers[tier])]);
    return summary(result.rows[0]);
  });
}

async function backpackPlan(tx, r) {
  const { rows } = await tx.query(`select id, max_item_count, max_item_volume from dune.inventories
    where actor_id=$1 and inventory_type=0 for update`, [r.pawn_id]);
  if (rows.length !== 1) throw new Error("Unique backpack required.");
  const inv = rows[0];
  const limit = Number(inv.max_item_count);
  const max = Number(inv.max_item_volume);
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isFinite(max) || max <= 0) {
    return { hold: "Waiting for verified backpack limits." };
  }
  const existing = await tx.query("select id from dune.items where inventory_id=$1 for update", [inv.id]);
  const volume = await inventoryVolumeState(tx, inv.id);
  if (volume.unknownTemplates.length || !Number.isFinite(volume.currentVolume)) {
    return { hold: "Cannot verify the volume of every backpack item." };
  }
  const slots = limit - existing.rows.length;
  const space = max - volume.currentVolume;
  const full = "Make room in the backpack and log out to resume.";
  if (slots <= 0 || space <= 0) return { hold: full };
  if (!r.remaining || !units(r.remaining)) throw new Error("Invalid remaining package.");
  const plan = deliveryPlan(r.tier, r.remaining, slots, space);
  if (!plan.batch.length) return { hold: full };
  await checkPlayerGrantCapacity(tx, r.pawn_id, plan.batch, true);
  return { ...plan, inventoryId: inv.id };
}

// The receipt, all inserted stacks and the reduced balance commit together.
// A lost connection after COMMIT is safe: the next pass reads the new balance.
// Reserve the pending event with the FIRST successful batch. Only record the
// native award when the LAST item is in the backpack.
export async function deliverRecovery(db, id) {
  return db.transaction(async tx => {
    const r = await lockRecovery(tx, id);
    if (!r || !["approved", "partial"].includes(r.state)) return summary(r);
    async function wait(reason, state = r.state) {
      const { rows } = await tx.query(`update ${ledger} set checked_at=now(), state=$2, reason=$3 where id=$1 returning *`, [id, state, reason]);
      return summary(rows[0]);
    }
    const player = await lockedCharacter(tx, r);
    if (!player?.unchanged) return wait("The character, native award or return event changed. Delivery stopped.", "stopped");
    if (!player.compatible) return wait("Waiting for a compatible running game build.");
    if (!player.settled) return wait("Waiting five minutes after the failed claim for a late award.");
    if (player.status !== "Offline") return wait("Waiting for the player to log out.");
    const plan = await backpackPlan(tx, r);
    if (plan.hold) return wait(plan.hold);
    for (const item of plan.batch) {
      const result = await giveItemToPlayer(db, r.pawn_id, item, tx);
      if (!result.ok || result.clamped || result.given !== item.quantity ||
          result.insertedStacks.some(s => String(s.inventory_id) !== String(plan.inventoryId) || s.template_id !== item.templateId) ||
          result.insertedStacks.reduce((n, s) => n + Number(s.stack_size), 0) !== item.quantity) {
        throw new Error("Could not verify every inserted stack.");
      }
    }
    const complete = Object.keys(plan.rest).length === 0;
    const receipt = await tx.query(`update dune.encrypted_player_state e set last_returning_player_event_time=null,
        last_returning_player_awarded_time=case when $2 then now() else e.last_returning_player_awarded_time end
      from ${ledger} r where r.id=$1 and e.id=r.character_id and e.account_id=r.account_id
        and e.player_pawn_id=r.pawn_id and e.character_state='Active' and e.online_status='Offline'
        and e.last_returning_player_event_time is not distinct from
          (case when r.state='partial' then null else r.event_at end)
        and e.last_returning_player_awarded_time is not distinct from r.prior_award returning e.id`, [id, complete]);
    if (receipt.rows.length !== 1) throw new Error("The return event changed during delivery.");
    const saved = await tx.query(`update ${ledger} set remaining=$2::jsonb,state=$3,
      completed_at=case when $3='complete' then now() else null end, checked_at=now(),reason=$4
      where id=$1 returning *`, [id, JSON.stringify(plan.rest), complete ? "complete" : "partial",
      complete ? null : "Make room in the backpack and log out to resume."]);
    if (saved.rows.length !== 1) throw new Error("Could not save the recovery balance.");
    return summary(saved.rows[0]);
  });
}

export function welcomeBackWorker(getDb, config) {
  let running = false;
  let next = 0;
  return async function tick() {
    if (running || config.mockMode || Date.now() < next) return;
    running = true;
    next = Date.now() + 60000;
    try {
      const db = getDb();
      if (!await detectFailures(db, config.repoRoot)) return;
      const jobs = await db.query(`select id, checked_at::text as previous_check from ${ledger} where state in ('approved','partial')
        order by checked_at nulls first, reviewed_at limit 12`);
      for (const { id, previous_check } of jobs.rows) {
        try { await deliverRecovery(db, id); }
        catch {
          await db.query(`update ${ledger} set checked_at=now(),reason='Delivery could not be verified. Retrying automatically.'
            where id=$1 and state in ('approved','partial')
              and checked_at is not distinct from $2::timestamptz`, [id, previous_check]);
        }
      }
    } catch {
      console.warn("Welcome Back recovery could not complete the scheduled scan.");
    } finally { running = false; }
  };
}
