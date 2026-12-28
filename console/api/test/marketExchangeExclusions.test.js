// What the Exchange must never carry (issue 1649): everything the game keeps off the Exchange (items tagged
// Items.ExcludeFromExchange or Items.HideFromExchange, as a generated id list) plus the Console's own additions
// (Processed Ice, Solari). One runtime source, honoured by every Exchange path: Market Bot seed and buyback, new items,
// the market item picker, CSV plans and the bot item rows. Give, fill and add are not Exchange paths and must not change.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as overrides from "../src/services/marketItemOverrides.js";
import { csvToPlanRows, importMarketSeedPlanFromCsv } from "../src/services/marketSeedPlans.js";
import { listCatalogItems, resolveCatalogItem } from "../src/adminCatalog.js";
import { planPlayerItemGrant } from "../src/giveItemsSet.js";
import { loadMarketSeedPlan } from "../src/addonSeedJob.js";

const {
  saveMarketItemOverrides,
  readUnsafeTemplateIds,
  readExcludedTemplateIds,
  readMarketItemOverrides,
  listBotItemCatalogPickerItems,
  mergeMarketSeedPlanWithOverrides,
  mergeBuybackSeedPlanWithOverrides
} = overrides;

const REAL_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SRC = join(REAL_ROOT, "console/api/src");
const EXCLUSIONS = "runtime/data/market-exchange-exclusions.json";
const GAME_SAMPLE = "GameTaggedThing"; // stands in for an item the game tags as not exchangeable

function withRepo(run, { exclusions = true, plan = true } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "market-exclusions-"));
  try {
    mkdirSync(join(repo, "runtime/data"), { recursive: true });
    if (plan) {
      writeFileSync(join(repo, "runtime/data/market-seed-plan.json"), JSON.stringify({
        price_multiplier: 1,
        rows: [{ template_id: "Existing1", price: 10, quality_level: 0 }],
        unsafe_template_ids: []
      }));
    }
    if (exclusions) {
      writeFileSync(join(repo, EXCLUSIONS), JSON.stringify({
        consoleAdditions: [{ id: "ProcessedIce", reason: "Console addition: currency" }],
        game: [GAME_SAMPLE]
      }));
    }
    writeFileSync(join(repo, "runtime/data/admin-items.json"), JSON.stringify([
      { id: "GoodWeapon", name: "Good Weapon", category: "weapons", source: "Weapons" },
      { id: "ProcessedIce", name: "Processed Ice", category: "resources", source: "Resources" },
      { id: "GlacialIce", name: "Glacial Ice", category: "resources", source: "Resources" },
      { id: GAME_SAMPLE, name: "Game Tagged Thing", category: "weapons", source: "Weapons" }
    ]));
    const out = run(repo);
    if (out && typeof out.then === "function") return out.finally(() => rmSync(repo, { recursive: true, force: true }));
    rmSync(repo, { recursive: true, force: true });
    return out;
  } catch (error) {
    rmSync(repo, { recursive: true, force: true });
    throw error;
  }
}

function writeOverridesFile(repo, state) {
  mkdirSync(join(repo, "runtime/generated/market-bot"), { recursive: true });
  writeFileSync(join(repo, "runtime/generated/market-bot/items.json"), JSON.stringify(state));
}

const planRow = (templateId) => ({ templateId, displayName: templateId, price: 10, listings: 1, stackSize: 1, categoryMask: 0, categoryDepth: 0, qualityLevel: 0, kind: "commodity" });
const addedItem = (name) => ({ name, price: 5, listings: 1, stackSize: 1, categoryMask: 0, categoryDepth: 0, qualityLevel: 1, kind: "commodity", enabled: true, durabilityCur: 100, durabilityMax: 100 });

// ---- The Console's own additions: built in, fail closed ----

test("the Console additions are Processed Ice and Solari, and not Glacial Ice", () => {
  assert.deepEqual([...(overrides.CONSOLE_EXCHANGE_ADDITION_IDS || [])].sort(), ["ProcessedIce", "SolarisCoin"]);
});

