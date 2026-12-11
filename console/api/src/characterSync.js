// Character sync for the Server Transfer Import: compares one character on the
// source server with the same character (same FLS id) on this server and
// copies only what is missing or older here. Nothing that is newer on this
// server is overwritten, so a sync can be repeated safely.
//
// "Newer" per kind of data:
// - Unlock-style data (research, recipes, customizations, journeys, map areas,
//   lore, dialogue, tutorials, tags, building sets, keystones, lessons) is
//   merged: whatever is missing here is added, and an entry is upgraded only
//   when the source has strictly more progress (a completed journey node, a
//   purchased research entry, a later tutorial state, ...).
// - Monotonic progress (XP and skills, specialization XP, faction reputation)
//   is taken from the source only when the source value is higher.
// - Balances without history (Intel, Solaris and other currencies) follow the
//   character that logged in last: the source wins only when its last login is
//   later than the last login of the character here.
// - Items and bases have no identity across servers. A ledger on this server
//   remembers every source item and base that was transferred, so a later sync
//   copies only items and bases that were never transferred before.
//
// The planning functions are pure (no database) so every rule is unit tested;
// readCharacterState() and writeCharacterSync() do the I/O.

export const SYNC_CATEGORIES = Object.freeze([
  "items",
  "progression",
  "research",
  "recipes",
  "customizations",
  "journeys",
  "mapAreas",
  "lore",
  "dialogue",
  "tutorials",
  "factions",
  "specializations",
  "buildingSets",
  "currency",
  "lessons"
]);

// Categories the game's own character_transfer_export does not contain; a
// newly created character receives them from the sync after the import.
export const CREATE_SUPPLEMENT_CATEGORIES = Object.freeze(["lessons"]);

export const LEDGER_TABLE = "dune.console_character_transfer_ledger";

// Research entries: a higher rank is more progress. Unknown states never
// replace a known one.
const TECH_RANK = Object.freeze({ Locked: 0, ManuallyLocked: 1, Unlocked: 2, Purchased: 3 });
// Canceled is a dismissal, not progress: it ranks like None.
const TUTORIAL_RANK = Object.freeze({ None: 0, Canceled: 0, Revealed: 1, Active: 2, Completed: 3 });

function rank(table, value) {
  return Object.prototype.hasOwnProperty.call(table, value) ? table[value] : -1;
}

