import { tableExists } from "../duneDb.js";
import { captureArrivalProfile } from "./arrivalProfile.js";

// Detection and enrollment commit together. A failed profile read cannot erase
// a detection, interrupt a game transaction, or advance a previous record.
export async function createArrivalHistory(tx) {
  await tx.query(`create table dune.console_activity_arrival (
    id bigint generated always as identity primary key,
    character_id bigint not null,
    transfer_count integer not null check (transfer_count > 0),
    detected_at timestamptz not null,
    captured_at timestamptz,
    retry_at timestamptz,
    profile jsonb,
    unique (character_id, transfer_count),
    check ((profile is null) = (captured_at is null))
  );
  create index console_activity_arrival_retry on dune.console_activity_arrival(retry_at) where retry_at is not null;
  create index console_activity_arrival_age on dune.console_activity_arrival(detected_at)`);
}

async function captureNext(tx) {
  // Counters and inventory must come from one database snapshot. Concurrent
  // Console processes may work on different arrivals, never the same one.
  await tx.query("set transaction isolation level repeatable read");
  const { rows: [event] } = await tx.query(`
    select id, character_id, transfer_count, detected_at > now() - interval '45 seconds' as fresh
    from dune.console_activity_arrival where retry_at <= now()
    order by retry_at, id limit 1 for update skip locked`);
  if (!event) return false;

  let profile = null;
  if (event.fresh) {
    await tx.query("savepoint arrival_profile");
    try {
      const active = await tx.query(`select 1 from dune.player_state
        where id = $1 and transfer_count = $2`, [event.character_id, event.transfer_count]);
      if (active.rows.length) profile = await captureArrivalProfile(tx, event.character_id);
    } catch {
      // A partial migration or transient read failure can be retried without
      // substituting a much later inventory for the first observed state.
      await tx.query("rollback to savepoint arrival_profile");
    }
  }

  if (profile) {
    await tx.query(`update dune.console_activity_arrival set
        profile = $2::jsonb, captured_at = transaction_timestamp(), retry_at = null
      where id = $1 and profile is null`, [event.id, JSON.stringify(profile)]);
  } else {
    await tx.query(`update dune.console_activity_arrival set
      retry_at = case when $2 then clock_timestamp() + interval '2 seconds' end
      where id = $1`, [event.id, event.fresh]);
  }
  return true;
}

export async function capturePendingArrivals(db) {
  for (let i = 0; i < 12; i++) {
    if (!await db.transaction(captureNext)) return;
  }
}

export async function arrivalInspection(db, id) {
  if (!await tableExists(db, "console_activity_arrival")) return null;
  const { rows: [row] } = await db.query(`
    select a.id::text, a.character_id::text, a.transfer_count as count,
      a.detected_at, a.captured_at, a.profile as arrival,
      (select max(p.id)::text from dune.console_activity_arrival p
        where p.character_id=a.character_id and p.id<a.id and p.profile is not null
        and p.detected_at > now() - interval '90 days') as previous_id,
      (select min(p.id)::text from dune.console_activity_arrival p
        where p.character_id=a.character_id and p.id>a.id and p.profile is not null
        and p.detected_at > now() - interval '90 days') as next_id
    from dune.console_activity_arrival a
    where a.id=$1 and a.profile is not null and a.detected_at > now() - interval '90 days'`, [id]);
  if (!row) return null;
  const { character_id, ...data } = row;
  // Never follow the account to a replacement character. The saved profile
  // remains useful even when current data is unavailable.
  const current = await db.transaction(async (tx) => {
    await tx.query("set transaction isolation level repeatable read, read only");
    return captureArrivalProfile(tx, character_id);
  }).catch(() => null);
  return { ...data, current };
}