test("Processed Ice is always unsafe, with or without a plan or an exclusions file, and Glacial Ice never is", () => {
  for (const options of [{}, { plan: false }, { exclusions: false }, { plan: false, exclusions: false }]) {
    withRepo((repo) => {
      const ids = readUnsafeTemplateIds(repo);
      for (const id of ["ProcessedIce", "SolarisCoin"]) assert.ok(ids.includes(id), `${id} ${JSON.stringify(options)}`);
      assert.equal(ids.includes("GlacialIce"), false, `GlacialIce is a farmed resource ${JSON.stringify(options)}`);
    }, options);
  }
});

// ---- The game's list and the file ----

test("the generated file is read at run time: its game ids and any Console addition in it are unsafe", () => {
  withRepo((repo) => {
    const ids = readUnsafeTemplateIds(repo);
    assert.ok(ids.includes(GAME_SAMPLE), "a game-tagged item is unsafe");
    writeFileSync(join(repo, EXCLUSIONS), JSON.stringify({ consoleAdditions: [{ id: "FutureCurrency", reason: "Console addition: x" }], game: ["AnotherTagged"] }));
    const next = readUnsafeTemplateIds(repo);
    assert.ok(next.includes("FutureCurrency") && next.includes("AnotherTagged"), "an edit to the file takes effect");
    assert.equal(next.includes(GAME_SAMPLE), false);
  });
});

test("a damaged exclusions file cannot remove the built-in additions", () => {
  withRepo((repo) => {
    writeFileSync(join(repo, EXCLUSIONS), "{ not json");
    const ids = readUnsafeTemplateIds(repo);
    for (const id of ["ProcessedIce", "SolarisCoin"]) assert.ok(ids.includes(id), id);
  });
});

// ---- Every Exchange path ----

test("the new-item editor refuses Processed Ice and a game-tagged item with a clear message, and still accepts Glacial Ice and ordinary items", () => {
  withRepo((repo) => {
    assert.throws(() => saveMarketItemOverrides(repo, { newItems: { ProcessedIce: { price: 10, listings: 1 } } }), /currency.*never sells/i);
    assert.throws(() => saveMarketItemOverrides(repo, { newItems: { [GAME_SAMPLE]: { price: 10, listings: 1 } } }), /game keeps off the Exchange/i);
    assert.throws(() => saveMarketItemOverrides(repo, { overrides: { ProcessedIce: { 0: { price: 10 } } } }), /cannot be edited/i);
    assert.deepEqual(readMarketItemOverrides(repo), { overrides: {}, newItems: {} }, "nothing was written");
    const saved = saveMarketItemOverrides(repo, { newItems: { GoodWeapon: { price: 250, listings: 1 }, GlacialIce: { price: 30, listings: 2 } } });
    assert.ok(saved.newItems.GoodWeapon && saved.newItems.GlacialIce, "ordinary items and Glacial Ice still save");
  });
});

test("the market item picker hides Processed Ice and game-tagged items but lists Glacial Ice", () => {
  withRepo((repo) => {
    const ids = listBotItemCatalogPickerItems(repo, {}).map((row) => row.itemId).sort();
    assert.deepEqual(ids, ["GlacialIce", "GoodWeapon"]);
  });
});

const need = (name) => { assert.equal(typeof overrides[name], "function", `${name} is exported`); return overrides[name]; };

test("a CSV with a Processed Ice or game-tagged row imports without that row and says which rows it left out; a Glacial Ice row stays", () => {
  withRepo((repo) => {
    const csv = `template_id,quality_level,price\nExisting1,0,10\nProcessedIce,0,5\n${GAME_SAMPLE},0,5\nGlacialIce,0,5\n`;
    const result = importMarketSeedPlanFromCsv({ repoRoot: repo }, { csvText: csv, name: "Plan", fileName: "plan.csv" });
    assert.equal(result.rows, 2, "Existing1 and Glacial Ice are kept");
    const warning = (result.warnings || []).join(" ");
    assert.match(warning, /ProcessedIce/);
    assert.match(warning, new RegExp(GAME_SAMPLE));
    assert.doesNotMatch(warning, /GlacialIce|Existing1/);
  });
});

