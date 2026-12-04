// Synthetic, seeded Player Portal snapshots for the size-guard tests. Nothing here
// comes from a real server: only the section sizes mirror a measured 921 KB
// snapshot (journeys ~380 KB, storage ~256 KB, unlocks ~194 KB, vehicles ~48 KB).
export function sizeOf(value) {
  return Buffer.byteLength(JSON.stringify(value));
}

function pad(length, seed) {
  const unit = `${seed}.`;
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
}

function rows(count, make) {
  return Array.from({ length: count }, (_, index) => make(index));
}

export function hashFor(letter) {
  return String(letter).repeat(64);
}

export function makeSnapshot({
  hash = hashFor("a"),
  skills = 100,
  research = 150,
  schematics = 150,
  missingResearch = 100,
  missingSchematics = 100,
  blueprints = 20,
  journeysCompleted = 100,
  journeysCurrent = 5,
  journeysRemaining = 40,
  storageRows = 100,
  storageTotal = storageRows,
  vehicles = 4,
  vehicleBytes = 1000,
  withMarket = false
} = {}) {
  const unlock = (prefix, width) => (index) => ({ id: `${prefix}.${index}`, name: `${prefix} ${index}`, note: pad(width, `${prefix}${index}`) });
  return {
    accountHash: hash,
    found: true,
    data: {
      overview: { characterName: "Test Character", level: 12 },
      wallet: { solari: 1000 },
      specializations: { skills: rows(skills, unlock("Spec", 40)) },
      unlocks: {
        skills: rows(skills, unlock("Skill", 40)),
        research: rows(research, unlock("Research", 50)),
        schematics: rows(schematics, unlock("Schematic", 50)),
        missingResearch: rows(missingResearch, unlock("MissingResearch", 50)),
        missingSchematics: rows(missingSchematics, unlock("MissingSchematic", 50)),
        blueprints: rows(blueprints, unlock("Blueprint", 60))
      },
      journeys: {
        completed: rows(journeysCompleted, (index) => ({ tag: `Journey.Done.${index}`, name: `Journey ${index}`, state: "completed", detail: pad(220, `d${index}`) })),
        current: rows(journeysCurrent, (index) => ({ tag: `Journey.Now.${index}`, name: `Active ${index}`, state: "active", detail: pad(220, `c${index}`) })),
        remaining: rows(journeysRemaining, (index) => ({ tag: `Journey.Todo.${index}`, name: `Todo ${index}` }))
      },
      vehicles: rows(vehicles, (index) => ({ id: `veh-${index}`, name: `Vehicle ${index}`, detail: pad(vehicleBytes, `v${index}`) })),
      bases: [{ id: "base-1", name: "Base One" }],
      storage: {
        truncated: false,
        totalItemRows: storageTotal,
        totalContainers: 12,
        totalQuantity: storageTotal * 3,
        omittedItemRows: 0,
        omittedContainers: 0,
        containers: rows(12, (index) => ({ id: `box-${index}`, name: `Box ${index}`, itemTypes: ["Item.0", "Item.1"] })),
        items: rows(storageRows, (index) => ({ itemType: `Item.${index}`, name: `Item ${index}`, quantity: index + 1, containerId: index % 12, note: pad(60, `s${index}`) }))
      },
      guild: null,
      landsraad: { house: "Test" },
      serverInfo: { title: "Test Sietch" },
      carePackages: { enabled: false },
      exchangeOverview: { available: false }
    }
  };
}

// About 921 KB, the shape of the real snapshot that the hosted portal discarded.
export function makeProdShapedSnapshot(hash = hashFor("b")) {
  return makeSnapshot({
    hash,
    skills: 150,
    research: 280,
    schematics: 280,
    missingResearch: 500,
    missingSchematics: 500,
    blueprints: 100,
    journeysCompleted: 1250,
    journeysCurrent: 20,
    journeysRemaining: 200,
    storageRows: 1800,
    storageTotal: 3400,
    vehicles: 48,
    vehicleBytes: 1000
  });
}

export function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
