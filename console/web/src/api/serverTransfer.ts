import { api, post } from "./client";

// Server Transfer Import: players and bases from another Dune server database
// (typically a CubeCoders AMP instance). See docs/console/server-transfer.md.

export type TransferSource = {
  host: string;
  port: number;
  database: string;
  user: string;
  password?: string;
};

// AMP on another host: reached through an SSH tunnel the console opens for
// the request. The key is sent with the request only and never stored.
export type TransferSsh = {
  host: string;
  port: number;
  user: string;
  // One of the two: a private key (OpenSSH/PEM, no passphrase) or a password.
  privateKey?: string;
  password?: string;
  instance?: string;
};

export type TransferConnection =
  | { mode: "direct"; host: string; databasePort: number }
  | { mode: "ssh"; sshHost: string; sshUser: string; ampInstance: string | null; databasePort: number };

// Separate health of both databases, reported with every analysis and with a
// "databases_unavailable" refusal.
export type TransferDatabaseState = { state: "ok" | "down" | "unreachable" | "ssh_failed" | "amp_instance" | "error"; detail?: string };
export type TransferDatabases = { target: TransferDatabaseState; source: TransferDatabaseState };

export type TransferPoint = { x: number; y: number; z: number };

export type TransferItem = {
  id: string;
  templateId: string;
  stackSize: string;
  quality: number;
  inventoryType: number;
  inventory: string;
};

export type TransferProgression = {
  xp: number;
  skillPoints: number;
  unspentSkillPoints: number;
  skillsLearned: number;
  intel: number;
  specializations: { track: string; xp: number; level: number }[];
  keystones: number;
  buildingSets: number;
};

// Everything a sync can copy, in the order the API reports it.
export const SYNC_CATEGORIES = [
  "items", "progression", "research", "recipes", "customizations", "journeys", "mapAreas", "lore",
  "dialogue", "tutorials", "factions", "specializations", "buildingSets", "currency", "lessons"
] as const;
export type SyncCategory = typeof SYNC_CATEGORIES[number];

export const SYNC_CATEGORY_LABELS: Record<SyncCategory, string> = {
  items: "Items",
  progression: "Skills, XP and Intel",
  research: "Research",
  recipes: "Recipes",
  customizations: "Customizations",
  journeys: "Journeys",
  mapAreas: "Discovered Map Areas",
  lore: "Lore",
  dialogue: "Dialogue",
  tutorials: "Tutorials",
  factions: "Faction, Reputation and Tags",
  specializations: "Specializations",
  buildingSets: "Building Sets",
  currency: "Solaris and Other Currencies",
  lessons: "Mnemonic Lessons"
};

export type SyncCount = { added: number; updated: number; kept: number };

// What was already transferred from this source server (transfer ledger).
export type PreviousTransfer = { at: string; mode?: "create" | "merge" | "sync"; sourceLastLogin?: string | null; categories?: SyncCategory[] };

export type TransferPlayer = {
  fls: string;
  characterName: string;
  controllerId: string;
  pawnId: string;
  online: boolean;
  lastLogin?: string | null;
  existing: { characterName: string; pawnId: string; controllerId: string; online: boolean; lastLogin?: string | null } | null;
  previousTransfer?: PreviousTransfer | null;
  transferredItems?: number;
  items?: TransferItem[];
  progression?: TransferProgression;
  // Players on both servers: what a sync of every category would change here.
  sync?: { changes: number; summary: Partial<Record<SyncCategory, SyncCount>>; sourceNewer: boolean };
};

export type TransferOverlap = { totemId: string; name: string; origin: "target" | "import"; distance: number; required: number };

export type TransferBase = {
  totemId: string;
  buildingId: string | null;
  name: string;
  map: string;
  partitionMap: string | null;
  dimensionIndex: number;
  location: TransferPoint;
  claimRadius: number;
  footprint: number;
  owner: { controllerId: string; fls: string | null; name: string } | null;
  pieces: number;
  placeables: number;
  overlaps: TransferOverlap[];
  suggested: (TransferPoint & { moved: number; offset: { x: number; y: number } }) | null;
  targetPartition: { partitionId: string; map: string; dimensionIndex: number } | null;
  ownerOnTarget: { characterName: string; pawnId: string } | null;
  exportable: boolean;
  previousTransfer?: { at: string; fls: string | null; targetRef: string | null } | null;
};