test("a CSV exported on the previous release, which still holds the two game-excluded rows the shipped plan seeded, still imports", () => {
  const csv = "template_id,quality_level,price\nExisting1,0,10\nMinotaur_Sword,0,500000\nCine_Minotaur_Sword,0,500000\n";
  const dropped = [];
  const rows = csvToPlanRows(csv, { rows: [] }, need("readPlanUnsafeTemplateIds")(REAL_ROOT), { excludedIds: need("readExchangeExclusionIds")(REAL_ROOT), dropped });
  assert.deepEqual(rows.map((row) => row.template_id), ["Existing1"]);
  assert.deepEqual([...dropped].sort(), ["Cine_Minotaur_Sword", "Minotaur_Sword"]);
});

test("a CSV row for an id in the plan's own unsafe list is still refused outright", () => {
  withRepo((repo) => {
    writeFileSync(join(repo, "runtime/data/market-seed-plan.json"), JSON.stringify({ price_multiplier: 1, rows: [{ template_id: "Existing1", price: 10, quality_level: 0 }], unsafe_template_ids: ["NpcOnlyGun"] }));
    assert.throws(() => importMarketSeedPlanFromCsv({ repoRoot: repo }, { csvText: "template_id,price\nNpcOnlyGun,5\n", name: "Plan", fileName: "plan.csv" }), /unsafe template id.*NpcOnlyGun/);
  });
});

test("seed and buyback merges drop Processed Ice from plan rows and added items even with no unsafe list passed, and keep Glacial Ice", () => {
  const plan = { sourceMultiplier: 1, rows: [planRow("Existing1"), planRow("ProcessedIce"), planRow("GlacialIce")] };
  const state = { overrides: {}, newItems: { ProcessedIce: addedItem("Processed Ice"), Fine: addedItem("Fine") } };
  for (const merge of [mergeMarketSeedPlanWithOverrides, mergeBuybackSeedPlanWithOverrides]) {
    assert.deepEqual(merge(plan, state, []).rows.map((r) => r.templateId).sort(), ["Existing1", "Fine", "GlacialIce"], merge.name);
  }
});

test("a hand-edited overrides file and plan holding Processed Ice and a game-tagged item still seed and buy back without them", () => {
  withRepo((repo) => {
    writeFileSync(join(repo, "runtime/data/market-seed-plan.json"), JSON.stringify({
      price_multiplier: 1,
      rows: [{ template_id: "Existing1", price: 10, quality_level: 0 }, { template_id: "ProcessedIce", price: 3, quality_level: 0 }, { template_id: GAME_SAMPLE, price: 3, quality_level: 0 }],
      unsafe_template_ids: []
    }));
    writeOverridesFile(repo, {
      overrides: { ProcessedIce: { 0: { price: 50 } } },
      newItems: { [GAME_SAMPLE]: addedItem("Game Tagged"), GlacialIce: addedItem("Glacial Ice") }
    });
    const config = { repoRoot: repo };
    const excluded = readExcludedTemplateIds(config);
    for (const id of ["ProcessedIce", GAME_SAMPLE]) assert.ok(excluded.includes(id), `${id} is excluded from seed and buyback`);
    const plan = { sourceMultiplier: 1, rows: [planRow("Existing1"), planRow("ProcessedIce"), planRow(GAME_SAMPLE)] };
    const state = readMarketItemOverrides(repo);
    assert.deepEqual(mergeMarketSeedPlanWithOverrides(plan, state, excluded).rows.map((r) => r.templateId).sort(), ["Existing1", "GlacialIce"]);
    assert.deepEqual(mergeBuybackSeedPlanWithOverrides(plan, state, excluded).rows.map((r) => r.templateId).sort(), ["Existing1", "GlacialIce"]);
  });
});