function emptySummary() {
  return { added: 0, updated: 0, kept: 0 };
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function timeValue(value) {
  if (value == null || value === "") return null;
  const parsed = Date.parse(String(value).replace(" ", "T"));
  return Number.isFinite(parsed) ? parsed : null;
}

// True only when both logins are known and the source one is later.
export function sourceIsNewer(sourceLastLogin, targetLastLogin) {
  const source = timeValue(sourceLastLogin);
  const target = timeValue(targetLastLogin);
  return source != null && target != null && source > target;
}

// Generic keyed merge: entries missing on the target are added, an existing
// entry is replaced only when better(source, target) says so.
export function mergeKeyed(targetList, sourceList, keyOf, better = () => false) {
  const result = (targetList || []).map(clone);
  const index = new Map(result.map((entry, i) => [keyOf(entry), i]));
  const summary = emptySummary();
  const changed = [];
  for (const entry of sourceList || []) {
    const key = keyOf(entry);
    if (key == null || key === "") continue;
    if (!index.has(key)) {
      index.set(key, result.length);
      result.push(clone(entry));
      changed.push(entry);
      summary.added += 1;
    } else if (better(entry, result[index.get(key)])) {
      result[index.get(key)] = clone(entry);
      changed.push(entry);
      summary.updated += 1;
    } else {
      summary.kept += 1;
    }
  }
  return { list: result, changed, summary };
}

function techEntries(component) {
  return component?.m_TechKnowledge?.m_TechKnowledgeData || [];
}

export function mergeResearch(target, source) {
  const merged = mergeKeyed(techEntries(target), techEntries(source), (e) => e?.ItemKey,
    (s, t) => rank(TECH_RANK, s?.UnlockedState) > rank(TECH_RANK, t?.UnlockedState));
  const sourceIndex = Number(source?.m_NextTechTreeUpgradeIndex);
  const targetIndex = Number(target?.m_NextTechTreeUpgradeIndex);
  const raiseIndex = Number.isFinite(sourceIndex) && (!Number.isFinite(targetIndex) || sourceIndex > targetIndex);
  const changed = merged.changed.length > 0 || raiseIndex;
  if (raiseIndex) merged.summary.updated += 1;
  if (!changed) return { changed: false, summary: merged.summary, component: target };
  const component = clone(target) || {};
  component.m_TechKnowledge = { ...(component.m_TechKnowledge || {}), m_TechKnowledgeData: merged.list };
  if (raiseIndex) component.m_NextTechTreeUpgradeIndex = sourceIndex;
  if (component.m_TechKnowledgePoints == null && source?.m_TechKnowledgePoints != null) {
    component.m_TechKnowledgePoints = source.m_TechKnowledgePoints;
  }
  return { changed: true, summary: merged.summary, component };
}

function recipeKey(recipe) {
  const name = recipe?.BaseRecipeId?.Name;
  return name ? `${name}|${Number(recipe?.m_QualityLevel) || 0}` : null;
}

export function mergeRecipes(target, source) {
  // A limited-use recipe here is upgraded when the source knows it unlimited;
  // otherwise the recipe here (with its remaining uses) is kept.
  const merged = mergeKeyed(target?.m_KnownItemRecipes, source?.m_KnownItemRecipes, recipeKey,
    (s, t) => t?.m_bIsLimitedUseRecipe === true && s?.m_bIsLimitedUseRecipe === false);
  if (!merged.changed.length) return { changed: false, summary: merged.summary, component: target };
  return { changed: true, summary: merged.summary, component: { ...(clone(target) || {}), m_KnownItemRecipes: merged.list } };
}

function customizationIds(component) {
  return component?.m_UnlockedCustomizationSerializableList?.m_UnlockedCustomizationIds || [];
}

export function mergeCustomizations(target, source) {
  const merged = mergeKeyed(customizationIds(target), customizationIds(source), (e) => e?.m_CustomizationId);
  if (!merged.changed.length) return { changed: false, summary: merged.summary, component: target };
  const component = clone(target) || {};
  component.m_UnlockedCustomizationSerializableList = {
    ...(component.m_UnlockedCustomizationSerializableList || {}),
    m_UnlockedCustomizationIds: merged.list
  };
  return { changed: true, summary: merged.summary, component };
}

function journeyComplete(row) {
  return String(row?.complete_condition_state).trim() === "true";
}

// Landsraad-cycle nodes belong to the world's current term, not to the
// character, and are never copied.
export function mergeJourneys(target, source) {
  const personal = (source || []).filter((row) => row.reset_group !== "LandsraadCycle");
  return mergeKeyed(target, personal, (row) => row.story_node_id, (s, t) => journeyComplete(s) && !journeyComplete(t));
}

export function mergeMapAreas(target, source) {
  return mergeKeyed(target, source, (row) => `${row.map_name}|${row.area_id}`,
    (s, t) => !t.time_discovered && Boolean(s.time_discovered));
}

// Lore is a bit array (one bit per lore entry): bitwise OR of both servers.
export function mergeLoreBits(target, source) {
  const a = String(target || "");
  const b = String(source || "");
  const length = Math.max(a.length, b.length);
  let merged = "";
  let added = 0;
  for (let i = 0; i < length; i += 1) {
    const here = a[i] === "1";
    const there = b[i] === "1";
    if (there && !here) added += 1;
    merged += here || there ? "1" : "0";
  }
  return { changed: added > 0, bits: merged, summary: { added, updated: 0, kept: 0 } };
}

export function mergeSet(target, source) {
  const have = new Set((target || []).map(String));
  const added = [...new Set((source || []).map(String))].filter((value) => !have.has(value));
  return { added, summary: { added: added.length, updated: 0, kept: (source || []).length - added.length } };
}

export function mergeTutorials(target, source) {
  return mergeKeyed(target, source, (row) => row.name,
    (s, t) => rank(TUTORIAL_RANK, s.tutorial_state) > rank(TUTORIAL_RANK, t.tutorial_state));
}

export function mergeFaction(target, source) {
  if (!source) return { changed: false, row: target, summary: emptySummary() };
  if (!target) return { changed: true, row: source, summary: { added: 1, updated: 0, kept: 0 } };
  const newer = (timeValue(source.changed) ?? -Infinity) > (timeValue(target.changed) ?? -Infinity);
  if (!newer || source.faction === target.faction) return { changed: false, row: target, summary: { added: 0, updated: 0, kept: 1 } };
  return { changed: true, row: source, summary: { added: 0, updated: 1, kept: 0 } };
}

export function mergeReputation(target, source) {
  return mergeKeyed(target, source, (row) => row.faction, (s, t) => Number(s.amount) > Number(t.amount));
}

export function mergeTracks(target, source) {
  return mergeKeyed(target, source, (row) => row.track_type, (s, t) => Number(s.xp_amount) > Number(t.xp_amount));
}

export function mergeLessons(target, source) {
  return mergeKeyed(target, source, (row) => row.lesson_id, (s, t) => {
    const state = Number(s.lesson_state) - Number(t.lesson_state);
    return state > 0 || (state === 0 && Number(s.lesson_progress) > Number(t.lesson_progress));
  });
}

function totalXp(level) {
  const data = Array.isArray(level) ? level[1] : level;
  const value = Number(data?.TotalXPEarned);
  return Number.isFinite(value) ? value : null;
}

// Balances (currency) follow the character that logged in last.
export function mergeBalances(target, source, newer) {
  return mergeKeyed(target, source, (row) => row.currency_id, (s, t) => newer && String(s.balance) !== String(t.balance));
}

// Plans the whole sync. `ledgerItems` holds the source item ids that were
// transferred before; they are never copied again.
export function planCharacterSync(source, target, categories, { ledgerItems = new Set(), sourceNewer = false } = {}) {
  const wanted = new Set(categories);
  const plan = { categories: [...wanted], summary: {}, writes: {} };
  const set = (name, summary, write) => {
    plan.summary[name] = summary;
    if (write !== undefined) plan.writes[name] = write;
  };

  if (wanted.has("items")) {
    const items = (source.items || []).filter((item) => !ledgerItems.has(String(item.id)));
    set("items", { added: items.length, updated: 0, kept: (source.items || []).length - items.length }, items.length ? items : undefined);
  }
  if (wanted.has("progression")) {
    const sourceXp = totalXp(source.level);
    const targetXp = totalXp(target.level);
    const level = source.level && sourceXp != null && (targetXp == null || sourceXp > targetXp);
    const intel = sourceNewer && source.intel != null && String(source.intel) !== String(target.intel ?? "");
    set("progression", { added: 0, updated: Number(level) + Number(intel), kept: Number(!level) + Number(!intel) },
      level || intel ? { level: level ? source.level : null, intel: intel ? source.intel : null } : undefined);
  }
  if (wanted.has("research")) {
    const merged = mergeResearch(target.research, source.research);
    set("research", merged.summary, merged.changed ? merged.component : undefined);
  }
  if (wanted.has("recipes")) {
    const merged = mergeRecipes(target.recipes, source.recipes);
    set("recipes", merged.summary, merged.changed ? merged.component : undefined);
  }
  if (wanted.has("customizations")) {
    const merged = mergeCustomizations(target.customizations, source.customizations);
    set("customizations", merged.summary, merged.changed ? merged.component : undefined);
  }
  if (wanted.has("journeys")) {
    const merged = mergeJourneys(target.journeys, source.journeys);
    set("journeys", merged.summary, merged.changed.length ? merged.changed : undefined);
  }
  if (wanted.has("mapAreas")) {
    const merged = mergeMapAreas(target.mapAreas, source.mapAreas);
    set("mapAreas", merged.summary, merged.changed.length ? merged.changed : undefined);
  }
  if (wanted.has("lore")) {
    const merged = mergeLoreBits(target.lore, source.lore);
    set("lore", merged.summary, merged.changed ? merged.bits : undefined);
  }
  if (wanted.has("dialogue")) {
    const npcs = mergeSet(target.dialogueNpcs, source.dialogueNpcs);
    const nodes = mergeSet(target.dialogueNodes, source.dialogueNodes);
    set("dialogue", { added: npcs.summary.added + nodes.summary.added, updated: 0, kept: npcs.summary.kept + nodes.summary.kept },
      npcs.added.length || nodes.added.length ? { npcs: npcs.added, nodes: nodes.added } : undefined);
  }
  if (wanted.has("tutorials")) {
    const merged = mergeTutorials(target.tutorials, source.tutorials);
    set("tutorials", merged.summary, merged.changed.length ? merged.changed : undefined);
  }
  if (wanted.has("factions")) {
    const faction = mergeFaction(target.faction, source.faction);
    const reputation = mergeReputation(target.reputation, source.reputation);
    const tags = mergeSet(target.tags, source.tags);
    const summary = {
      added: faction.summary.added + reputation.summary.added + tags.summary.added,
      updated: faction.summary.updated + reputation.summary.updated,
      kept: faction.summary.kept + reputation.summary.kept + tags.summary.kept
    };
    const changed = faction.changed || reputation.changed.length || tags.added.length;
    set("factions", summary, changed ? { faction: faction.changed ? faction.row : null, reputation: reputation.changed, tags: tags.added } : undefined);
  }
  if (wanted.has("specializations")) {
    const tracks = mergeTracks(target.tracks, source.tracks);
    const keystones = mergeSet(target.keystones, source.keystones);
    const summary = {
      added: tracks.summary.added + keystones.summary.added,
      updated: tracks.summary.updated,
      kept: tracks.summary.kept + keystones.summary.kept
    };
    set("specializations", summary, tracks.changed.length || keystones.added.length ? { tracks: tracks.changed, keystones: keystones.added } : undefined);
  }
  if (wanted.has("buildingSets")) {
    const merged = mergeSet(target.buildingSets, source.buildingSets);
    set("buildingSets", merged.summary, merged.added.length ? merged.added : undefined);
  }
  if (wanted.has("currency")) {
    const merged = mergeBalances(target.currency, source.currency, sourceNewer);
    set("currency", merged.summary, merged.changed.length ? merged.changed : undefined);
  }
  if (wanted.has("lessons")) {
    const merged = mergeLessons(target.lessons, source.lessons);
    set("lessons", merged.summary, merged.changed.length ? merged.changed : undefined);
  }
  plan.changes = Object.values(plan.summary).reduce((sum, s) => sum + s.added + s.updated, 0);
  return plan;
}

// ---------------------------------------------------------------------------
// Reading one character (same SQL on source and target)

const ITEM_COLUMNS = `
  it.id::text as id, it.template_id, it.stack_size::text as stack_size, it.position_index::text as position_index,
  it.acquisition_time::text as acquisition_time, it.stats::text as stats, it.quality_level::text as quality_level,
  it.volume_override, inv.inventory_type`;

export async function readCharacterState(db, ids, { items = false, inventoryTypes = [] } = {}) {
  const { characterId, controllerId, pawnId } = ids;
  const q = (text, values) => db.query(text, values).then((r) => r.rows);
  const [props, level, journeys, mapAreas, lore, npcs, nodes, tutorials, faction, reputation, tags, tracks, keystones, sets, currency, lessons, itemRows] = await Promise.all([
    q(`select properties -> 'TechKnowledgePlayerComponent' as research,
              properties -> 'CraftingRecipesLibraryActorComponent' as recipes,
              properties -> 'CustomizationLibraryActorComponent' as customizations
       from dune.actors where id = $1::bigint`, [pawnId]),
    q(`select fe.components -> 'FLevelComponent' as level
       from dune.fgl_entities fe join dune.actor_fgl_entities afe on afe.entity_id = fe.entity_id
       where afe.slot_name = 'DuneCharacter' and afe.actor_id = $1::bigint limit 1`, [pawnId]),
    q(`select story_node_id, override_reward_block, complete_condition_state::text as complete_condition_state,
              reveal_condition_state::text as reveal_condition_state, has_pending_reward,
              metadata_state::text as metadata_state, reset_group::text as reset_group,
              fail_condition_state::text as fail_condition_state
       from dune.journey_story_node where character_id = $1::bigint`, [characterId]),
    q(`select area_id, map_name, time_discovered::text as time_discovered, time_first_entered::text as time_first_entered,
              items_surveyed_target::text as items_surveyed_target, items_surveyed_progress::text as items_surveyed_progress
       from dune.map_areas where character_id = $1::bigint and map_name <> 'DeepDesert'`, [characterId]),
    q("select consumed_bit_array::text as bits from dune.consumed_per_player_lore where actor_id = $1::bigint", [controllerId]),
    q("select npc_name from dune.dialogue_met_npcs where player_id = $1::bigint", [controllerId]),
    q("select node_id from dune.dialogue_taken_nodes where player_id = $1::bigint", [controllerId]),
    q(`select t.name, tp.tutorial_state::text as tutorial_state
       from dune.tutorial_per_player tp join dune.tutorials t on t.id = tp.tutorial_id
       where tp.player_id = $1::bigint`, [controllerId]),
    q(`select f.name as faction, pf.utc_time_faction_change::text as changed
       from dune.player_faction pf join dune.factions f on f.id = pf.faction_id
       where pf.actor_id = $1::bigint`, [controllerId]),
    q(`select f.name as faction, r.reputation_amount as amount
       from dune.player_faction_reputation r join dune.factions f on f.id = r.faction_id
       where r.actor_id = $1::bigint`, [controllerId]),
    q("select tag from dune.player_tags where character_id = $1::bigint", [characterId]),
    q("select track_type::text as track_type, xp_amount, level from dune.specialization_tracks where player_id = $1::bigint", [controllerId]),
    q(`select m.name from dune.purchased_specialization_keystones k
       join dune.specialization_keystones_map m on m.id = k.keystone_id
       where k.player_id = $1::bigint`, [controllerId]),
    q("select coalesce(learned_building_sets, '{}')::text[] as sets from dune.building_progression where character_id = $1::bigint", [characterId]),
    q(`select currency_id::text as currency_id, balance::text as balance
       from dune.player_virtual_currency_balances where player_controller_id = $1::bigint`, [controllerId]),
    q(`select lesson_id, lesson_state::text as lesson_state, lesson_progress, is_new
       from dune.mnemonic_recall where character_id = $1::bigint`, [characterId]),
    items ? q(`select ${ITEM_COLUMNS}
       from dune.items it join dune.inventories inv on inv.id = it.inventory_id
       where inv.actor_id = $1::bigint and inv.inventory_type = any($2::int[])
       order by inv.inventory_type, it.position_index, it.id`, [pawnId, inventoryTypes]) : Promise.resolve([])
  ]);
  const p = props[0] || {};
  return {
    research: p.research || null,
    recipes: p.recipes || null,
    customizations: p.customizations || null,
    intel: p.research?.m_TechKnowledgePoints ?? null,
    level: level[0]?.level || null,
    journeys,
    mapAreas,
    lore: lore[0]?.bits || "",
    dialogueNpcs: npcs.map((r) => r.npc_name),
    dialogueNodes: nodes.map((r) => String(r.node_id)),
    tutorials,
    faction: faction[0] || null,
    reputation,
    tags: tags.map((r) => r.tag),
    tracks,
    keystones: keystones.map((r) => r.name),
    buildingSets: sets[0]?.sets || [],
    currency,
    lessons,
    items: itemRows
  };
}

// ---------------------------------------------------------------------------
// Writing one character (inside the caller's transaction)

// Returns what was written per category; names the game does not know here
// (a tutorial, faction or keystone missing on this server) are reported.
export async function writeCharacterSync(tx, ids, plan) {
  const { characterId, controllerId, pawnId } = ids;
  const w = plan.writes;
  const notes = [];

  const props = [["research", "TechKnowledgePlayerComponent"], ["recipes", "CraftingRecipesLibraryActorComponent"], ["customizations", "CustomizationLibraryActorComponent"]];
  for (const [name, key] of props) {
    if (!w[name]) continue;
    await tx.query(`update dune.actors set properties = jsonb_set(coalesce(properties, '{}'::jsonb), $2::text[], $3::jsonb, true) where id = $1::bigint`,
      [pawnId, [key], JSON.stringify(w[name])]);
  }
  if (w.progression?.level) {
    await tx.query(`
      update dune.fgl_entities fe set components = jsonb_set(fe.components, '{FLevelComponent}', $2::jsonb, true)
      from dune.actor_fgl_entities afe
      where afe.entity_id = fe.entity_id and afe.slot_name = 'DuneCharacter' and afe.actor_id = $1::bigint`,
    [pawnId, JSON.stringify(w.progression.level)]);
  }
  if (w.progression?.intel != null) {
    await tx.query(`
      update dune.actors set properties = jsonb_set(properties, '{TechKnowledgePlayerComponent,m_TechKnowledgePoints}', to_jsonb($2::bigint), true)
      where id = $1::bigint and properties ? 'TechKnowledgePlayerComponent'`, [pawnId, String(w.progression.intel)]);
  }
  if (w.journeys) {
    await tx.query(`
      insert into dune.journey_story_node (character_id, story_node_id, override_reward_block, complete_condition_state,
        reveal_condition_state, has_pending_reward, metadata_state, reset_group, fail_condition_state)
      select $1::bigint, j.story_node_id, j.override_reward_block, j.complete_condition_state::jsonb,
             j.reveal_condition_state::jsonb, j.has_pending_reward, j.metadata_state::jsonb,
             j.reset_group::dune.journeystoryresetgroup, j.fail_condition_state::jsonb
      from jsonb_to_recordset($2::jsonb) as j(story_node_id text, override_reward_block boolean, complete_condition_state text,
        reveal_condition_state text, has_pending_reward boolean, metadata_state text, reset_group text, fail_condition_state text)
      on conflict (character_id, story_node_id) do update set
        override_reward_block = excluded.override_reward_block,
        complete_condition_state = excluded.complete_condition_state,
        reveal_condition_state = excluded.reveal_condition_state,
        has_pending_reward = excluded.has_pending_reward,
        metadata_state = excluded.metadata_state,
        reset_group = excluded.reset_group,
        fail_condition_state = excluded.fail_condition_state`,
    [characterId, JSON.stringify(w.journeys)]);
  }
  if (w.mapAreas) {
    // The survey marker id belongs to the source server's markers table.
    await tx.query(`
      insert into dune.map_areas (character_id, area_id, map_name, time_discovered, time_first_entered,
        survey_point_marker_id, items_surveyed_target, items_surveyed_progress)
      select $1::bigint, m.area_id, m.map_name, m.time_discovered::timestamp, m.time_first_entered::timestamp,
             null, m.items_surveyed_target::jsonb, m.items_surveyed_progress::jsonb
      from jsonb_to_recordset($2::jsonb) as m(area_id smallint, map_name text, time_discovered text, time_first_entered text,
        items_surveyed_target text, items_surveyed_progress text)
      on conflict (character_id, area_id, map_name) do update set
        time_discovered = excluded.time_discovered,
        time_first_entered = coalesce(dune.map_areas.time_first_entered, excluded.time_first_entered),
        items_surveyed_target = coalesce(dune.map_areas.items_surveyed_target, excluded.items_surveyed_target),
        items_surveyed_progress = coalesce(dune.map_areas.items_surveyed_progress, excluded.items_surveyed_progress)`,
    [characterId, JSON.stringify(w.mapAreas)]);
  }
  if (w.lore) {
    await tx.query(`
      insert into dune.consumed_per_player_lore (actor_id, consumed_bit_array) values ($1::bigint, $2::varbit)
      on conflict (actor_id) do update set consumed_bit_array = excluded.consumed_bit_array`, [controllerId, w.lore]);
  }
  if (w.dialogue) {
    if (w.dialogue.npcs.length) {
      await tx.query(`insert into dune.dialogue_met_npcs (player_id, npc_name) select $1::bigint, n from unnest($2::text[]) n
        on conflict do nothing`, [controllerId, w.dialogue.npcs]);
    }
    if (w.dialogue.nodes.length) {
      await tx.query(`insert into dune.dialogue_taken_nodes (player_id, node_id) select $1::bigint, n from unnest($2::int[]) n
        on conflict do nothing`, [controllerId, w.dialogue.nodes]);
    }
  }
  if (w.tutorials) {
    const written = (await tx.query(`
      insert into dune.tutorial_per_player (player_id, tutorial_id, tutorial_state)
      select $1::bigint, t.id, s.tutorial_state::dune.tutorialstate
      from jsonb_to_recordset($2::jsonb) as s(name text, tutorial_state text)
      join dune.tutorials t on t.name = s.name
      on conflict (player_id, tutorial_id) do update set tutorial_state = excluded.tutorial_state
      returning tutorial_id`, [controllerId, JSON.stringify(w.tutorials)])).rows.length;
    if (written < w.tutorials.length) notes.push(`${w.tutorials.length - written} tutorial(s) are unknown on this server and were skipped.`);
  }
  if (w.factions) {
    if (w.factions.faction) {
      const done = await tx.query(`
        insert into dune.player_faction (actor_id, faction_id, utc_time_faction_change)
        select $1::bigint, f.id, $3::timestamp from dune.factions f where f.name = $2
        on conflict (actor_id) do update set faction_id = excluded.faction_id, utc_time_faction_change = excluded.utc_time_faction_change`,
      [controllerId, w.factions.faction.faction, w.factions.faction.changed]);
      if (!done.rowCount) notes.push(`Faction "${w.factions.faction.faction}" is unknown on this server and was skipped.`);
    }
    if (w.factions.reputation.length) {
      const written = await tx.query(`
        insert into dune.player_faction_reputation (actor_id, faction_id, reputation_amount)
        select $1::bigint, f.id, r.amount from jsonb_to_recordset($2::jsonb) as r(faction text, amount int)
        join dune.factions f on f.name = r.faction
        on conflict (actor_id, faction_id) do update set reputation_amount = excluded.reputation_amount`,
      [controllerId, JSON.stringify(w.factions.reputation)]);
      const count = written.rowCount ?? w.factions.reputation.length;
      if (count < w.factions.reputation.length) {
        notes.push(`${w.factions.reputation.length - count} reputation entr(ies) name a faction unknown on this server and were skipped.`);
      }
    }
    if (w.factions.tags.length) {
      await tx.query(`insert into dune.player_tags (character_id, tag) select $1::bigint, t from unnest($2::text[]) t
        on conflict do nothing`, [characterId, w.factions.tags]);
    }
  }
  if (w.specializations) {
    if (w.specializations.tracks.length) {
      await tx.query(`
        insert into dune.specialization_tracks (player_id, track_type, xp_amount, level)
        select $1::bigint, t.track_type::dune.specializationtracktype, t.xp_amount, t.level
        from jsonb_to_recordset($2::jsonb) as t(track_type text, xp_amount int, level real)
        on conflict (player_id, track_type) do update set xp_amount = excluded.xp_amount, level = excluded.level`,
      [controllerId, JSON.stringify(w.specializations.tracks)]);
    }
    if (w.specializations.keystones.length) {
      const written = (await tx.query(`
        insert into dune.purchased_specialization_keystones (player_id, keystone_id)
        select $1::bigint, m.id from dune.specialization_keystones_map m where m.name = any($2::text[])
        on conflict do nothing returning keystone_id`, [controllerId, w.specializations.keystones])).rows.length;
      if (written < w.specializations.keystones.length) {
        notes.push(`${w.specializations.keystones.length - written} keystone(s) are unknown on this server and were skipped.`);
      }
    }
  }
  if (w.buildingSets) {
    const updated = await tx.query(`
      update dune.building_progression bp
      set learned_building_sets = (select array_agg(distinct s order by s) from unnest(coalesce(bp.learned_building_sets, '{}') || $2::text[]) s)
      where bp.character_id = $1::bigint`, [characterId, w.buildingSets]);
    if (!updated.rowCount) {
      await tx.query("insert into dune.building_progression (character_id, learned_building_sets, new_buildable_pieces) values ($1::bigint, $2::text[], '{}')",
        [characterId, w.buildingSets]);
    }
  }
  if (w.currency) {
    await tx.query(`
      insert into dune.player_virtual_currency_balances (player_controller_id, currency_id, balance)
      select $1::bigint, c.currency_id::dune.virtualwallettype, c.balance::bigint
      from jsonb_to_recordset($2::jsonb) as c(currency_id text, balance text)
      on conflict (player_controller_id, currency_id) do update set balance = excluded.balance`,
    [controllerId, JSON.stringify(w.currency)]);
  }
  if (w.lessons) {
    await tx.query(`
      insert into dune.mnemonic_recall (character_id, lesson_id, lesson_state, lesson_progress, is_new)
      select $1::bigint, l.lesson_id, l.lesson_state::bigint, l.lesson_progress, l.is_new
      from jsonb_to_recordset($2::jsonb) as l(lesson_id text, lesson_state text, lesson_progress int, is_new boolean)
      on conflict (character_id, lesson_id) do update set
        lesson_state = excluded.lesson_state, lesson_progress = excluded.lesson_progress`,
    [characterId, JSON.stringify(w.lessons)]);
  }
  return { summary: plan.summary, notes };
}

// ---------------------------------------------------------------------------
// Ledger: what was transferred from which source server

// A stable identity of the source database. The connection address is not
// stable (SSH tunnels use a random local port), the cluster id is.
export async function sourceIdentity(source) {
  try {
    const row = (await source.query("select system_identifier::text as id from pg_control_system()")).rows[0];
    if (row?.id) return `pg:${row.id}`;
  } catch {}
  const row = (await source.query(`
    select md5(coalesce(string_agg(id::text || ':' || coalesce("user", ''), ',' order by id), '')) as id
    from (select id, "user" from dune.accounts order by id limit 50) a`)).rows[0];
  return `accounts:${row?.id || "unknown"}`;
}

export async function ensureLedger(tx) {
  // Concurrent first runs would collide in the catalog; a transaction-scoped
  // advisory lock serializes the creation.
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [LEDGER_TABLE]);
  await tx.query(`
    create table if not exists ${LEDGER_TABLE} (
      source_key text not null,
      fls text not null,
      kind text not null,
      source_ref text not null,
      target_ref text,
      transferred_at timestamp with time zone not null default current_timestamp,
      details jsonb not null default '{}'::jsonb,
      primary key (source_key, fls, kind, source_ref)
    )`);
}