export type TransferAnalysis = {
  ok: true;
  compatibility: {
    compatible: boolean;
    source: { patchesChecksum: string; appliedPatches: number };
    target: { patchesChecksum: string; appliedPatches: number };
  };
  summary: {
    players: number;
    existingPlayers: number;
    newPlayers: number;
    previouslyTransferredPlayers?: number;
    bases: number;
    overlappingBases: number;
    previouslyTransferredBases?: number;
  };
  players: TransferPlayer[];
  bases: TransferBase[];
  connection?: TransferConnection;
  databases?: TransferDatabases;
};

export type PlayerPlan = {
  fls: string;
  mode: "skip" | "create" | "merge" | "sync";
  merge: { itemIds: string[]; progression: boolean; specializations: boolean; buildingSets: boolean };
  sync: { categories: SyncCategory[] };
};

// repeat: a base that was already transferred is copied a second time.
export type BasePlan = { totemId: string; owner: "player" | "unassigned"; placement: "world" | "backup"; repeat?: boolean };

export type TransferPlan = { dryRun: boolean; players: PlayerPlan[]; bases: BasePlan[] };

export type TransferReport = {
  ok: true;
  dryRun: boolean;
  backupCreated?: boolean;
  mock?: boolean;
  players: {
    fls: string;
    action: "created" | "merged" | "synced";
    characterName?: string;
    sourceNewer?: boolean;
    sync?: { changes: number; summary: Partial<Record<SyncCategory, SyncCount>>; notes: string[] };
    supplement?: { summary: Partial<Record<SyncCategory, SyncCount>>; notes: string[] };
    items?: { transferred: { templateId: string; stackSize: string; inventory: string }[]; skipped: { templateId?: string; reason: string }[] };
    progression?: { skills: boolean; intel: boolean };
    specializations?: { tracks: number; keystones: number };
    buildingSets?: { sourceSets?: number; skipped?: boolean };
  }[];
  bases: {
    totemId: string;
    name: string;
    owner: "player" | "unassigned";
    pieces: number;
    placement: "world" | "backup";
    backupId: number | null;
    position?: TransferPoint;
    moved?: number;
    warnings: string[];
  }[];
  warnings: string[];
};

export const serverTransferApi = {
  defaults: () => api<{ source: TransferSource }>("/api/backups/transfer/defaults"),
  analyze: (source: TransferSource, ssh: TransferSsh | null = null) =>
    post<TransferAnalysis>("/api/backups/transfer/analyze", { source, ssh }),
  apply: (source: TransferSource, plan: TransferPlan, ssh: TransferSsh | null = null, allowVersionMismatch = false) =>
    post<TransferReport>("/api/backups/transfer/apply", { source, plan, ssh, allowVersionMismatch })
};

// The proposal the UI starts from: new players are created, existing ones are
// synced (everything missing or older here); bases go to their owner when the
// owner is known, and into the world when the target has the map. Bases that
// were already transferred from this source are left out.
export function defaultBasePlan(base: TransferBase): BasePlan {
  return {
    totemId: base.totemId,
    owner: base.owner?.fls ? "player" : "unassigned",
    placement: base.targetPartition && base.suggested ? "world" : "backup"
  };
}

export const DEFAULT_SOURCE: TransferSource = { host: "127.0.0.1", port: 15532, database: "dune", user: "postgres", password: "" };

export function defaultPlan(analysis: TransferAnalysis): TransferPlan {
  return {
    dryRun: true,
    players: analysis.players.map((p) => ({
      fls: p.fls,
      // The game exports only offline characters.
      // A sync compares saved progress, so an online source character is
      // merged by hand instead.
      mode: p.existing ? (p.online ? "merge" : "sync") : p.online ? "skip" : "create",
      merge: { itemIds: [], progression: false, specializations: false, buildingSets: false },
      sync: { categories: SYNC_CATEGORIES.filter((category) => category !== "items") }
    })),
    bases: analysis.bases.filter((b) => b.exportable && !b.previousTransfer).map(defaultBasePlan)
  };
}

// A base can go to its owner only if that owner ends up on this server. FLS ids
// arrive upper-cased from the API.
export function baseOwnerAvailable(base: TransferBase, plan: TransferPlan, players: TransferPlayer[]) {
  const fls = base.owner?.fls;
  const player = fls ? players.find((p) => p.fls === fls) : undefined;
  if (!player) return false;
  return Boolean(player.existing) || plan.players.find((p) => p.fls === fls)?.mode === "create";
}

export function metres(units: number) {
  return Math.round(units / 100);
}