test("an operator who already saved Processed Ice, Solari or a game-tagged item keeps a working Market Bot: nothing throws, other edits still save, the file is left as it was", () => {
  withRepo((repo) => {
    const saved = { overrides: { ProcessedIce: { 0: { price: 50 } }, SolarisCoin: { 0: { price: 1 } } }, newItems: { [GAME_SAMPLE]: addedItem("Game Tagged"), GoodWeapon: addedItem("Good Weapon") } };
    writeOverridesFile(repo, saved);
    assert.deepEqual(readMarketItemOverrides(repo), saved, "an existing file reads back unchanged");
    // A later, unrelated save still works and does not rewrite or reject the old entries.
    const after = saveMarketItemOverrides(repo, { newItems: { GlacialIce: { price: 30, listings: 1 } } });
    assert.ok(after.newItems.GlacialIce && after.newItems.GoodWeapon);
    assert.ok(after.overrides.ProcessedIce && after.newItems[GAME_SAMPLE], "old entries are not silently deleted from the file");
    // The seed and buyback plans leave them out without an error.
    const excluded = readExcludedTemplateIds({ repoRoot: repo });
    const plan = { sourceMultiplier: 1, rows: [planRow("Existing1"), planRow("ProcessedIce"), planRow("SolarisCoin")] };
    for (const merge of [mergeMarketSeedPlanWithOverrides, mergeBuybackSeedPlanWithOverrides]) {
      assert.deepEqual(merge(plan, readMarketItemOverrides(repo), excluded).rows.map((r) => r.templateId).sort(), ["Existing1", "GlacialIce", "GoodWeapon"], merge.name);
    }
  });
});

// ---- The real files: they agree, and the shipped plan no longer reaches the Exchange with an excluded item ----

const realFile = () => JSON.parse(readFileSync(join(REAL_ROOT, EXCLUSIONS), "utf8"));
const realCatalogIds = () => {
  const catalog = JSON.parse(readFileSync(join(REAL_ROOT, "runtime/data/admin-items.json"), "utf8"));
  return new Set((Array.isArray(catalog) ? catalog : (catalog.items || Object.values(catalog))).map((item) => item.id));
};

test("the real exclusions file is well formed: provenance, catalog ids only, Console additions labelled and separate", () => {
  const file = realFile();
  assert.match(file.provenance.gameBuild, /^\d+\.\d+\.\d+/);
  assert.deepEqual(file.provenance.gameTags, ["Items.ExcludeFromExchange", "Items.HideFromExchange"]);
  assert.equal(file.provenance.generator, "scripts/market-exchange-exclusions.mjs");
  assert.equal(file.provenance.gameCount, file.game.length);
  const catalog = realCatalogIds();
  assert.deepEqual(file.game.filter((id) => !catalog.has(id)), [], "every game id is a catalog id");
  assert.deepEqual(file.consoleAdditions.map((entry) => entry.id).filter((id) => !catalog.has(id)), [], "every Console addition is a catalog id");
  for (const entry of file.consoleAdditions) assert.match(entry.reason, /^Console addition: .{10,}/, entry.id);
  assert.deepEqual([...file.game].sort(), file.game, "sorted, so a regeneration diff is readable");
  assert.equal(new Set(file.game).size, file.game.length, "no duplicates");
});

test("the built-in Console additions and the file's consoleAdditions are the same set (they cannot drift)", () => {
  const inFile = realFile().consoleAdditions.map((entry) => entry.id).sort();
  assert.deepEqual([...(overrides.CONSOLE_EXCHANGE_ADDITION_IDS || [])].sort(), inFile);
});

test("Processed Ice is excluded and Glacial Ice is not, in the real list; a game-tagged item is", () => {
  const unsafe = new Set(readUnsafeTemplateIds(REAL_ROOT));
  assert.ok(unsafe.has("ProcessedIce"));
  assert.ok(unsafe.has("SolarisCoin"));
  assert.equal(unsafe.has("GlacialIce"), false);
  const file = realFile();
  assert.ok(file.game.length > 100 && file.game.every((id) => unsafe.has(id)), "every game-tagged catalog id is unsafe");
});

test("the market-seed-exclusions record agrees: its game-excluded items are in the generated game list", () => {
  const record = JSON.parse(readFileSync(join(REAL_ROOT, "runtime/data/market-seed-exclusions.json"), "utf8"));
  const game = new Set(realFile().game);
  assert.deepEqual(record.items["game-excluded"].filter((id) => !game.has(id)), []);
  // Glacial Ice stays out of the bot plan (a previous decision) but is not an Exchange-wide exclusion.
  assert.ok(record.items["ice-buyback-loop"].includes("GlacialIce"));
});