// Read-only: a missing table means nothing was transferred yet.
export async function readLedger(db, sourceKey) {
  const ledger = { runs: new Map(), items: new Map(), bases: new Map() };
  const exists = (await db.query(`select to_regclass('${LEDGER_TABLE}') is not null as present`)).rows[0]?.present;
  if (!exists) return ledger;
  const rows = (await db.query(`
    select fls, kind, source_ref, target_ref, transferred_at::text as transferred_at, details
    from ${LEDGER_TABLE} where source_key = $1`, [sourceKey])).rows;
  for (const row of rows) {
    if (row.kind === "run") ledger.runs.set(row.fls, { at: row.transferred_at, ...(row.details || {}) });
    else if (row.kind === "item") {
      if (!ledger.items.has(row.fls)) ledger.items.set(row.fls, new Set());
      ledger.items.get(row.fls).add(String(row.source_ref));
    } else if (row.kind === "base") {
      ledger.bases.set(String(row.source_ref), { at: row.transferred_at, fls: row.fls || null, targetRef: row.target_ref || null });
    }
  }
  return ledger;
}

export async function recordLedger(tx, sourceKey, entries) {
  if (!entries.length) return;
  await tx.query(`
    insert into ${LEDGER_TABLE} (source_key, fls, kind, source_ref, target_ref, details)
    select $1, e.fls, e.kind, e.source_ref, e.target_ref, coalesce(e.details, '{}'::jsonb)
    from jsonb_to_recordset($2::jsonb) as e(fls text, kind text, source_ref text, target_ref text, details jsonb)
    on conflict (source_key, fls, kind, source_ref) do update set
      target_ref = coalesce(excluded.target_ref, ${LEDGER_TABLE}.target_ref),
      transferred_at = current_timestamp,
      details = excluded.details`,
  [sourceKey, JSON.stringify(entries.map((e) => ({ ...e, target_ref: e.target_ref ?? null, details: e.details ?? {} })))]);
}

export function normalizeSyncCategories(value) {
  if (value == null) return SYNC_CATEGORIES.filter((category) => category !== "items");
  if (!Array.isArray(value)) return null;
  const unknown = value.filter((c) => !SYNC_CATEGORIES.includes(String(c)));
  if (unknown.length) return null;
  return SYNC_CATEGORIES.filter((c) => value.includes(c));
}
