// Completeness check for the bundled Market Bot seed plan (issue #440).
//
// Every item in the catalog (runtime/data/admin-items.json) must have a
// recorded outcome: a row in the plan, a whole-source rule, or an entry in
// the named exclusion list (runtime/data/market-seed-exclusions.json) with a
// reason. A new catalog row that is none of these is a gap, so the next game
// build cannot silently lose items from the Exchange. Pure functions; the
// test feeds them the real files and synthetic ones.

export const EXCLUSION_DECISIONS = Object.freeze(["excluded", "unverified", "candidate"]);

function ids(list) {
  return Array.isArray(list) ? list.map((value) => String(value)) : [];
}

export function findCoverageGaps({ catalog, plan, exclusions }) {
  const catalogRows = Array.isArray(catalog) ? catalog : [];
  const catalogIds = new Set();
  const catalogSource = new Map();
  const problems = [];
  for (const row of catalogRows) {
    const id = String(row?.id ?? "").trim();
    if (!id) { problems.push("a catalog row has no id"); continue; }
    if (catalogIds.has(id)) problems.push(`catalog id ${id} appears more than once`);
    catalogIds.add(id);
    catalogSource.set(id, String(row?.source ?? ""));
  }
  const planIds = new Set((Array.isArray(plan?.rows) ? plan.rows : []).map((row) => String(row?.template_id ?? "")).filter(Boolean));

  const sources = exclusions?.sources && typeof exclusions.sources === "object" ? exclusions.sources : {};
  const reasons = exclusions?.reasons && typeof exclusions.reasons === "object" ? exclusions.reasons : {};
  const listed = exclusions?.items && typeof exclusions.items === "object" ? exclusions.items : {};

  const listedBy = new Map();
  for (const [code, list] of Object.entries(listed)) {
    if (!Array.isArray(list)) { problems.push(`exclusion group "${code}" is not a list`); continue; }
    const reason = reasons[code];
    if (!reason || !String(reason.text || "").trim()) problems.push(`exclusion group "${code}" has no reason text`);
    else if (!EXCLUSION_DECISIONS.includes(reason.decision)) problems.push(`exclusion group "${code}" has an unknown decision "${reason.decision}"`);
    for (const id of ids(list)) {
      if (listedBy.has(id)) problems.push(`${id} is listed twice (${listedBy.get(id)} and ${code})`);
      else listedBy.set(id, code);
    }
  }
  for (const [source, rule] of Object.entries(sources)) {
    if (!String(rule?.reason || "").trim()) problems.push(`source rule "${source}" has no reason text`);
    if (!EXCLUSION_DECISIONS.includes(rule?.decision)) problems.push(`source rule "${source}" has an unknown decision "${rule?.decision}"`);
  }

  for (const code of Object.keys(reasons)) {
    if (!Object.hasOwn(listed, code)) problems.push(`reason "${code}" has no list of items`);
  }
  const catalogSources = new Set(catalogSource.values());
  for (const source of Object.keys(sources)) {
    if (!catalogSources.has(source)) problems.push(`source rule "${source}" matches no catalog item`);
  }

  const missing = [];
  for (const id of [...catalogIds].sort()) {
    if (planIds.has(id) || listedBy.has(id) || Object.hasOwn(sources, catalogSource.get(id))) continue;
    missing.push(id);
  }
  // An entry that is now a plan row, or no longer exists, is stale: keeping it
  // would hide the next regression of the same id.
  const stale = [];
  for (const [id, code] of listedBy) {
    if (planIds.has(id)) stale.push(`${id} (${code}) is now a plan row; remove it from the exclusion list`);
    else if (!catalogIds.has(id)) stale.push(`${id} (${code}) is not in the catalog; remove it from the exclusion list`);
  }
  // A plan row, or a listed id, inside a source a whole-source rule covers
  // would be hidden by the rule: report it so the rule or the row is fixed.
  for (const id of planIds) {
    if (catalogIds.has(id) && Object.hasOwn(sources, catalogSource.get(id))) stale.push(`${id} is a plan row in source ${catalogSource.get(id)}, which a source rule excludes`);
  }
  for (const [id, code] of listedBy) {
    if (catalogIds.has(id) && Object.hasOwn(sources, catalogSource.get(id))) stale.push(`${id} (${code}) is already covered by the ${catalogSource.get(id)} source rule`);
  }
  const planNotInCatalog = [...planIds].filter((id) => !catalogIds.has(id)).sort();

  return { missing, stale: stale.sort(), planNotInCatalog, problems };
}