test("the shipped plan's own rows and unsafe list already agree with the exclusion list (the plan is right even without the list)", () => {
  const plan = JSON.parse(readFileSync(join(REAL_ROOT, "runtime/data/market-seed-plan.json"), "utf8"));
  const file = realFile();
  const excluded = new Set([...file.game, ...file.consoleAdditions.map((entry) => entry.id), ...(file.gameGrantIds || [])]);
  assert.deepEqual([...new Set(plan.rows.map((row) => row.template_id))].filter((id) => excluded.has(id)), [], "no shipped plan row is an excluded item");
  for (const id of ["Minotaur_Sword", "Cine_Minotaur_Sword"]) {
    assert.ok(plan.unsafe_template_ids.includes(id), `${id} is in the plan's own unsafe list`);
  }
});

// ---- Give is not an Exchange path and stays as it was ----

test("giving Processed Ice and Solari still works: the give catalog lists them and a give plan accepts them", () => {
  for (const [query, id] of [["Processed Ice", "ProcessedIce"], ["Solari", "SolarisCoin"]]) {
    assert.ok(listCatalogItems(REAL_ROOT, { q: query, limit: 3000 }).some((item) => item.id === id), `${id} is in the give catalog`);
    assert.equal(resolveCatalogItem(REAL_ROOT, { itemId: id }).itemId, id);
    for (const online of [true, false]) {
      const plan = planPlayerItemGrant({ repoRoot: REAL_ROOT, mockMode: false }, "7001", { itemId: id, quantity: 5 }, { online, actorId: 7001, actionId: "7001" });
      assert.equal(plan.payload.itemId, id);
      assert.equal(plan.payload.quantity, 5);
    }
  }
});

test("only Exchange code imports anything from marketItemOverrides.js: give, fill, add, remove, Storage and the admin catalog do not", () => {
  const files = readdirSync(SRC, { recursive: true }).filter((name) => String(name).endsWith(".js")).map((name) => String(name).replaceAll("\\", "/"));
  const importers = files.filter((name) => name !== "services/marketItemOverrides.js" && /from\s+["'][^"']*marketItemOverrides\.js["']/.test(readFileSync(join(SRC, name), "utf8"))).sort();
  // services/excludedListings.js is the exchange-sweep consumer (it asks for the set through the shared reader below).
  const allowed = ["addonJobs.js", "addonSeedJob.js", "server.js", "services/excludedListings.js", "services/exchangeMarket.js", "services/instantBuyback.js", "services/instantBuybackConfig.js", "services/marketSeedPlans.js"];
  // The list file is read in one place only; everything else goes through the reader.
  const readers = files.filter((name) => /market-exchange-exclusions\.json/.test(readFileSync(join(SRC, name), "utf8"))).sort();
  assert.deepEqual(readers, ["services/marketItemOverrides.js"], "only the rules module reads the list file");
  assert.deepEqual(importers.filter((name) => !allowed.includes(name)), [], "no other module imports the Exchange rules");
  assert.ok(importers.length > 0, "the Exchange modules do import it (the check is looking at the right place)");
  // Every export of the module is an Exchange rule: none may appear in give, catalog or storage modules by name either.
  const exportNames = [...readFileSync(join(SRC, "services/marketItemOverrides.js"), "utf8").matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((match) => match[1]);
  assert.ok(exportNames.includes("readUnsafeTemplateIds") && exportNames.includes("CONSOLE_EXCHANGE_ADDITION_IDS"));
  for (const name of ["giveItemsSet.js", "adminCatalog.js"]) {
    const text = readFileSync(join(SRC, name), "utf8");
    assert.deepEqual(exportNames.filter((exportName) => new RegExp(`\\b${exportName}\\b`).test(text)), [], name);
  }
});

test("one shared reader returns the full exclusion set: game list, grant ids and Console additions, with the last-good behaviour", () => {
  const list = need("listExchangeExcludedTemplateIds");
  withRepo((repo) => {
    writeFileSync(join(repo, EXCLUSIONS), JSON.stringify({ consoleAdditions: [{ id: "FutureCurrency", reason: "Console addition: x" }], game: [GAME_SAMPLE], gameGrantIds: ["GrantTaggedThing"] }));
    const ids = list(repo);
    for (const id of [GAME_SAMPLE, "GrantTaggedThing", "FutureCurrency", "ProcessedIce", "SolarisCoin"]) assert.ok(ids.includes(id), id);
    assert.equal(ids.includes("GlacialIce"), false);
    assert.equal(ids.includes("Existing1"), false, "the plan's own unsafe list is not part of the Exchange exclusion set");
    writeFileSync(join(repo, EXCLUSIONS), "{ truncated");
    const original = overrides.exchangeExclusionLog.warn;
    overrides.exchangeExclusionLog.warn = () => {};
    try {
      assert.ok(list(repo).includes(GAME_SAMPLE), "a damaged file keeps the last good set");
    } finally {
      overrides.exchangeExclusionLog.warn = original;
    }
  });
  assert.deepEqual(list(REAL_ROOT).filter((id) => realFile().game.includes(id)).length, realFile().game.length);
});

// ---- Review findings: previous-release exports, a damaged list, grant ids, clearing an old override ----

test("a damaged, half-written or wrong-shape exclusions file keeps the last good list, is reported, and is logged once per change", () => {
  const status = need("readExchangeExclusionStatus");
  const log = overrides.exchangeExclusionLog;
  assert.equal(typeof log?.warn, "function", "the log hook is exported");
  const original = log.warn;
  const messages = [];
  log.warn = (message) => messages.push(String(message));
  try {
    withRepo((repo) => {
      assert.ok(readUnsafeTemplateIds(repo).includes(GAME_SAMPLE));
      assert.equal(status(repo).state, "ok");
      assert.equal(messages.length, 0, "a good file logs nothing");
      const file = join(repo, EXCLUSIONS);
      writeFileSync(file, '{ "game": ["GameTaggedThing", "Half');
      for (let call = 0; call < 3; call += 1) assert.ok(readUnsafeTemplateIds(repo).includes(GAME_SAMPLE), "truncated file: last good list kept");
      assert.equal(status(repo).state, "degraded");
      assert.match(status(repo).problem, /./);
      assert.equal(status(repo).usingLastGood, true);
      assert.equal(messages.length, 1, "three reads of the same bad file log once");
      writeFileSync(file, JSON.stringify({ game: "GameTaggedThing" }));
      assert.ok(readUnsafeTemplateIds(repo).includes(GAME_SAMPLE), "wrong-shape file: last good list kept");
      assert.equal(status(repo).state, "degraded");
      writeFileSync(file, JSON.stringify({ game: [GAME_SAMPLE, 7] }));
      assert.ok(readUnsafeTemplateIds(repo).includes(GAME_SAMPLE), "a list with a non-text id is wrong-shape too");
      assert.equal(status(repo).state, "degraded");
      for (const broken of [{ game: [] }, { game: ["Other"], provenance: { gameCount: 2 } }]) {
        writeFileSync(file, JSON.stringify(broken));
        assert.ok(readUnsafeTemplateIds(repo).includes(GAME_SAMPLE));
        assert.equal(status(repo).state, "degraded");
      }
      const before = messages.length;
      writeFileSync(file, JSON.stringify({ consoleAdditions: [], game: [GAME_SAMPLE, "AnotherTagged"] }));
      assert.ok(readUnsafeTemplateIds(repo).includes("AnotherTagged"));
      assert.equal(status(repo).state, "ok");
      assert.equal(messages.length, before + 1, "recovery is logged once");
    });
    messages.length = 0;
    withRepo((repo) => {
      writeFileSync(join(repo, EXCLUSIONS), JSON.stringify({ game: "nope" }));
      const ids = readUnsafeTemplateIds(repo);
      assert.equal(ids.includes(GAME_SAMPLE), false);
      assert.ok(ids.includes("ProcessedIce"), "the built-in additions still apply");
      assert.equal(status(repo).state, "unavailable");
      assert.equal(messages.length, 1);
    });
    withRepo((repo) => {
      assert.equal(status(repo).state, "unavailable");
      assert.match(status(repo).problem, /missing|not found/i);
    }, { exclusions: false });
  } finally {
    log.warn = original;
  }
});

test("the market bot status reports the state of the exclusion list", async () => {
  const { marketBotStatus } = await import("../src/services/exchangeMarket.js");
  const db = { query: async () => ({ rows: [{ exists: true, to_regclass: "x" }] }) };
  return withRepo((repo) => {
    // Only the field is checked here; the db stub just has to let the status build.
    return marketBotStatus({ repoRoot: repo }, db).then((status) => {
      assert.equal(status.exchangeExclusions?.state, "ok");
      assert.equal(status.exchangeExclusions?.gameCount, 1);
    });
  });
});

test("grant ids the game tags are honoured at run time as well as the catalog ids they matched", () => {
  withRepo((repo) => {
    writeFileSync(join(repo, EXCLUSIONS), JSON.stringify({ consoleAdditions: [], game: [GAME_SAMPLE], gameGrantIds: ["GrantTaggedThing"] }));
    assert.ok(readUnsafeTemplateIds(repo).includes("GrantTaggedThing"));
  });
  const file = realFile();
  assert.ok(Array.isArray(file.gameGrantIds) && file.gameGrantIds.length > 0, "the real file records the grant ids");
  const catalog = JSON.parse(readFileSync(join(REAL_ROOT, "runtime/data/admin-items.json"), "utf8"));
  const items = Array.isArray(catalog) ? catalog : (catalog.items || Object.values(catalog));
  const unmatched = items.filter((item) => item.grantId && file.gameGrantIds.includes(item.grantId) && !file.game.includes(item.id)).map((item) => item.id);
  assert.deepEqual(unmatched, [], "every catalog item reached through a tagged grant id is in the game list");
  const mechanic = items.find((item) => item.grantId === "MTX_Neut_DesertMechanicSet_02_Patent");
  assert.ok(mechanic && file.game.includes(mechanic.id) && file.gameGrantIds.includes("MTX_Neut_DesertMechanicSet_02_Patent"));
});

test("an old override for an excluded item can be cleared, but not set again", () => {
  withRepo((repo) => {
    writeOverridesFile(repo, { overrides: { ProcessedIce: { 0: { price: 50 }, 1: { price: 60 } }, [GAME_SAMPLE]: { 0: { price: 5 } } }, newItems: { [GAME_SAMPLE]: addedItem("Game Tagged") } });
    const cleared = saveMarketItemOverrides(repo, { overrides: { ProcessedIce: { 0: {} }, [GAME_SAMPLE]: { 0: {} } }, removedNewItems: [GAME_SAMPLE] });
    assert.deepEqual(Object.keys(cleared.overrides), ["ProcessedIce"], "the emptied entries are gone");
    assert.deepEqual(Object.keys(cleared.overrides.ProcessedIce), ["1"], "only the cleared grade was removed");
    assert.deepEqual(cleared.newItems, {});
    assert.throws(() => saveMarketItemOverrides(repo, { overrides: { ProcessedIce: { 1: { price: 70 } } } }), /cannot be edited/i);
    assert.equal(readMarketItemOverrides(repo).overrides.ProcessedIce[1].price, 60, "a refused edit changed nothing");
  });
});

test("the Exchange matches mixed-case IDs and names excluded rows even when none remain", () => {
  withRepo((repo) => {
    const dropped = [];
    const csv = "template_id,quality_level,price\nPROCESSEDICE,0,10\nsolariscoin,0,1\nGlacialIce,0,5\n";
    const rows = csvToPlanRows(csv, { rows: [] }, [], { dropped });
    assert.equal(rows.length, 1);
    assert.deepEqual(dropped, ["PROCESSEDICE", "solariscoin"]);
    assert.throws(() => overrides.saveMarketItemOverrides(repo, { newItems: { processedice: { price: 10, listings: 1 } } }), /currency/i);
    assert.throws(() => importMarketSeedPlanFromCsv({ repoRoot: repo }, { csvText: csv.split("GlacialIce")[0] }), /PROCESSEDICE.*solariscoin/);
    const plan = { rows: [{ templateId: "sOLARIScOIN" }, { templateId: "GlacialIce" }] };
    const filtered = overrides.mergeMarketSeedPlanWithOverrides(plan, { overrides: {}, newItems: {} });
    assert.deepEqual(filtered.rows.map((r) => r.templateId), ["GlacialIce"]);
  });
});
