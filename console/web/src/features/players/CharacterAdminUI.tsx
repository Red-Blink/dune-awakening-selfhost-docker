import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ArrowLeft, Brain, Building2, Car, ChevronDown, ChevronUp, Hammer, House, Map as MapIcon, Microscope, Minus, Palette, Plus, ScrollText, ShieldCheck, Star, UserRound } from "lucide-react";
import { adminApi } from "../../api/admin";
import { WelcomeBackRecovery } from "./WelcomeBackRecovery";
import { playersApi, type CharacterRecoveryInspection } from "../../api/players";
import { voiceBlocksApi, type VoiceBlockMinutes, type VoiceBlockResult } from "../../api/voiceRelay";
import type { Task } from "../../api/setup";
import { activateWithKeyboard, compareTableValues, DataTable, useResizableColumns, useSortableRows, useSortState } from "../../components/common/DataTable";
import { InfoTooltip } from "../../components/common/DisplayPrimitives";
import { InlineActionResult } from "../../components/common/InlineActionResult";
import { AugmentDropdown } from "../../components/common/AugmentDropdown";
import { ItemCatalogSelector, ItemGradeSelect, PackageItemPreview, catalogItemId, catalogItemIsSchematic, catalogItemMinimumGrade, catalogItemName, grantItemDurability, itemGrade, normalizeItemGrade, type CatalogItem } from "../../components/common/ItemCatalog";
import { confirmLargeQuantities, parseGiveQuantity } from "../../components/common/itemGiveRules";
import { useItemGiveForm } from "../../components/common/useItemGiveForm";
import { firstDefined, formatCell } from "../../lib/display";
import { augmentLimitForItem, augmentUnavailableReason, filterAugmentsForItem, formatAugmentOptions } from "../../lib/augmentEligibility";
import { PlayerCategoryIconRail, RESEARCH_TAB_ICON_KEY, type PlayerCategoryRailOption } from "./PlayerCategoryIconRail";
import { RowNameWithPicture } from "./RowNameWithPicture";
import { itemPictureUrl, researchRowPicture } from "./researchRowPictures";
import { ResearchCardResult, ResearchTabCardsView, type ResearchCardFocusRequest, type ResearchCardResultState } from "./ResearchTabCardsView";
import { buildResearchCards, groupFailedMessage, groupConfirmMessage, groupResultLines, isResearchTabValue, researchTabValue, type ResearchCard, type ResearchGroupResult, type ResearchTabEntry, type ResearchTabInfo } from "./researchTabCards";
import { PlayerDetailTab } from "./PlayerDetailTab";
import { CombatPanel } from "./CombatPanel";
import { PlayerFactionAssignment } from "./PlayerFactionAssignment";
import { PlayerSummary } from "./PlayerSummary";
import { PlayerVehiclesTab } from "./PlayerVehiclesTab";
import { SpecializationTab } from "./SpecializationTab";
import { journeyActionsAvailable } from "./journeySafety";
import { adminTaskFailureDetail, friendlyCraftingSource, friendlyInlineError, friendlyVehicleName, friendlyVehicleTemplateName as vehicleTemplateLabel, parseSkillModuleRows, parseVehicleCatalog, playerAdmin_bulkItemFailure, playerAdmin_friendlyFailure, playerAdmin_taskFailureMessage, playerAssignedFaction, splitInventoryByGroup, titleCaseWords, vehicleSpawnDistanceLabel, vehicleSpawnOffsetUnits } from "./playerAdminUtils";
import { BlueprintsPanel } from "../blueprints/BlueprintsPanel";
import { BaseBackupsView } from "../bases/BaseBackupsView";
import { BuildingUnlocksTab } from "./BuildingUnlocksTab";
import { CustomizationsTab } from "./CustomizationsTab";
import { PlayerTeleportControls } from "./PlayerTeleportControls";
import { SkillPicture } from "./SkillPicture";
import { schoolPicturePath, skillPicturePath } from "./skillPictures";
import { VoiceBlockDialog } from "./VoiceBlockDialog";
import type { RestartGate } from "../server/restartQueueGuard";

const PlayerBasesPanel = lazy(() => import("../bases/BasesPanel").then((module) => ({ default: module.BasesPanel })));

type CraftingRecipeRow = { recipeId: string; itemId: string; displayName: string; category: string; source: string; qualityLevel: number; unlocked: boolean };
type ResearchItemRow = { itemKey: string; displayName: string; category: string; productGroup: string; tab?: string; stackOf?: string; type: string; unlockedState: string; unlocked: boolean; isNew: boolean; recipeId: string; recipeUnlocked: boolean; unlockKind: string; unlockId: string; unlockMaterialized: boolean; researchPurchased: boolean; locked?: boolean; actionable: boolean; needsUnlockRepair: boolean };
type SkillModuleCatalogRow = { skillModule: string; category: string; id: string; maxLevel: number };
type LearnedSkillModuleRow = { module_id?: unknown; moduleId?: unknown; id?: unknown; level?: unknown; rank?: unknown; skill_points_spent?: unknown; skillPointsSpent?: unknown };
type SkillCard = { name: string; type: string; rank: string };
export const PLAYER_ADMIN_SKILL_TREES: Record<string, { tree: string; cards: SkillCard[] }[]> = {
  Trooper: [
    { tree: "Gunnery", cards: [{ name: "Energy Capsule", type: "Ability", rank: "1" }, { name: "Heavy Weapon Damage", type: "Passive", rank: "3" }, { name: "Gunsmith", type: "Passive", rank: "3" }, { name: "Heavy Weapon Agility", type: "Technique", rank: "3" }, { name: "Scattergun Damage", type: "Passive", rank: "3" }, { name: "Field Maintenance", type: "Passive", rank: "3" }, { name: "Disruptor Damage", type: "Passive", rank: "3" }, { name: "Center of Mass", type: "Technique", rank: "3" }, { name: "Ranged Damage", type: "Passive", rank: "3" }] },
    { tree: "Suspensor Training", cards: [{ name: "Suspensor Blast", type: "Ability", rank: "1" }, { name: "Death from Above", type: "Technique", rank: "3" }, { name: "Collapse Grenade", type: "Ability", rank: "1" }, { name: "Suspensor Efficiency", type: "Passive", rank: "3" }, { name: "Suspensor Dash", type: "Technique", rank: "1" }, { name: "Gravity Field", type: "Ability", rank: "1" }, { name: "Anti-gravity Field", type: "Ability", rank: "1" }] },
    { tree: "Tactical Tech", cards: [{ name: "Reflexive Reload", type: "Passive", rank: "1" }, { name: "Assault Seeker", type: "Ability", rank: "3" }, { name: "Attractor Field", type: "Ability", rank: "1" }, { name: "Explosive Grenade", type: "Ability", rank: "3" }, { name: "Battle Hardened", type: "Technique", rank: "3" }, { name: "Shigawire Claw", type: "Ability", rank: "3" }] }
  ],
  Mentat: [
    { tree: "Mental Calculus", cards: [{ name: "Shield Overcharge", type: "Passive", rank: "1" }, { name: "Exploit Weakness", type: "Technique", rank: "1" }, { name: "Rifle Damage", type: "Passive", rank: "3" }, { name: "Tailoring", type: "Passive", rank: "3" }, { name: "Marksman", type: "Technique", rank: "3" }, { name: "Pistol Damage", type: "Passive", rank: "3" }, { name: "Garment Keeper", type: "Passive", rank: "3" }, { name: "Ranged Damage", type: "Passive", rank: "3" }, { name: "The Sentinel", type: "Ability", rank: "3" }] },
    { tree: "Assassination", cards: [{ name: "Hunter-Seeker", type: "Ability", rank: "1" }, { name: "Poison Tooth", type: "Technique", rank: "3" }, { name: "Stunner", type: "Ability", rank: "3" }, { name: "Assassin's Shot", type: "Passive", rank: "3" }, { name: "Poison Mine", type: "Ability", rank: "3" }, { name: "Headshot Damage", type: "Passive", rank: "3" }, { name: "Poison Capsule", type: "Ability", rank: "3" }] },
    { tree: "Tactician", cards: [{ name: "Source of Power", type: "Ability", rank: "1" }, { name: "Anti-gravity Mine", type: "Ability", rank: "1" }, { name: "Iron Will", type: "Technique", rank: "1" }, { name: "Gravity Mine", type: "Ability", rank: "1" }, { name: "Solido Decoy", type: "Ability", rank: "1" }, { name: "Shield Wall", type: "Ability", rank: "3" }] }
  ],
  Planetologist: [
    { tree: "Scientist", cards: [{ name: "Conservation of Energy", type: "Technique", rank: "3" }, { name: "Compaction", type: "Passive", rank: "3" }, { name: "Overcharge", type: "Passive", rank: "3" }, { name: "Deep Analysis", type: "Passive", rank: "3" }, { name: "Dew Gathering", type: "Passive", rank: "3" }, { name: "Rerouting", type: "Passive", rank: "3" }, { name: "Cutteray Mining", type: "Passive", rank: "3" }] },
    { tree: "Explorer", cards: [{ name: "Spice Surveyor", type: "Passive", rank: "1" }, { name: "Scanner Mastery", type: "Passive", rank: "3" }, { name: "Stillsuit Seals", type: "Passive", rank: "3" }, { name: "Cartographer", type: "Passive", rank: "1" }, { name: "Mountaineer", type: "Passive", rank: "3" }, { name: "Suspensor Pad", type: "Ability", rank: "1" }] },
    { tree: "Mechanic", cards: [{ name: "Heat Management", type: "Passive", rank: "1" }, { name: "Fuel Efficient Pilot", type: "Passive", rank: "3" }, { name: "Sandcrawler Yield", type: "Passive", rank: "3" }, { name: "Vehicle Scanning", type: "Passive", rank: "3" }, { name: "Fuel Efficient Driver", type: "Passive", rank: "3" }, { name: "Vehicle Mining", type: "Passive", rank: "3" }, { name: "Vehicle Repair", type: "Passive", rank: "3" }] }
  ],
  "Bene Gesserit": [
    { tree: "Weirding Way", cards: [{ name: "Bindu Dodge", type: "Passive", rank: "1" }, { name: "Prana-Bindu Strikes", type: "Ability", rank: "1" }, { name: "Weirding Step", type: "Ability", rank: "3" }, { name: "Short Blade Damage", type: "Passive", rank: "3" }, { name: "Manipulate Instability", type: "Technique", rank: "3" }, { name: "Blade Damage", type: "Passive", rank: "3" }, { name: "Bindu Sprint", type: "Ability", rank: "3" }] },
    { tree: "The Voice", cards: [{ name: "Screech", type: "Passive", rank: "1" }, { name: "Rapid Register", type: "Technique", rank: "1" }, { name: "Stop", type: "Ability", rank: "3" }, { name: "Ignore", type: "Ability", rank: "1" }, { name: "Voice Training", type: "Passive", rank: "3" }, { name: "Compel", type: "Ability", rank: "3" }] },
    { tree: "Body Control", cards: [{ name: "Litany Against Fear", type: "Ability", rank: "3" }, { name: "Prana-Bindu Stability", type: "Technique", rank: "3" }, { name: "Metabolize Poison", type: "Technique", rank: "1" }, { name: "Vitality", type: "Passive", rank: "3" }, { name: "Self-Healing", type: "Passive", rank: "3" }, { name: "Poison Tolerance", type: "Passive", rank: "3" }, { name: "Trauma Recovery", type: "Technique", rank: "3" }, { name: "Sun Tolerance", type: "Passive", rank: "3" }, { name: "Recovery", type: "Passive", rank: "3" }] }
  ],
  Swordmaster: [
    { tree: "The Blade", cards: [{ name: "Precise Parry", type: "Passive", rank: "3" }, { name: "Eye of the Storm", type: "Ability", rank: "3" }, { name: "Foil", type: "Ability", rank: "1" }, { name: "Long Blade Damage", type: "Passive", rank: "3" }, { name: "Dance of Blades", type: "Technique", rank: "3" }, { name: "Retaliate", type: "Ability", rank: "1" }, { name: "Blade Damage", type: "Passive", rank: "3" }] },
    { tree: "The Will", cards: [{ name: "Thrive on Danger", type: "Technique", rank: "1" }, { name: "Solid Stance", type: "Passive", rank: "3" }, { name: "Confidence", type: "Passive", rank: "3" }, { name: "Bleed Tolerance", type: "Passive", rank: "3" }, { name: "Reckless Lunge", type: "Technique", rank: "3" }, { name: "Deflection", type: "Ability", rank: "3" }] },
    { tree: "The Way", cards: [{ name: "Prescient Strike", type: "Passive", rank: "1" }, { name: "General Conditioning", type: "Passive", rank: "3" }, { name: "Desert Conditioning", type: "Passive", rank: "3" }, { name: "Crippling Strike", type: "Ability", rank: "3" }, { name: "Disciplined Breathing", type: "Technique", rank: "3" }, { name: "Inspiration", type: "Ability", rank: "3" }, { name: "Field Medicine", type: "Passive", rank: "3" }, { name: "Optimized Hydration", type: "Passive", rank: "3" }, { name: "Knee Charge", type: "Ability", rank: "3" }] }
  ]
};

type StarterSkillPreset = { label: string; modules: { id: string; level: number }[] };
type QueuedGiveItem = { itemName?: string; itemId?: string; image?: string; category?: string; source?: string; stackSize?: number; takesGrade?: boolean; quantity: number; durability?: number; quality?: number; grade?: number; augments?: string[]; augmentQuality?: number };
type JourneyRow = { id: string; name: string; rawName: string; category: string; depth: number; parentId: string; dependency?: string; status: string; complete: boolean; readOnly?: boolean; revealed?: boolean; pendingReward?: boolean; tags?: number; state?: number | null };
type CurrencyOption = { id: number; label: string };

type ConfirmAction = (message: string, options?: { title?: string; confirmLabel?: string; cancelLabel?: string; warning?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;

function playerAdmin_itemUsesDatabaseGrant(item: { itemId?: string; id?: string; category?: string; source?: string; quality?: unknown; grade?: unknown; durability?: unknown; augments?: string[] }) {
  const id = String(item.itemId || item.id || "").trim();
  const category = String(item.category || "").toLowerCase();
  const source = String(item.source || "").toLowerCase();
  const schematic = category === "schematics" || source === "schematics" || /^schematic(pattern|_)/i.test(id) || /_schematic$/i.test(id) || /schematic$/i.test(id);
  if (schematic) return itemGrade(item) > 0;
  return itemGrade(item) > 0 ||
    Boolean(item.augments?.length) ||
    category.includes("augment") ||
    source.includes("augment") ||
    /^T\d+_Augment_/i.test(id);
}

function playerAdmin_augmentLimit(itemName: string, itemId = "", category = "", source = "") {
  return augmentLimitForItem({ name: itemName, itemId, category, source });
}

function playerAdmin_augmentGrade(value: unknown) {
  const grade = normalizeItemGrade(value);
  return Math.max(1, Math.min(5, grade || 1));
}

function playerAdmin_effectiveGrade(value: unknown, item?: { itemId?: string; id?: string; source?: string; category?: string; takesGrade?: boolean }) {
  if (item?.takesGrade === false) return 0;
  return Math.max(catalogItemMinimumGrade(item), normalizeItemGrade(value));
}

const PLAYER_ADMIN_TABS = [
  { label: "Character", icon: UserRound, group: "Character", description: "Give rewards and items, and look through the inventory.", needs: "mixed" as const },
  { label: "Combat", icon: ShieldCheck, group: "Activity", description: "PvP kills and deaths recorded for this character.", needs: "read" as const },
  { label: "Crafting", icon: Hammer, group: "Progression", description: "Unlock or check crafting schematics.", needs: "offline" as const },
  { label: "Research", icon: Microscope, group: "Progression", description: "Unlock research entries and the build recipes they add.", needs: "offline" as const },
  { label: "Building Sets", icon: Building2, group: "Possessions", description: "Deliver building set patents to the character.", needs: undefined },
  { label: "Customizations", icon: Palette, group: "Possessions", description: "Unlock cosmetic customizations directly.", needs: "mixed" as const },
  { label: "Skills", icon: Brain, group: "Progression", description: "Skill points and the skill trees of every school.", needs: "mixed" as const },
  { label: "Specialization", icon: Star, group: "Progression", description: "XP, levels and keystones of the five specialization tracks.", needs: "offline" as const },
  { label: "Journey", icon: MapIcon, group: "Progression", description: "Story, contracts, codex and tutorial progress.", needs: "offline" as const },
  { label: "Blueprints", icon: ScrollText, group: "Possessions", description: "Blueprints saved by this character.", needs: undefined },
  { label: "Bases", icon: House, group: "Possessions", description: "Bases this character owns or shares, and their backups.", needs: undefined },
  { label: "Vehicles", icon: Car, group: "Possessions", description: "Vehicles this character owns or shares.", needs: undefined },
  { label: "Admin", icon: ShieldCheck, group: "Admin", description: "Faction, repairs, movement and high-impact actions.", needs: "mixed" as const }
];
// The sidebar shows the sections in these groups, in this order.
const PLAYER_ADMIN_TAB_GROUPS = ["Character", "Progression", "Possessions", "Activity", "Admin"].map((group) => ({
  group,
  tabs: PLAYER_ADMIN_TABS.filter((tab) => tab.group === group)
}));

export function CharacterAdminUI({ detail, fallback, dbPlayerId, actionPlayerId, playerName, initialTab, onError, onRefresh, onClose, confirmAction, waitForTask, formatMutationResult, restartGate }: { detail: Record<string, unknown> | null; fallback: Record<string, unknown>; dbPlayerId: string; actionPlayerId: string; playerName: string; initialTab?: "Combat"; onError: (text: string) => void; onRefresh: () => void; onClose: () => void; confirmAction: ConfirmAction; waitForTask: (task: Task) => Promise<Task>; formatMutationResult: (result: unknown) => string; restartGate: RestartGate }) {
  const [playerAdmin_activeTab, playerAdmin_setActiveTab] = useState<string>(initialTab ?? "Character");
  const playerAdmin_activeSection = PLAYER_ADMIN_TABS.find((tab) => tab.label === playerAdmin_activeTab);
  const [playerAdmin_teleportFocusKey, playerAdmin_setTeleportFocusKey] = useState(0);
  const playerAdmin_teleportRef = useRef<HTMLDivElement>(null);
  // The summary above the sections is tall, so choosing a section in the
  // sidebar brings that section's top into view.
  const playerAdmin_sectionTopRef = useRef<HTMLDivElement>(null);
  function playerAdmin_openSection(label: string) {
    playerAdmin_setActiveTab(label);
    window.requestAnimationFrame(() => playerAdmin_sectionTopRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
  }
  // Phones collapse the sections behind one button, see .playerAdmin_sectionToggle.
  const [playerAdmin_sectionMenuOpen, playerAdmin_setSectionMenuOpen] = useState(false);
  const playerAdmin_sectionToggleRef = useRef<HTMLButtonElement>(null);
  function playerAdmin_closeSectionMenu() {
    if (!playerAdmin_sectionMenuOpen) return;
    playerAdmin_setSectionMenuOpen(false);
    // The focused section button is about to be hidden with the menu.
    playerAdmin_sectionToggleRef.current?.focus({ preventScroll: true });
  }
  const PlayerAdmin_activeSectionIcon = playerAdmin_activeSection?.icon;
  const playerAdmin_teleportScrollPending = useRef(false);
  useEffect(() => {
    if (!playerAdmin_teleportScrollPending.current || playerAdmin_activeTab !== "Admin") return undefined;
    const frame = window.requestAnimationFrame(() => {
      if (!playerAdmin_teleportRef.current) return;
      playerAdmin_teleportScrollPending.current = false;
      playerAdmin_teleportRef.current.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [playerAdmin_activeTab, playerAdmin_teleportFocusKey]);
  const [playerAdmin_openToggles, playerAdmin_setOpenToggles] = useState<Record<string, boolean>>({ quick_rewards: true });
  const [playerAdmin_inventoryData, playerAdmin_setInventoryData] = useState<Record<string, unknown> | null>(null);
  const [playerAdmin_inventoryFilter, playerAdmin_setInventoryFilter] = useState("");
  const [playerAdmin_inventoryGroup, playerAdmin_setInventoryGroup] = useState<"backpack" | "character" | "loadout" | "schematics">("backpack");
  const [playerAdmin_craftingCategory, playerAdmin_setCraftingCategory] = useState("Essentials");
  const [playerAdmin_craftingFilter, playerAdmin_setCraftingFilter] = useState("");
  const [playerAdmin_researchCategory, playerAdmin_setResearchCategory] = useState("");
  const [playerAdmin_productGroup, playerAdmin_setProductGroup] = useState("");
  const [playerAdmin_researchFilter, playerAdmin_setResearchFilter] = useState("");
  const [playerAdmin_skillSchool, playerAdmin_setSkillSchool] = useState("Trooper");
  const playerAdmin_xpForm = useItemGiveForm({ defaultQuantity: "1000", maxQuantity: Number.MAX_SAFE_INTEGER });
  const [playerAdmin_currencyType, playerAdmin_setCurrencyType] = useState("0");
  const playerAdmin_currencyForm = useItemGiveForm({ defaultQuantity: "100", maxQuantity: Number.MAX_SAFE_INTEGER });
  const playerAdmin_intelForm = useItemGiveForm({ defaultQuantity: "100", maxQuantity: Number.MAX_SAFE_INTEGER });
  const playerAdmin_iceForm = useItemGiveForm({ defaultQuantity: "100" });
  const playerAdmin_factionForm = useItemGiveForm({ defaultQuantity: "100", maxQuantity: Number.MAX_SAFE_INTEGER });
  const [playerAdmin_summaryRefreshKey, playerAdmin_setSummaryRefreshKey] = useState(0);
  // Allow another grant of the same item. Choosing a different item still loads its defaults.
  const playerAdmin_giveForm = useItemGiveForm({ resetOnSuccess: false });
  const { item: playerAdmin_selectedItem, quantity: playerAdmin_quantity, grade: playerAdmin_grade, setQuantity: playerAdmin_setQuantity, setGrade: playerAdmin_setGrade } = playerAdmin_giveForm;
  const [playerAdmin_itemName, playerAdmin_setItemName] = useState("");
  const [playerAdmin_itemId, playerAdmin_setItemId] = useState("");
  const [playerAdmin_augmentGradeValue, playerAdmin_setAugmentGradeValue] = useState("1");
  const [playerAdmin_multiList, playerAdmin_setMultiList] = useState<QueuedGiveItem[]>([]);
  const [playerAdmin_editedItem, playerAdmin_setEditedItem] = useState<QueuedGiveItem | null>(null);
  const [playerAdmin_itemEditDraft, playerAdmin_setItemEditDraft] = useState({ quantity: "1", grade: "0", augmentGrade: "1" });
  const [playerAdmin_selectedAugments, playerAdmin_setSelectedAugments] = useState<string[]>([]);
  const [playerAdmin_augmentCatalog, playerAdmin_setAugmentCatalog] = useState<{ id: string; name: string }[]>([]);
  const [playerAdmin_filteredAugments, playerAdmin_setFilteredAugments] = useState<{ id: string; name: string }[]>([]);
  const [playerAdmin_actionResult, playerAdmin_setActionResult] = useState<{ key: string; tone: "success" | "danger" | "neutral"; text: string; pending?: boolean } | null>(null);
  const [playerAdmin_busyActionKey, playerAdmin_setBusyActionKey] = useState("");
  const [playerAdmin_researchCardResult, playerAdmin_setResearchCardResult] = useState<ResearchCardResultState | null>(null);
  const [playerAdmin_researchFocus, playerAdmin_setResearchFocus] = useState<ResearchCardFocusRequest | null>(null);
  const [playerAdmin_characterLog, playerAdmin_setCharacterLog] = useState<Record<string, string>[]>([]);
  const [playerAdmin_adminLog, playerAdmin_setAdminLog] = useState<Record<string, string>[]>([]);
  useEffect(() => {
    if (import.meta.env.VITE_CONSOLE_PREVIEW !== "true") return;
    let active = true;
    void import("../../../preview/playerHistory").then(({ playerHistory }) => {
      if (active) { playerAdmin_setCharacterLog(playerHistory(playerName)); playerAdmin_setAdminLog(playerHistory(playerName).slice(-1)); }
    });
    return () => { active = false; };
  }, [playerName]);
  const [playerAdmin_craftingRows, playerAdmin_setCraftingRows] = useState<CraftingRecipeRow[]>([]);
  const [playerAdmin_craftingLoading, playerAdmin_setCraftingLoading] = useState(false);
  const [playerAdmin_craftingError, playerAdmin_setCraftingError] = useState("");
  const [playerAdmin_researchRows, playerAdmin_setResearchRows] = useState<ResearchItemRow[]>([]);
  const [playerAdmin_researchTabEntries, playerAdmin_setResearchTabEntries] = useState<ResearchTabEntry[]>([]);
  // The tab's name and the order of its sections, from the research listing (null until it has arrived, or when it names no tab).
  const [playerAdmin_researchTabInfo, playerAdmin_setResearchTabInfo] = useState<ResearchTabInfo | null>(null);
  const [playerAdmin_researchLoading, playerAdmin_setResearchLoading] = useState(false);
  const [playerAdmin_researchError, playerAdmin_setResearchError] = useState("");
  const [playerAdmin_skillPointsAmount, playerAdmin_setSkillPointsAmount] = useState("10");
  const [playerAdmin_skillCatalog, playerAdmin_setSkillCatalog] = useState<SkillModuleCatalogRow[]>([]);
  const [playerAdmin_skillCatalogLoading, playerAdmin_setSkillCatalogLoading] = useState(false);
  const [playerAdmin_skillCatalogError, playerAdmin_setSkillCatalogError] = useState("");
  const [playerAdmin_skillBaselineLoading, playerAdmin_setSkillBaselineLoading] = useState(false);
  const [playerAdmin_skillBaselineError, playerAdmin_setSkillBaselineError] = useState("");
  const [playerAdmin_skillBaseline, playerAdmin_setSkillBaseline] = useState<Record<string, number>>({});
  const [playerAdmin_skillChanges, playerAdmin_setSkillChanges] = useState<Record<string, number>>({});
  const [playerAdmin_journeyRows, playerAdmin_setJourneyRows] = useState<Record<string, JourneyRow[]>>({ story: [], contract: [], codex: [], tutorial: [] });
  const [playerAdmin_journeyLoading, playerAdmin_setJourneyLoading] = useState(false);
  const [playerAdmin_journeyError, playerAdmin_setJourneyError] = useState("");
  const [unverifiedJourneyBuild, setUnverifiedJourneyBuild] = useState<string>();
  const [playerAdmin_journeyFilter, playerAdmin_setJourneyFilter] = useState("");
  const [playerAdmin_journeyCategory, playerAdmin_setJourneyCategory] = useState("");
  const [playerAdmin_expandedJourney, playerAdmin_setExpandedJourney] = useState<Record<string, boolean>>({});
  const [playerAdmin_vehicleId, playerAdmin_setVehicleId] = useState("");
  const [playerAdmin_vehicleTemplate, playerAdmin_setVehicleTemplate] = useState("");
  const [playerAdmin_vehicleCatalog, playerAdmin_setVehicleCatalog] = useState<Record<string, string[]>>({});
  const friendlyVehicleTemplateName = (value: string) => vehicleTemplateLabel(value, playerAdmin_vehicleId);
  const [playerAdmin_vehicleDecayThreshold, playerAdmin_setVehicleDecayThreshold] = useState("50");
  const [playerAdmin_characterRecovery, playerAdmin_setCharacterRecovery] = useState<CharacterRecoveryInspection | null>(null);
  const [playerAdmin_characterRecoveryLoading, playerAdmin_setCharacterRecoveryLoading] = useState(false);
  const [playerAdmin_characterRecoveryError, playerAdmin_setCharacterRecoveryError] = useState("");
  const [playerAdmin_recoveryCandidateId, playerAdmin_setRecoveryCandidateId] = useState("");
  const playerAdmin_resultTimer = useRef<number | null>(null);
  const playerAdmin_cardResultTimer = useRef<number | null>(null);
  const playerAdmin_skillBaselineRequest = useRef(0);
  useEffect(() => {
    playerAdmin_setFilteredAugments(filterAugmentsForItem({
      itemId: playerAdmin_itemId,
      name: playerAdmin_itemName,
      category: playerAdmin_selectedItem?.category,
      source: playerAdmin_selectedItem?.source
    }, playerAdmin_augmentCatalog));
  }, [playerAdmin_itemName, playerAdmin_itemId, playerAdmin_selectedItem?.category, playerAdmin_selectedItem?.source, playerAdmin_augmentCatalog]);
  const playerAdmin_profile = (detail?.player && typeof detail.player === "object" ? detail.player : fallback) as Record<string, unknown>;
  const playerAdmin_capabilities = (detail?.capabilities && typeof detail.capabilities === "object" ? detail.capabilities : {}) as Record<string, unknown>;
  const playerAdmin_currencyOptions = (Array.isArray(detail?.currencyOptions) && detail.currencyOptions.length
    ? detail.currencyOptions
    : [{ id: 0, label: "Solari Credit" }, { id: 1, label: "Scrip" }]) as CurrencyOption[];
  const playerAdmin_selectedCurrency = playerAdmin_currencyOptions.find((option) => String(option.id) === playerAdmin_currencyType) || playerAdmin_currencyOptions[0];
  const playerAdmin_faction = playerAssignedFaction(playerAdmin_profile.faction, playerAdmin_profile.faction_assigned);
  const playerAdmin_craftingCategories = ["Essentials", "Water Discipline", "Combat", "Construction", "Exploration", "Vehicles"];
  const playerStatus = String(firstDefined(playerAdmin_profile.actual_online_status, playerAdmin_profile.online_status, fallback.actual_online_status, fallback.online_status) || "").toLowerCase();
  const playerAdmin_isOnline = playerStatus === "online";
  const repairOffline = playerStatus === "offline";
  const playerAdmin_isBanned = Boolean(firstDefined(playerAdmin_profile.is_banned, fallback.is_banned));
  // Both come from the server, and only for callers who may block voice.
  const playerAdmin_canVoiceBlock = playerAdmin_profile.can_voice_block === true;
  const playerAdmin_isVoiceBlocked = Boolean(playerAdmin_profile.voice_block);
  const [playerAdmin_voiceBlockOpen, playerAdmin_setVoiceBlockOpen] = useState(false);
  const playerAdmin_canRunLiveAction = Boolean(actionPlayerId) && playerAdmin_isOnline;
  // Say why no augment picker shows for a catalog garment or weapon, instead of hiding it silently.
  const playerAdmin_augmentUnavailable = playerAdmin_selectedItem ? augmentUnavailableReason({ itemId: playerAdmin_itemId, name: playerAdmin_itemName, category: playerAdmin_selectedItem.category, source: playerAdmin_selectedItem.source }) : "";
  const playerAdmin_allowedSelectedAugments = playerAdmin_selectedAugments.filter((augmentId) => playerAdmin_filteredAugments.some((augment) => augment.id === augmentId));
  const playerAdmin_selectedGrantItems = playerAdmin_multiList.length ? playerAdmin_multiList : playerAdmin_selectedItem ? [{
    itemName: playerAdmin_itemName,
    itemId: playerAdmin_itemId,
    image: playerAdmin_selectedItem.image,
    category: playerAdmin_selectedItem.category,
    source: playerAdmin_selectedItem.source,
    stackSize: playerAdmin_selectedItem.stackSize,
    takesGrade: playerAdmin_selectedItem.takesGrade,
    // An invalid quantity is shown as an error and blocks the give (see playerAdmin_quantityBlocksGive); it is never replaced by 1.
    quantity: playerAdmin_giveForm.quantityValue ?? 1,
    quality: playerAdmin_effectiveGrade(playerAdmin_grade, playerAdmin_selectedItem),
    augments: playerAdmin_allowedSelectedAugments.length > 0 ? [...playerAdmin_allowedSelectedAugments] : undefined,
    augmentQuality: playerAdmin_allowedSelectedAugments.length > 0 ? playerAdmin_augmentGrade(playerAdmin_augmentGradeValue) : undefined
  }] : [];
  const playerAdmin_hasGrantItems = playerAdmin_selectedGrantItems.length > 0;
  // Offline grants use the backpack even for ungraded resources. Physical
  // (rank zero) schematics still require the live game to verify delivery.
  const playerAdmin_allGrantItemsUseDb = playerAdmin_hasGrantItems && playerAdmin_selectedGrantItems.every(item =>
    playerAdmin_itemUsesDatabaseGrant(item) || (playerStatus === "offline" && !catalogItemIsSchematic(item))
  );
  const playerAdmin_quantityBlocksGive = !playerAdmin_multiList.length && Boolean(playerAdmin_selectedItem) && Boolean(playerAdmin_giveForm.quantityError);
  const playerAdmin_editQuantity = parseGiveQuantity(playerAdmin_itemEditDraft.quantity);
  const playerAdmin_canGiveSelectedItems = playerAdmin_hasGrantItems && !playerAdmin_quantityBlocksGive && (
    playerAdmin_canRunLiveAction ||
    (Boolean(dbPlayerId) && playerAdmin_allGrantItemsUseDb)
  );
  const playerAdmin_displayAugments = formatAugmentOptions(playerAdmin_filteredAugments, playerAdmin_augmentGradeValue);
  const playerAdmin_skillChangeCount = Object.keys(playerAdmin_skillChanges).length;
  const playerAdmin_toggle = (playerAdmin_key: string) => playerAdmin_setOpenToggles((playerAdmin_current) => ({ ...playerAdmin_current, [playerAdmin_key]: !playerAdmin_current[playerAdmin_key] }));
  const playerAdmin_toggleJourney = (key: string) => playerAdmin_setExpandedJourney((current) => ({ ...current, [key]: !current[key] }));
  function playerAdmin_showResult(key: string, text: string, tone: "success" | "danger" | "neutral" = "success", pending = false) {
    playerAdmin_setActionResult({ key, text, tone, pending });
    if (playerAdmin_resultTimer.current) window.clearTimeout(playerAdmin_resultTimer.current);
    playerAdmin_resultTimer.current = null;
    if (!pending) playerAdmin_resultTimer.current = window.setTimeout(() => playerAdmin_setActionResult(null), 8000);
  }
  // The outcome of a card of the Water Discipline tab, as lines (each a phrase of its own), and a request to put keyboard focus back
  // on that card: its button is disabled while the write runs, and a card that is done stops being a button.
  function playerAdmin_showCardResult(key: string, lines: string[], tone: "success" | "danger") {
    playerAdmin_setResearchCardResult({ key, lines, tone });
    playerAdmin_setResearchFocus((current) => ({ key, nonce: (current?.nonce || 0) + 1 }));
    if (playerAdmin_cardResultTimer.current) window.clearTimeout(playerAdmin_cardResultTimer.current);
    playerAdmin_cardResultTimer.current = window.setTimeout(() => playerAdmin_setResearchCardResult(null), 8000);
  }
  function playerAdmin_addLog(actionType: string, target: string, amount: string, notes: string) {
    const row = { "Date / Time": new Date().toLocaleString(), Admin: "Console", "Action Type": actionType, Target: target, Amount: amount, Notes: notes };
    playerAdmin_setCharacterLog((current) => [row, ...current].slice(0, 25));
    if (/kick|ban|unban|voice|wipe|reset progression|teleport|spawn vehicle|load position/i.test(actionType)) playerAdmin_setAdminLog((current) => [row, ...current].slice(0, 25));
  }
  function playerAdmin_actionResultOrNote(key: string, text: string) {
    return playerAdmin_actionResult?.key === key ? <InlineActionResult result={playerAdmin_actionResult} resultKey={key} /> : <span className="inline-action-result-wrap"><span className="inline-action-result note">{text}</span></span>;
  }
  useEffect(() => {
    adminApi.itemCatalog("", 10000).then((result) => {
      const augs = (result.rows || []).filter((item) =>
        (item.category || "").toLowerCase().includes("augment") ||
        (item.source || "").toLowerCase() === "augments"
      ).map((item) => ({ id: item.itemId || item.id, name: item.name }));
      playerAdmin_setAugmentCatalog(augs);
    }).catch(() => playerAdmin_setAugmentCatalog([]));
  }, []);
  async function playerAdmin_runTask(action: () => Promise<{ task: Task }>) {
    const response = await action();
    const final = await waitForTask(response.task);
    if (final.status === "succeeded") {
      onRefresh();
      playerAdmin_setSummaryRefreshKey((current) => current + 1);
      return { ok: true };
    }
    else throw new Error(adminTaskFailureDetail(final) || playerAdmin_taskFailureMessage(final));
  }
  async function playerAdmin_withSummaryRefresh<T>(action: () => Promise<T>) {
    const response = await action();
    playerAdmin_setSummaryRefreshKey((current) => current + 1);
    return response;
  }
  async function playerAdmin_runAction(key: string, pendingText: string, action: () => Promise<unknown>, successText: string, log: { actionType: string; target: string; amount: string }, successTone: "success" | "danger" = "success", failureText?: string | ((error: unknown) => string)): Promise<boolean> {
    onError("");
    playerAdmin_showResult(key, pendingText, "neutral", true);
    try {
      const response = await action();
      const responseText = formatMutationResult(response);
      playerAdmin_showResult(key, responseText && responseText !== "Action completed." ? responseText : successText, successTone);
      playerAdmin_addLog(log.actionType, log.target, log.amount, "Succeeded");
      return true;
    } catch (error) {
      const message = typeof failureText === "function" ? failureText(error) : failureText || playerAdmin_friendlyFailure(error, log.actionType, playerName);
      playerAdmin_showResult(key, message, "danger");
      playerAdmin_addLog(log.actionType, log.target, log.amount, `Failed: ${message}`);
      return false;
    }
  }
  async function playerAdmin_repairFactionReputation() {
    if (!(await confirmAction(`Repair earned faction progression and synchronize reputation for ${playerName}? The player must be offline.`))) return;
    await playerAdmin_runAction("repairFactionReputation", `Repairing ${playerName}'s faction state`, async () => {
      const response = await playerAdmin_withSummaryRefresh(() => playersApi.repairFactionReputation(dbPlayerId, "REPAIR FACTION REPUTATION"));
      return { message: String(response.result?.message || `${playerName}'s earned faction progression and reputation were repaired. Relog required.`) };
    }, `${playerName}'s earned faction progression and reputation were repaired. Relog required.`, { actionType: "Repair Faction", target: playerName, amount: "1" });
  }
  const itemRepairVersion = useRef(0);
  useEffect(() => {
    playerAdmin_setActionResult(current => current?.key === "repairItems" ? null : current);
    return () => { itemRepairVersion.current++; };
  }, [dbPlayerId, playerStatus]);

  async function repairItems() {
    if (!dbPlayerId || !repairOffline || playerAdmin_actionResult?.pending) return;
    const version = ++itemRepairVersion.current;
    onError("");
    playerAdmin_showResult("repairItems", "Checking items...", "neutral", true);
    try {
      const preview = await playersApi.previewInventoryRepair(dbPlayerId);
      if (version !== itemRepairVersion.current) return;
      if (!preview.stacks) {
        playerAdmin_showResult("repairItems", "No items need repair.");
        return;
      }
      const approved = await confirmAction("Clear unsupported grades and durability from these items?", {
        title: "Repair Items",
        confirmLabel: "Back Up and Repair",
        warning: "The Console will create a backup first. Keep the player offline until the repair finishes.",
        details: [
          { label: "Player", value: playerName, tone: "accent" },
          { label: "Items", value: preview.items.map(item => item.name).join(", ") },
          { label: "Item Stacks", value: String(preview.stacks) },
          { label: "Grades to Clear", value: String(preview.grades) },
          { label: "Durability Records to Clear", value: String(preview.durability) }
        ]
      });
      if (version !== itemRepairVersion.current) return;
      if (!approved) {
        playerAdmin_setActionResult(null);
        return;
      }
      playerAdmin_showResult("repairItems", "Backing up and repairing items...", "neutral", true);
      const response = await playersApi.repairItems(dbPlayerId, preview.previewId);
      if (version !== itemRepairVersion.current) return;
      if (!response.backupCreated || response.result.stacks !== preview.stacks) {
        throw new Error("Repair could not be verified. Check the items again.");
      }
      playerAdmin_showResult("repairItems", "Backup created. Items repaired.");
      playerAdmin_addLog("Repair Items", playerName, String(response.result.stacks), "Succeeded");
      await playerAdmin_loadInventoryRows();
    } catch (error) {
      if (version !== itemRepairVersion.current) return;
      const message = error instanceof Error ? error.message : "Item repair failed.";
      playerAdmin_showResult("repairItems", message, "danger");
      playerAdmin_addLog("Repair Items", playerName, "0", message);
    }
  }
  async function repairThirdAbilitySlot() {
    if (!(await confirmAction(`Check the Fourth Trial for ${playerName} and restore the missing Spice unlock? This creates a safety backup before any change and keeps all Journey progress. The player must stay offline until the repair finishes.`, {
      title: "Repair Third Ability Slot",
      confirmLabel: "Repair Slot",
      details: [{ label: "Player", value: playerName, tone: "accent" }]
    }))) return;
    await playerAdmin_runAction("repairThirdAbilitySlot", "Checking the Fourth Trial…", async () => {
      const response = await playersApi.repairThirdAbilitySlot(dbPlayerId, "REPAIR THIRD ABILITY SLOT");
      return { message: response.result?.message };
    }, "Third ability slot check complete.", { actionType: "Repair Third Ability Slot", target: playerName, amount: "1" });
  }
  async function playerAdmin_repairLandsraadQuests() {
    if (!(await confirmAction(`Check and repair known Landsraad quest problems for ${playerName}? The player must be offline. A full safety backup is created only when a repair is needed.`, {
      title: "Repair Landsraad Quests",
      confirmLabel: "Repair Quests",
      details: [{ label: "Player", value: playerName, tone: "accent" }]
    }))) return;
    await playerAdmin_runAction("repairLandsraadQuests", `Checking ${playerName}'s Landsraad quests`, async () => {
      const response = await playersApi.repairLandsraadQuests(dbPlayerId, "REPAIR LANDSRAAD QUESTS");
      await playerAdmin_loadJourneyRows();
      return { message: String(response.result?.message || "No known Landsraad quest problems were found.") };
    }, "No known Landsraad quest problems were found.", { actionType: "Repair Landsraad Quests", target: playerName, amount: "Known Problems" });
  }
  async function playerAdmin_loadCharacterRecovery() {
    if (!dbPlayerId) return;
    playerAdmin_setCharacterRecoveryLoading(true);
    playerAdmin_setCharacterRecoveryError("");
    try {
      const recovery = await playersApi.characterRecovery(dbPlayerId);
      playerAdmin_setCharacterRecovery(recovery);
      playerAdmin_setRecoveryCandidateId((current) => recovery.candidates.some((candidate) => candidate.characterStateId === current)
        ? current
        : recovery.suggestedCandidateId);
    } catch (error) {
      playerAdmin_setCharacterRecovery(null);
      playerAdmin_setCharacterRecoveryError(friendlyInlineError(error) || "Character recovery status could not be loaded.");
    } finally {
      playerAdmin_setCharacterRecoveryLoading(false);
    }
  }
  async function playerAdmin_recoverDeletedCharacter() {
    const candidate = playerAdmin_characterRecovery?.candidates.find((row) => row.characterStateId === playerAdmin_recoveryCandidateId);
    if (!candidate) return;
    const currentName = playerAdmin_characterRecovery?.active.characterName || playerName;
    if (!(await confirmAction(
      `Recover ${candidate.characterName}'s saved character data for ${currentName}? The player must remain offline. A Restore Safety Backup is created, the current character is kept as deleted for rollback, and ${candidate.sietch || "the affected Sietch"} is restarted. The current Funcom character name remains ${currentName}. After recovery, if the game shows a deleted-character or character-creation warning, cancel it and do not proceed.`,
      {
        title: "Recover Deleted Character",
        confirmLabel: "Recover Character",
        danger: true,
        details: [
          { label: "Current Character", value: currentName },
          { label: "Recover From", value: candidate.characterName, tone: "accent" },
          { label: "Detected Event", value: candidate.removalReason || "Unknown" },
          { label: "Items Retained", value: String(candidate.itemCount), tone: "success" },
          { label: "Sietch", value: candidate.sietch || `Partition ${candidate.partitionId}` }
        ]
      }
    ))) return;
    await playerAdmin_runAction("recoverDeletedCharacter", `Recovering ${candidate.characterName}'s saved character data`, async () => {
      const response = await playersApi.recoverDeletedCharacter(dbPlayerId, candidate.characterStateId, "RECOVER DELETED CHARACTER");
      onRefresh();
      return { message: String(response.result?.message || `${candidate.characterName}'s saved character data was recovered.`) };
    }, `${candidate.characterName}'s saved character data was recovered.`, { actionType: "Recover Deleted Character", target: currentName, amount: `${candidate.itemCount} Items` });
  }
  function playerAdmin_chooseItem(item: CatalogItem | null) {
    // setItem puts quantity and grade back to the new item's defaults.
    playerAdmin_giveForm.setItem(item);
    playerAdmin_setItemName(item?.name || "");
    playerAdmin_setItemId(item?.itemId || item?.id || "");
    playerAdmin_setSelectedAugments([]);
    playerAdmin_setAugmentGradeValue("1");
  }
  // Clear the whole draft on player changes and after an unchanged package is delivered.
  function playerAdmin_resetGiveDrafts() {
    playerAdmin_chooseItem(null);
    playerAdmin_setMultiList([]);
    playerAdmin_setEditedItem(null);
    playerAdmin_setItemEditDraft({ quantity: "1", grade: "0", augmentGrade: "1" });
  }
  useEffect(() => {
    playerAdmin_resetGiveDrafts();
    playerAdmin_xpForm.reset();
    playerAdmin_currencyForm.reset();
    playerAdmin_setCurrencyType("0");
    playerAdmin_intelForm.reset();
    playerAdmin_iceForm.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actionPlayerId, dbPlayerId]);
  const resetFactionGrant = playerAdmin_factionForm.reset;
  useEffect(() => {
    resetFactionGrant();
  }, [actionPlayerId, dbPlayerId, playerAdmin_faction?.id, resetFactionGrant]);
  // Give Ice: the amount is sent exactly as typed (a whole number), asks first above one stack (5000), and goes back to
  // its default after a successful give; after a failure it stays so the give can be retried.
  async function playerAdmin_giveIce() {
    const quantity = playerAdmin_iceForm.quantityValue;
    if (quantity === null) return;
    await playerAdmin_iceForm.submit(async (isCurrent) => {
      if (!(await confirmLargeQuantities(confirmAction, [{ name: "Processed Ice", quantity, stackSize: 5000 }])) || !isCurrent()) return false;
      return playerAdmin_runAction("ice", `Giving ${quantity} Processed Ice to ${playerName}`, () => playerAdmin_runTask(() => playersApi.giveItemId(actionPlayerId, { itemId: "ProcessedIce", quantity })), `${playerName} received ${quantity} Processed Ice.`, { actionType: "Give Ice", target: playerName, amount: String(quantity) });
    });
  }
  function playerAdmin_addSelectedItem() {
    const quantity = playerAdmin_giveForm.quantityValue;
    if (!playerAdmin_selectedItem || quantity === null) return;
    const allowedAugments = playerAdmin_selectedAugments.filter((augmentId) => playerAdmin_filteredAugments.some((augment) => augment.id === augmentId));
    playerAdmin_setMultiList((current) => [...current, {
      itemName: playerAdmin_itemName,
      itemId: playerAdmin_itemId,
      image: playerAdmin_selectedItem.image,
      category: playerAdmin_selectedItem.category,
      source: playerAdmin_selectedItem.source,
      stackSize: playerAdmin_selectedItem.stackSize,
      takesGrade: playerAdmin_selectedItem.takesGrade,
      quantity,
      quality: playerAdmin_effectiveGrade(playerAdmin_grade, playerAdmin_selectedItem),
      augments: allowedAugments.length > 0 ? [...allowedAugments] : undefined,
      augmentQuality: allowedAugments.length > 0 ? playerAdmin_augmentGrade(playerAdmin_augmentGradeValue) : undefined
    }]);
    // The item is in the list: the form starts over for the next one.
    playerAdmin_chooseItem(null);
  }
  function playerAdmin_editQueuedItem(index: number) {
    const item = playerAdmin_multiList[index];
    if (!item) return;
    playerAdmin_setEditedItem(item);
    playerAdmin_setItemEditDraft({ quantity: String(item.quantity ?? 1), grade: String(itemGrade(item)), augmentGrade: String(item.augmentQuality ?? 1) });
  }
  function playerAdmin_saveQueuedItem() {
    // An invalid quantity is not saved (the Save button is disabled and the error is shown).
    if (!playerAdmin_editQuantity.ok) return;
    const editedQuantity = playerAdmin_editQuantity.value;
    playerAdmin_setMultiList((current) => current.map((item) => {
      if (item !== playerAdmin_editedItem) return item;
      const augmentQuality = item.augments?.length ? playerAdmin_augmentGrade(playerAdmin_itemEditDraft.augmentGrade) : undefined;
      return { ...item, quantity: editedQuantity, quality: playerAdmin_effectiveGrade(playerAdmin_itemEditDraft.grade, item), augmentQuality, durability: undefined };
    }));
    playerAdmin_setEditedItem(null);
    playerAdmin_giveForm.touch();
  }
  // Keep later edits and remove confirmed deliveries from the submitted queue.
  async function playerAdmin_giveMultipleItems() {
    const sent = playerAdmin_selectedGrantItems;
    let draftUnchanged = true;
    const gave = await playerAdmin_giveForm.submit(async (isCurrent) => {
      const ok = await playerAdmin_runGiveMultipleItems();
      draftUnchanged = isCurrent();
      return ok;
    });
    if (!gave || !playerAdmin_multiList.length) return;
    if (draftUnchanged) playerAdmin_resetGiveDrafts();
    else playerAdmin_setMultiList((current) => current.filter((item) => !sent.includes(item)));
  }
  async function playerAdmin_runGiveMultipleItems(): Promise<boolean> {
    const items = playerAdmin_selectedGrantItems;
    if (!items.length) {
      playerAdmin_showResult("giveMultiple", "Select at least one item before granting.", "danger");
      return false;
    }
    const allItemsUseDb = playerAdmin_allGrantItemsUseDb;
    if (!playerAdmin_canRunLiveAction && !allItemsUseDb) {
      playerAdmin_showResult("giveMultiple", "Grade 0 physical schematics require an online player.", "danger");
      return false;
    }
    const hasOfflineOnlyPreAugmentedItem = items.some((item) => item.augments?.length);
    if (playerAdmin_isOnline && hasOfflineOnlyPreAugmentedItem) {
      playerAdmin_showResult("giveMultiple", "Pre-augmented item grants require the player to be offline.", "danger");
      return false;
    }
    const grantTargetId = allItemsUseDb && dbPlayerId ? dbPlayerId : actionPlayerId;
    if (!grantTargetId) {
      playerAdmin_showResult("giveMultiple", "This player is missing the required grant target ID.", "danger");
      return false;
    }
    if (!(await confirmLargeQuantities(confirmAction, items.map((item) => ({ name: catalogItemName(item), quantity: item.quantity, stackSize: item.stackSize }))))) return false;
    const isSingleSelectedItemGrant = !playerAdmin_multiList.length && items.length === 1;
    const actionLabel = isSingleSelectedItemGrant ? "Give Item" : "Give Multiple Items";
    const hasAugmentedGrant = items.some((item) => item.augments?.length);
    const successText = `${items.length} item entr${items.length === 1 ? "y was" : "ies were"} granted to ${playerName}.${hasAugmentedGrant && playerAdmin_isOnline ? " Augments were saved; relog may be required before the slots appear in-game." : ""}`;
    let deliveredSummary = "";
    return playerAdmin_runAction(
      "giveMultiple",
      `Granting ${items.length} item entr${items.length === 1 ? "y" : "ies"} to ${playerName}`,
      async () => {
        const result = await playersApi.giveItems(grantTargetId, items.map((item) => ({ itemName: item.itemName, itemId: item.itemId, quantity: item.quantity, quality: itemGrade(item), durability: grantItemDurability(), augments: item.augments || [], augmentQuality: item.augments?.length ? playerAdmin_augmentGrade(item.augmentQuality) : undefined })));
        if (!result.ok) {
          const delivered = new Map<QueuedGiveItem, number>();
          for (const row of result.results) {
            const item = typeof row.index === "number" && Number.isInteger(row.index) ? items[row.index] : undefined;
            if (!item || row.ok !== true) continue;
            const given = (row.result as { given?: unknown } | undefined)?.given;
            const quantity = typeof given === "number" && Number.isInteger(given) ? Math.min(given, item.quantity) : item.quantity;
            if (quantity > 0) delivered.set(item, quantity);
          }
          if (delivered.size) {
            playerAdmin_setMultiList((current) => current.flatMap((item) => {
              const given = delivered.get(item);
              if (given === undefined) return [item];
              return given < item.quantity ? [{ ...item, quantity: item.quantity - given }] : [];
            }));
            const deliveredItems = [...delivered].map(([item, quantity]) => `${quantity.toLocaleString()} × ${catalogItemName(item)}`).join(", ");
            deliveredSummary = `Granted ${deliveredItems}.`;
            await playerAdmin_loadInventoryRows();
          }
          throw new Error(playerAdmin_bulkItemFailure(result.results));
        }
        await playerAdmin_loadInventoryRows();
        // Preserve the route's top-level partial-delivery message. Without
        // returning the response, playerAdmin_runAction receives undefined
        // and replaces a real clamp warning with the unconditional success
        // text below.
        return result;
      },
      successText,
      { actionType: actionLabel, target: playerName, amount: String(items.length) },
      "success",
      (error) => [deliveredSummary, playerAdmin_friendlyFailure(error, "Give Items", playerName)].filter(Boolean).join(" ")
    );
  }
  function normalizeSkillSchool(value: string) {
    return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }
  function normalizeSkillName(value: string) {
    return String(value || "").toLowerCase().replace(/^ability:\s*/, "").replace(/[^a-z0-9]/g, "");
  }
  async function playerAdmin_loadCraftingRecipes() {
    if (!dbPlayerId) {
      playerAdmin_setCraftingRows([]);
      return;
    }
    playerAdmin_setCraftingLoading(true);
    playerAdmin_setCraftingError("");
    try {
      const response = await playersApi.craftingRecipes(dbPlayerId);
      playerAdmin_setCraftingRows((response.rows || []).map((row) => ({
        recipeId: String(row.recipeId || ""),
        itemId: String(row.itemId || ""),
        displayName: String(row.displayName || row.recipeId || ""),
        category: String(row.category || "Essentials"),
        source: String(row.source || "Unknown"),
        qualityLevel: Number(row.qualityLevel || 0),
        unlocked: Boolean(row.unlocked)
      })).filter((row) => row.recipeId));
    } catch (error) {
      playerAdmin_setCraftingRows([]);
      playerAdmin_setCraftingError(friendlyInlineError(error));
    } finally {
      playerAdmin_setCraftingLoading(false);
    }
  }
  async function playerAdmin_unlockCraftingRecipe(row: CraftingRecipeRow) {
    const key = `crafting:${row.recipeId}`;
    onError("");
    playerAdmin_setBusyActionKey(key);
    try {
      const response = await playersApi.unlockCraftingRecipe(dbPlayerId, { recipeId: row.recipeId, confirmation: "UNLOCK CRAFTING RECIPE" });
      const alreadyUnlocked = Boolean(response.result?.alreadyUnlocked);
      playerAdmin_addLog("Unlock Crafting Recipe", row.recipeId, "1", alreadyUnlocked ? "Already Unlocked" : "Succeeded");
      await playerAdmin_loadCraftingRecipes();
      playerAdmin_showResult(key, alreadyUnlocked ? "Already unlocked." : "Unlocked. Player will see it on next login.", "success");
    } catch (error) {
      const message = friendlyInlineError(error);
      playerAdmin_showResult(key, message, "danger");
      playerAdmin_addLog("Unlock Crafting Recipe", row.recipeId, "1", `Failed: ${message}`);
    } finally {
      playerAdmin_setBusyActionKey("");
    }
  }
  async function playerAdmin_loadResearchItems() {
    if (!dbPlayerId) {
      playerAdmin_setResearchRows([]);
      playerAdmin_setResearchTabEntries([]);
      playerAdmin_setResearchTabInfo(null);
      return;
    }
    playerAdmin_setResearchLoading(true);
    playerAdmin_setResearchError("");
    try {
      const response = await playersApi.researchItems(dbPlayerId);
      const tabName = String(response.tabInfo?.name || "");
      playerAdmin_setResearchTabInfo(tabName ? { name: tabName, sections: (response.tabInfo?.sections || []).map(String) } : null);
      playerAdmin_setResearchTabEntries((response.tabEntries || []).map((entry) => ({
        itemKey: String(entry.itemKey || ""),
        displayName: String(entry.displayName || entry.itemKey || ""),
        category: String(entry.category || ""),
        type: String(entry.type || "Research"),
        stackOf: String(entry.stackOf || "")
      })).filter((entry) => entry.itemKey));
      const playerAdmin_nextResearchRows: ResearchItemRow[] = (response.rows || []).map((row) => ({
        itemKey: String(row.itemKey || ""),
        displayName: String(row.displayName || row.itemKey || ""),
        category: String(row.category || "Essentials"),
        productGroup: String(row.productGroup || "Salvage Products"),
        tab: String(row.tab || ""),
        stackOf: String(row.stackOf || ""),
        type: String(row.type || "Research"),
        unlockedState: String(row.unlockedState || "Unknown"),
        unlocked: Boolean(row.unlocked),
        isNew: Boolean(row.isNew),
        recipeId: String(row.recipeId || ""),
        recipeUnlocked: Boolean(row.recipeUnlocked),
        unlockKind: String(row.unlockKind || "recipe"),
        unlockId: String(row.unlockId || row.recipeId || ""),
        unlockMaterialized: Boolean(row.unlockMaterialized ?? row.recipeUnlocked),
        researchPurchased: Boolean(row.researchPurchased),
        locked: Boolean(row.locked),
        actionable: Boolean(row.actionable),
        needsUnlockRepair: Boolean(row.needsUnlockRepair ?? row.needsRecipeRepair)
      })).filter((row) => row.itemKey);
      playerAdmin_setResearchRows(playerAdmin_nextResearchRows);
      // A character with no entry on the Water Discipline tab has no such view to stay on.
      if (!tabName || !playerAdmin_nextResearchRows.some((row) => row.tab === tabName)) playerAdmin_setResearchCategory((current) => isResearchTabValue(current) ? "" : current);
    } catch (error) {
      playerAdmin_setResearchRows([]);
      playerAdmin_setResearchTabEntries([]);
      playerAdmin_setResearchTabInfo(null);
      playerAdmin_setResearchError(friendlyInlineError(error));
    } finally {
      playerAdmin_setResearchLoading(false);
    }
  }
  async function playerAdmin_unlockResearchItem(row: ResearchItemRow) {
    const key = `research:${row.itemKey}`;
    onError("");
    playerAdmin_setBusyActionKey(key);
    try {
      const response = await playersApi.unlockResearchItem(dbPlayerId, { itemKey: row.itemKey, confirmation: "UNLOCK RESEARCH ITEM" });
      const alreadyUnlocked = Boolean(response.result?.alreadyUnlocked);
      const repairedRecipe = Boolean(response.result?.repairedRecipe);
      const repairedUnlock = Boolean(response.result?.repairedUnlock);
      const buildingUnlock = String(response.result?.unlockKind || row.unlockKind) === "building";
      playerAdmin_addLog("Unlock Research", row.itemKey, "1", repairedUnlock ? (buildingUnlock ? "Building Unlock Repaired" : "Recipe Repaired") : alreadyUnlocked ? "Already Unlocked" : "Succeeded");
      await playerAdmin_loadResearchItems();
      await playerAdmin_loadCraftingRecipes();
      playerAdmin_showResult(key, repairedUnlock || repairedRecipe
        ? `${buildingUnlock ? "Building unlock" : "Build recipe"} repaired. Player will see it on next login.`
        : alreadyUnlocked
          ? "Already researched and buildable."
          : `Researched and ${buildingUnlock ? "building" : "build recipe"} unlocked. Player will see it on next login.`, "success");
    } catch (error) {
      const message = friendlyInlineError(error);
      playerAdmin_showResult(key, message, "danger");
      playerAdmin_addLog("Unlock Research", row.itemKey, "1", `Failed: ${message}`);
    } finally {
      playerAdmin_setBusyActionKey("");
    }
  }
  // A click on a card of the Water Discipline tab. A plain card is one entry and takes the same single unlock as a table row. A
  // group card is one request to the group unlock: the server unlocks every piece that can be unlocked in one transaction (all or
  // nothing), leaves out pieces the game keeps locked or the character does not have yet, and marks the group entry when every
  // piece is done. More than one piece asks for confirmation first, because it writes to the character's save.
  async function playerAdmin_unlockResearchCard(card: ResearchCard) {
    if (!card.unlockKeys.length || playerAdmin_busyActionKey) return;
    if (!card.isGroup) {
      const row = playerAdmin_researchRows.find((candidate) => candidate.itemKey === card.key);
      if (row) {
        await playerAdmin_unlockResearchItem(row);
        playerAdmin_setResearchFocus((current) => ({ key: card.key, nonce: (current?.nonce || 0) + 1 }));
      }
      return;
    }
    if (card.unlockKeys.length > 1) {
      const confirmed = await confirmAction(groupConfirmMessage(card.unlockKeys.length), {
        title: "Research the pieces of this card",
        confirmLabel: "Research",
        danger: false,
        details: [
          { label: "Card", value: card.name, tone: "accent" },
          { label: "Pieces to write", value: String(card.unlockKeys.length), tone: "success" },
          ...(card.leftOut ? [{ label: "Pieces left out", value: String(card.leftOut), tone: "danger" as const }] : [])
        ]
      });
      if (!confirmed) return;
    }
    const key = `research:${card.key}`;
    onError("");
    playerAdmin_setBusyActionKey(key);
    try {
      const response = await playersApi.unlockResearchGroup(dbPlayerId, { groupKey: card.key, confirmation: "UNLOCK RESEARCH GROUP" });
      const result = (response.result || {}) as ResearchGroupResult;
      const written = (result.unlocked?.length || 0) + (result.repaired?.length || 0);
      playerAdmin_addLog("Unlock Research", card.key, String(written), result.changed ? "Succeeded" : "Nothing to unlock");
      await playerAdmin_loadResearchItems();
      await playerAdmin_loadCraftingRecipes();
      playerAdmin_showCardResult(card.key, groupResultLines(result), "success");
    } catch (error) {
      const message = friendlyInlineError(error);
      playerAdmin_showCardResult(card.key, [message, groupFailedMessage], "danger");
      playerAdmin_addLog("Unlock Research", card.key, String(card.unlockKeys.length), `Failed: ${message}`);
    } finally {
      playerAdmin_setBusyActionKey("");
    }
  }
  async function playerAdmin_loadSkillCatalog() {
    playerAdmin_setSkillCatalogLoading(true);
    playerAdmin_setSkillCatalogError("");
    try {
      const response = await adminApi.skillModules();
      playerAdmin_setSkillCatalog(parseSkillModuleRows(response.stdout || "").map((row) => ({
        skillModule: String(row.skillModule || ""),
        category: String(row.category || ""),
        id: String(row.id || ""),
        maxLevel: Math.max(1, Number(row.maxLevel || 1))
      })).filter((row) => row.skillModule && row.id));
    } catch (error) {
      playerAdmin_setSkillCatalog([]);
      playerAdmin_setSkillCatalogError(friendlyInlineError(error));
    } finally {
      playerAdmin_setSkillCatalogLoading(false);
    }
  }
  async function playerAdmin_loadSkillBaseline() {
    const request = ++playerAdmin_skillBaselineRequest.current;
    if (!dbPlayerId) {
      playerAdmin_setSkillBaseline({});
      playerAdmin_setSkillChanges({});
      playerAdmin_setSkillBaselineError("");
      playerAdmin_setSkillBaselineLoading(false);
      return;
    }
    playerAdmin_setSkillBaselineLoading(true);
    playerAdmin_setSkillBaselineError("");
    try {
      const response = await playersApi.specs(dbPlayerId);
      if (request !== playerAdmin_skillBaselineRequest.current) return;
      const learnedRows = Array.isArray(response.skillModules) ? response.skillModules as LearnedSkillModuleRow[] : [];
      const baseline = Object.fromEntries(learnedRows.map((row) => {
        const moduleId = String(row.module_id || row.moduleId || row.id || "");
        const level = Number(row.level ?? row.rank ?? row.skill_points_spent ?? row.skillPointsSpent ?? 0);
        return [moduleId, Math.max(0, level)];
      }).filter(([moduleId, level]) => moduleId && Number(level) > 0));
      playerAdmin_setSkillBaseline(baseline);
      playerAdmin_setSkillChanges({});
    } catch (error) {
      if (request !== playerAdmin_skillBaselineRequest.current) return;
      playerAdmin_setSkillBaseline({});
      playerAdmin_setSkillChanges({});
      playerAdmin_setSkillBaselineError(friendlyInlineError(error));
    } finally {
      if (request === playerAdmin_skillBaselineRequest.current) playerAdmin_setSkillBaselineLoading(false);
    }
  }
  async function playerAdmin_reloadSkills() {
    await Promise.all([playerAdmin_loadSkillCatalog(), playerAdmin_loadSkillBaseline()]);
  }
  function playerAdmin_skillKey(school: string, name: string) {
    return `${normalizeSkillSchool(school)}:${normalizeSkillName(name)}`;
  }
  function playerAdmin_findSkillModule(school: string, card: SkillCard) {
    const schoolKey = normalizeSkillSchool(school);
    const nameKey = normalizeSkillName(card.name);
    return playerAdmin_skillCatalog.find((row) => normalizeSkillSchool(row.category) === schoolKey && normalizeSkillName(row.skillModule) === nameKey);
  }
  function playerAdmin_skillMaxRank(school: string, card: SkillCard) {
    const module = playerAdmin_findSkillModule(school, card);
    return Math.max(1, Number(module?.maxLevel || card.rank || 1));
  }
  function playerAdmin_skillBaselineRank(school: string, card: SkillCard) {
    const module = playerAdmin_findSkillModule(school, card);
    const key = module?.id || playerAdmin_skillKey(school, card.name);
    return Math.max(0, Math.min(playerAdmin_skillMaxRank(school, card), playerAdmin_skillBaseline[key] ?? 0));
  }
  function playerAdmin_skillValue(school: string, card: SkillCard) {
    const module = playerAdmin_findSkillModule(school, card);
    const key = module?.id || playerAdmin_skillKey(school, card.name);
    return playerAdmin_skillChanges[key] ?? playerAdmin_skillBaselineRank(school, card);
  }
  function playerAdmin_setSkillValue(school: string, card: SkillCard, rank: number) {
    if (!playerAdmin_canRunLiveAction) return;
    const module = playerAdmin_findSkillModule(school, card);
    const key = module?.id || playerAdmin_skillKey(school, card.name);
    const maxRank = playerAdmin_skillMaxRank(school, card);
    const nextRank = Math.max(0, Math.min(maxRank, rank));
    const baseline = playerAdmin_skillBaselineRank(school, card);
    playerAdmin_setSkillChanges((current) => {
      const next = { ...current };
      if (nextRank === baseline) delete next[key];
      else next[key] = nextRank;
      return next;
    });
  }
  async function playerAdmin_saveSkillChanges() {
    const entries = Object.entries(playerAdmin_skillChanges);
    if (!entries.length) return;
    if (!playerAdmin_canRunLiveAction) {
      playerAdmin_setSkillChanges({});
      playerAdmin_showResult("skillSave", "The player must be online to change skills. Unsaved changes were discarded.", "danger");
      return;
    }
    onError("");
    playerAdmin_showResult("skillSave", `Saving ${entries.length} skill change${entries.length === 1 ? "" : "s"} for ${playerName}`, "neutral", true);
    try {
      for (const [moduleId, level] of entries) {
        await playerAdmin_runTask(() => playersApi.setSkillModule(actionPlayerId, { module: moduleId, level }));
      }
      playerAdmin_setSkillBaseline((current) => ({ ...current, ...Object.fromEntries(entries) }));
      playerAdmin_setSkillChanges({});
      playerAdmin_showResult("skillSave", `${entries.length} skill change${entries.length === 1 ? "" : "s"} saved for ${playerName}.`, "success");
      playerAdmin_addLog("Set Skill Modules", playerName, String(entries.length), "Succeeded");
    } catch (error) {
      const message = friendlyInlineError(error);
      playerAdmin_showResult("skillSave", message, "danger");
      playerAdmin_addLog("Set Skill Modules", playerName, String(entries.length), `Failed: ${message}`);
    }
  }
  function playerAdmin_discardSkillChanges() {
    playerAdmin_setSkillChanges({});
    playerAdmin_showResult("skillSave", "Skill changes were discarded.", "neutral");
  }
  function playerAdmin_mapJourneyRows(rows: unknown) {
    const raw = rows && typeof rows === "object" ? rows as Record<string, unknown> : {};
    const mapRows = (items: unknown): JourneyRow[] => Array.isArray(items) ? items.map((item) => {
      const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
      return {
        id: String(row.id || ""),
        name: String(row.name || row.id || ""),
        rawName: String(row.rawName || row.id || ""),
        category: String(row.category || ""),
        depth: Math.max(0, Number(row.depth || 0)),
        parentId: String(row.parentId || ""),
        dependency: String(row.dependency || row.parentId || ""),
        status: String(row.status || "Incomplete"),
        complete: Boolean(row.complete),
        readOnly: Boolean(row.readOnly),
        revealed: Boolean(row.revealed),
        pendingReward: Boolean(row.pendingReward),
        tags: Number(row.tags || 0),
        state: row.state === null || row.state === undefined ? null : Number(row.state)
      };
    }).filter((row) => row.id) : [];
    return { story: mapRows(raw.story), contract: mapRows(raw.contract), codex: mapRows(raw.codex), tutorial: mapRows(raw.tutorial) };
  }
  async function playerAdmin_loadJourneyRows() {
    if (!dbPlayerId) {
      playerAdmin_setJourneyRows({ story: [], contract: [], codex: [], tutorial: [] });
      return;
    }
    playerAdmin_setJourneyLoading(true);
    playerAdmin_setJourneyError("");
    try {
      const response = await playersApi.journey(dbPlayerId);
      setUnverifiedJourneyBuild(response.unverifiedBuild || undefined);
      playerAdmin_setJourneyRows(playerAdmin_mapJourneyRows(response.rows));
    } catch (error) {
      playerAdmin_setJourneyRows({ story: [], contract: [], codex: [], tutorial: [] });
      playerAdmin_setJourneyError(friendlyInlineError(error));
    } finally {
      playerAdmin_setJourneyLoading(false);
    }
  }
  async function playerAdmin_loadInventoryRows() {
    if (!dbPlayerId) {
      playerAdmin_setInventoryData(null);
      return;
    }
    try {
      const response = await playersApi.inventory(dbPlayerId);
      playerAdmin_setInventoryData(response);
    } catch (error) {
      playerAdmin_setInventoryData(null);
      onError(error instanceof Error ? error.message : String(error));
    }
  }
  async function confirmJourneyBuild(row: JourneyRow) {
    if (row.category === "Tutorial" || !unverifiedJourneyBuild) return true;
    return confirmAction(`The journey catalog has not been verified for server build ${unverifiedJourneyBuild}. This build may have different progression rules. Continue with this edit?`, {
      title: "Unverified Game Build", confirmLabel: "Continue", danger: true
    });
  }
  async function playerAdmin_completeJourney(row: JourneyRow) {
    const key = `journey:${row.category}:${row.id}`;
    onError("");
    const rewardNote = row.category === "Story" || row.category === "Contract"
      ? " The Console updates progress and known unlocks. XP, Solaris and inventory items are excluded from this action."
      : "";
    if (!(await confirmAction(`Mark "${row.name}" complete for ${playerName}? The player must be offline. The change takes effect on the next login.${rewardNote}`, {
      title: "Complete Journey Node",
      confirmLabel: "Complete",
      details: [{ label: "Player", value: playerName, tone: "accent" }, { label: "Node", value: row.name }]
    }))) return;
    if (!(await confirmJourneyBuild(row))) return;
    playerAdmin_showResult(key, `Completing ${row.name} for ${playerName}`, "neutral", true);
    try {
      const response = row.category === "Tutorial"
        ? await playersApi.completeTutorial(dbPlayerId, { tutorialId: row.id, confirmation: "COMPLETE TUTORIAL" })
        : await playersApi.completeJourneyNode(dbPlayerId, { nodeId: row.id, confirmation: "COMPLETE JOURNEY NODE", confirmedBuild: unverifiedJourneyBuild });
      const changed = Number(response.result?.updatedRows ?? response.result?.deletedRows ?? 1);
      const granted = Number(response.result?.recipesGranted ?? 0);
      const locked = Number(response.result?.recipesSkippedLocked ?? 0);
      const outcome = granted || locked
        ? `Completed. Recipe rewards (${granted} granted, ${locked} locked).`
        : `${row.name} was completed for ${playerName}.`;
      playerAdmin_showResult(key, outcome, locked ? "neutral" : "success");
      playerAdmin_addLog(`Complete ${row.category}`, row.rawName || row.id, String(changed), outcome);
      await playerAdmin_loadJourneyRows();
    } catch (error) {
      const message = friendlyInlineError(error);
      playerAdmin_showResult(key, message, "danger");
      playerAdmin_addLog(`Complete ${row.category}`, row.rawName || row.id, "1", `Failed: ${message}`);
    }
  }
  async function playerAdmin_resetJourney(row: JourneyRow) {
    const key = `journey:${row.category}:${row.id}`;
    onError("");
    const resetNote = row.category === "Contract"
      ? "Learned skills are kept. Consumed contract items are not restored."
      : "Previously granted rewards are kept.";
    if (!(await confirmAction(`Reset "${row.name}" for ${playerName}? The player must be fully offline. ${resetNote}`, {
      title: "Reset Journey Node",
      confirmLabel: "Reset",
      danger: true,
      details: [{ label: "Player", value: playerName, tone: "accent" }, { label: "Node", value: row.name, tone: "danger" }]
    }))) return;
    if (!(await confirmJourneyBuild(row))) return;
    playerAdmin_showResult(key, `Resetting ${row.name} for ${playerName}`, "neutral", true);
    try {
      const response = row.category === "Tutorial"
        ? await playersApi.resetTutorial(dbPlayerId, { tutorialId: row.id, confirmation: "RESET TUTORIAL" })
        : await playersApi.resetJourneyNode(dbPlayerId, { nodeId: row.id, confirmation: "RESET JOURNEY NODE", confirmedBuild: unverifiedJourneyBuild });
      const contract = response.result?.contract === true;
      const changed = Number(contract ? response.result?.tagsRemoved : response.result?.updatedRows || response.result?.deletedRows || 0);
      const outcome = contract && changed === 0 ? "No contract progress to reset." : `${row.name} was reset for ${playerName}.`;
      playerAdmin_showResult(key, outcome, "neutral");
      playerAdmin_addLog(`Reset ${row.category}`, row.rawName || row.id, String(changed), outcome);
      await playerAdmin_loadJourneyRows();
    } catch (error) {
      const message = friendlyInlineError(error);
      playerAdmin_showResult(key, message, "danger");
      playerAdmin_addLog(`Reset ${row.category}`, row.rawName || row.id, "1", `Failed: ${message}`);
    }
  }
  async function playerAdmin_loadVehicles() {
    try {
      const response = await adminApi.structuredVehicles();
      const parsed = Object.fromEntries((response.vehicles || []).map((vehicle) => [vehicle.id || vehicle.name, vehicle.templates || []]).filter(([id]) => id));
      playerAdmin_setVehicleCatalog(parsed);
      const firstVehicle = Object.keys(parsed).sort((a, b) => friendlyVehicleName(a).localeCompare(friendlyVehicleName(b)))[0] || "";
      if (firstVehicle && !playerAdmin_vehicleId) {
        playerAdmin_setVehicleId(firstVehicle);
        playerAdmin_setVehicleTemplate([...(parsed[firstVehicle] || [])].sort((a, b) => friendlyVehicleTemplateName(a).localeCompare(friendlyVehicleTemplateName(b)))[0] || "");
      }
    } catch {
      try {
        const response = await adminApi.vehicles("");
        const parsed = parseVehicleCatalog(response.stdout || "");
        playerAdmin_setVehicleCatalog(parsed);
        const firstVehicle = Object.keys(parsed).sort((a, b) => friendlyVehicleName(a).localeCompare(friendlyVehicleName(b)))[0] || "";
        if (firstVehicle && !playerAdmin_vehicleId) {
          playerAdmin_setVehicleId(firstVehicle);
          playerAdmin_setVehicleTemplate([...(parsed[firstVehicle] || [])].sort((a, b) => friendlyVehicleTemplateName(a).localeCompare(friendlyVehicleTemplateName(b)))[0] || "");
        }
      } catch {
        playerAdmin_setVehicleCatalog({});
      }
    }
  }
  useEffect(() => {
    if (playerAdmin_activeTab === "Crafting") void playerAdmin_loadCraftingRecipes();
  }, [playerAdmin_activeTab, dbPlayerId]);
  useEffect(() => {
    if (playerAdmin_activeTab === "Research") void playerAdmin_loadResearchItems();
  }, [playerAdmin_activeTab, dbPlayerId]);
  useEffect(() => {
    if (playerAdmin_activeTab === "Skills") void playerAdmin_reloadSkills();
  }, [playerAdmin_activeTab, dbPlayerId, actionPlayerId]);
  useEffect(() => {
    if (playerAdmin_activeTab !== "Skills" || !dbPlayerId) return;
    const refreshVisibleSkills = () => {
      if (document.visibilityState === "visible" && playerAdmin_skillChangeCount === 0) {
        void playerAdmin_loadSkillBaseline();
      }
    };
    const refreshFocusedSkills = () => {
      if (playerAdmin_skillChangeCount === 0) {
        void playerAdmin_loadSkillBaseline();
      }
    };
    document.addEventListener("visibilitychange", refreshVisibleSkills);
    window.addEventListener("focus", refreshFocusedSkills);
    return () => {
      document.removeEventListener("visibilitychange", refreshVisibleSkills);
      window.removeEventListener("focus", refreshFocusedSkills);
    };
  }, [playerAdmin_activeTab, dbPlayerId, playerAdmin_skillChangeCount]);
  useEffect(() => {
    if (playerAdmin_activeTab === "Skills" && playerAdmin_skillSchool) playerAdmin_openSkillTreeToggles(playerAdmin_skillSchool);
  }, [playerAdmin_activeTab, playerAdmin_skillSchool]);
  useEffect(() => {
    if (playerAdmin_activeTab === "Journey") void playerAdmin_loadJourneyRows();
  }, [playerAdmin_activeTab, dbPlayerId]);
  useEffect(() => {
    if (playerAdmin_activeTab === "Character") void playerAdmin_loadInventoryRows();
  }, [playerAdmin_activeTab, dbPlayerId]);
  useEffect(() => {
    if (playerAdmin_activeTab === "Admin" && !Object.keys(playerAdmin_vehicleCatalog).length) void playerAdmin_loadVehicles();
  }, [playerAdmin_activeTab, Object.keys(playerAdmin_vehicleCatalog).length]);
  useEffect(() => {
    if (playerAdmin_activeTab === "Admin") void playerAdmin_loadCharacterRecovery();
  }, [playerAdmin_activeTab, dbPlayerId]);
  useEffect(() => {
    playerAdmin_setSkillBaseline({});
    playerAdmin_setSkillChanges({});
    playerAdmin_setSkillBaselineError("");
  }, [actionPlayerId]);
  useEffect(() => {
    if (!playerAdmin_canRunLiveAction) playerAdmin_setSkillChanges({});
  }, [playerAdmin_canRunLiveAction]);
  useEffect(() => () => {
    if (playerAdmin_resultTimer.current) window.clearTimeout(playerAdmin_resultTimer.current);
    if (playerAdmin_cardResultTimer.current) window.clearTimeout(playerAdmin_cardResultTimer.current);
  }, []);
  const playerAdmin_table = (playerAdmin_columns: string[], playerAdmin_rows: Record<string, string>[]) => (
    <div className="playerAdmin_tableWrap">
      <table className="playerAdmin_table">
        <thead><tr>{playerAdmin_columns.map((playerAdmin_column) => <th key={playerAdmin_column}>{playerAdmin_column}</th>)}</tr></thead>
        <tbody>{playerAdmin_rows.map((playerAdmin_row, playerAdmin_index) => <tr key={playerAdmin_index}>{playerAdmin_columns.map((playerAdmin_column) => <td key={playerAdmin_column}>{playerAdmin_row[playerAdmin_column] || "-"}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
  // The game's own Journey category pictures, one button per box. The rail names the Contract picture "Contract" (its file) and
  // speaks and shows "Contracts"; nothing is chosen by default, so all four boxes show as before.
  const playerAdmin_journeyRailOptions: PlayerCategoryRailOption[] = [
    { value: "story", label: "Story" },
    { value: "contract", label: "Contract", caption: "Contracts", title: "Contracts" },
    { value: "codex", label: "Codex" },
    { value: "tutorial", label: "Tutorial" }
  ];
  const playerAdmin_toggleBox = (playerAdmin_key: string, playerAdmin_title: string, playerAdmin_children: React.ReactNode) => (
    <div className={`playerAdmin_toggle ${playerAdmin_openToggles[playerAdmin_key] ? "open" : ""}`}>
      <button className="playerAdmin_toggleHeader" onClick={() => playerAdmin_toggle(playerAdmin_key)}>{playerAdmin_openToggles[playerAdmin_key] ? <ChevronUp size={18} /> : <ChevronDown size={18} />}<span>{playerAdmin_title}</span></button>
      {playerAdmin_openToggles[playerAdmin_key] && <div className="playerAdmin_toggleBody">{playerAdmin_children}</div>}
    </div>
  );
  const playerAdmin_skillCards = (playerAdmin_school: string, playerAdmin_items: SkillCard[]) => (
    <div className="playerAdmin_cardGrid">{playerAdmin_items.map((playerAdmin_item) => {
      const module = playerAdmin_findSkillModule(playerAdmin_school, playerAdmin_item);
      const key = module?.id || playerAdmin_skillKey(playerAdmin_school, playerAdmin_item.name);
      const maxRank = playerAdmin_skillMaxRank(playerAdmin_school, playerAdmin_item);
      const value = playerAdmin_skillValue(playerAdmin_school, playerAdmin_item);
      const dirty = key in playerAdmin_skillChanges;
      return <article className={`playerAdmin_card playerAdmin_skillCard ${dirty ? "dirty" : ""}`} key={`${playerAdmin_school}-${playerAdmin_item.name}-${playerAdmin_item.type}`}>
        <div className="playerAdmin_skillCardHeader"><div className="playerAdmin_skillCardTitle"><SkillPicture src={skillPicturePath(playerAdmin_school, playerAdmin_item.name, module?.id)} alt="" /><strong>{playerAdmin_item.name}</strong></div><span>{value}/{maxRank}</span></div>
        <span>Type: {playerAdmin_item.type}</span>
        <div className="playerAdmin_rankBars" aria-label={`${playerAdmin_item.name} rank`}>
          {Array.from({ length: maxRank }, (_, index) => {
            const rank = index + 1;
            const active = rank <= value;
            const disabledReason = !module ? "Skill module ID was not found" : !playerAdmin_canRunLiveAction ? "The player must be online to change skills" : "";
            return <button key={rank} type="button" className={active ? "active" : ""} disabled={Boolean(disabledReason) || playerAdmin_actionResult?.pending} title={disabledReason || `Set ${playerAdmin_item.name} to ${value === rank ? 0 : rank}`} onClick={() => playerAdmin_setSkillValue(playerAdmin_school, playerAdmin_item, value === rank ? 0 : rank)} aria-label={`Set ${playerAdmin_item.name} rank ${value === rank ? 0 : rank}`} />;
          })}
        </div>
        <code>{module?.id || "Module ID not found"}</code>
      </article>;
    })}</div>
  );
  const playerAdmin_actionRow = (playerAdmin_key: string, playerAdmin_label: React.ReactNode, playerAdmin_input: React.ReactNode, playerAdmin_buttonLabel: string, playerAdmin_onClick: () => void, playerAdmin_disabled = false, playerAdmin_note = "") => (
    <div className="playerAdmin_actionGroup">
      <div className="playerAdmin_actionRow">
        <span className="playerAdmin_actionLabel">{playerAdmin_label}{playerAdmin_note && <em>{playerAdmin_note}</em>}</span>
        <span className="playerAdmin_fieldGroup">{playerAdmin_input}</span>
        <span className="playerAdmin_actionFeedback">
          <button disabled={playerAdmin_disabled || playerAdmin_actionResult?.pending} onClick={playerAdmin_onClick}>{playerAdmin_buttonLabel}</button>
          <InlineActionResult result={playerAdmin_actionResult} resultKey={playerAdmin_key} />
        </span>
      </div>
    </div>
  );
  const playerAdmin_craftingCategoryFilteredRows = playerAdmin_craftingRows.filter((row) => !playerAdmin_craftingCategory || row.category === playerAdmin_craftingCategory);
  const playerAdmin_craftingFilterTerms = playerAdmin_craftingFilter.toLowerCase().split(/\s+/).map((term) => term.trim()).filter(Boolean);
  const playerAdmin_filteredCraftingRows = playerAdmin_craftingFilterTerms.length
    ? playerAdmin_craftingCategoryFilteredRows.filter((row) =>
        playerAdmin_craftingFilterTerms.every((term) => [row.displayName, row.recipeId, row.source, row.category].join(" ").toLowerCase().includes(term)))
    : playerAdmin_craftingCategoryFilteredRows;
  // The Water Discipline tab of the game's Research screen is one button, named like the game's tab: its entries keep their own
  // category (the sections of its card view) and are not counted under the main buttons. The main category button of the same
  // name stays; the tab button's value is researchTabValue(name) (never a category name) and the tab's rows say tab === name.
  // The name comes from the listing; with no name there is no tab.
  const playerAdmin_researchTabName = playerAdmin_researchTabInfo?.name || "";
  const playerAdmin_researchTabButtonValue = playerAdmin_researchTabName ? researchTabValue(playerAdmin_researchTabName) : "";
  const playerAdmin_researchInCategory = (row: ResearchItemRow, category: string) => playerAdmin_researchTabButtonValue && category === playerAdmin_researchTabButtonValue ? row.tab === playerAdmin_researchTabName : row.category === category && !row.tab;
  const playerAdmin_researchTabView = Boolean(playerAdmin_researchTabButtonValue) && playerAdmin_researchCategory === playerAdmin_researchTabButtonValue;
  const playerAdmin_researchHasTab = Boolean(playerAdmin_researchTabName) && playerAdmin_researchRows.some((row) => row.tab === playerAdmin_researchTabName);
  const playerAdmin_researchCategoryFilteredRows = playerAdmin_researchRows.filter((row) =>
    (!playerAdmin_researchCategory || playerAdmin_researchInCategory(row, playerAdmin_researchCategory)) &&
    (!playerAdmin_productGroup || row.productGroup === playerAdmin_productGroup)
  );
  const playerAdmin_researchFilterTerms = playerAdmin_researchFilter.toLowerCase().split(/\s+/).map((term) => term.trim()).filter(Boolean);
  const playerAdmin_filteredResearchRows = playerAdmin_researchFilterTerms.length
    ? playerAdmin_researchCategoryFilteredRows.filter((row) =>
        playerAdmin_researchFilterTerms.every((term) => [row.displayName, row.itemKey, row.type, row.productGroup].join(" ").toLowerCase().includes(term)))
    : playerAdmin_researchCategoryFilteredRows;
  const playerAdmin_researchCards = playerAdmin_researchTabView ? buildResearchCards(playerAdmin_researchRows, playerAdmin_researchTabEntries, playerAdmin_researchTabName) : [];
  const playerAdmin_researchCardsShown = playerAdmin_researchCards.filter((card) => playerAdmin_researchFilterTerms.every((term) => card.searchText.toLowerCase().includes(term)));
  const playerAdmin_craftingCategoryCount = (category: string) => playerAdmin_craftingRows.filter((row) => !category || row.category === category).length;
  const playerAdmin_researchCategoryCount = (category: string) => playerAdmin_researchRows.filter((row) => !category || playerAdmin_researchInCategory(row, category)).length;
  const playerAdmin_journeyEntryCount = playerAdmin_journeyRows.story.length + playerAdmin_journeyRows.contract.length + playerAdmin_journeyRows.codex.length + playerAdmin_journeyRows.tutorial.length;
  // Game titles use curly apostrophes; a typed straight one still matches.
  const playerAdmin_foldApostrophes = (text: string) => text.replace(/[\u2018\u2019]/g, "'");
  const playerAdmin_journeyFilterTerms = playerAdmin_foldApostrophes(playerAdmin_journeyFilter).toLowerCase().split(/\s+/).map((term) => term.trim()).filter(Boolean);
  const playerAdmin_filterJourneyRows = (rows: JourneyRow[]) => {
    if (!playerAdmin_journeyFilterTerms.length) return rows;
    const byKey = new Map<string, JourneyRow>();
    const childrenByParent = new Map<string, JourneyRow[]>();
    for (const row of rows) {
      for (const key of [row.id, row.rawName].filter(Boolean)) byKey.set(key, row);
    }
    for (const row of rows) {
      const parentKey = row.parentId || row.dependency || "";
      if (!parentKey || !byKey.has(parentKey)) continue;
      childrenByParent.set(parentKey, [...(childrenByParent.get(parentKey) || []), row]);
    }
    const keep = new Set<string>();
    const addRow = (row: JourneyRow) => {
      keep.add(row.id);
      let parentKey = row.parentId || row.dependency || "";
      while (parentKey && byKey.has(parentKey)) {
        const parent = byKey.get(parentKey);
        if (!parent || keep.has(parent.id)) break;
        keep.add(parent.id);
        parentKey = parent.parentId || parent.dependency || "";
      }
    };
    const addDescendants = (row: JourneyRow) => {
      const rowKey = row.id || row.rawName;
      for (const child of childrenByParent.get(rowKey) || []) {
        if (keep.has(child.id)) continue;
        keep.add(child.id);
        addDescendants(child);
      }
    };
    for (const row of rows) {
      const haystack = playerAdmin_foldApostrophes([row.name, row.rawName, row.id, row.category, row.status, row.dependency || "", row.pendingReward ? "pending reward" : ""].join(" ")).toLowerCase();
      if (!playerAdmin_journeyFilterTerms.every((term) => haystack.includes(term))) continue;
      addRow(row);
      addDescendants(row);
    }
    return rows.filter((row) => keep.has(row.id));
  };
  const playerAdmin_filteredJourneyRows = {
    story: playerAdmin_filterJourneyRows(playerAdmin_journeyRows.story),
    contract: playerAdmin_filterJourneyRows(playerAdmin_journeyRows.contract),
    codex: playerAdmin_filterJourneyRows(playerAdmin_journeyRows.codex),
    tutorial: playerAdmin_filterJourneyRows(playerAdmin_journeyRows.tutorial)
  };
  const playerAdmin_filteredJourneyEntryCount = playerAdmin_filteredJourneyRows.story.length + playerAdmin_filteredJourneyRows.contract.length + playerAdmin_filteredJourneyRows.codex.length + playerAdmin_filteredJourneyRows.tutorial.length;
  const playerAdmin_inventoryAllRows = Array.isArray(playerAdmin_inventoryData?.rows) ? playerAdmin_inventoryData.rows as Record<string, unknown>[] : [];
  const { backpack: playerAdmin_backpackRows, character: playerAdmin_characterGearRows, loadout: playerAdmin_loadoutRows, schematics: playerAdmin_schematicRows } = splitInventoryByGroup(playerAdmin_inventoryAllRows);
  const playerAdmin_inventoryGroupRows = playerAdmin_inventoryGroup === "character"
    ? playerAdmin_characterGearRows
    : playerAdmin_inventoryGroup === "loadout"
      ? playerAdmin_loadoutRows
      : playerAdmin_inventoryGroup === "schematics"
        ? playerAdmin_schematicRows
        : playerAdmin_backpackRows;
  const playerAdmin_inventoryFilterTerms = playerAdmin_inventoryFilter.toLowerCase().split(/\s+/).map((term) => term.trim()).filter(Boolean);
  const playerAdmin_filteredInventoryRows = playerAdmin_inventoryFilterTerms.length
    ? playerAdmin_inventoryGroupRows.filter((row) => {
        const haystack = [row.item_name, row.template_id, row.id, row.position_index].map((value) => String(value ?? "")).join(" ").toLowerCase();
        return playerAdmin_inventoryFilterTerms.every((term) => haystack.includes(term));
      })
    : playerAdmin_inventoryGroupRows;
  const playerAdmin_vehicleIds = Object.keys(playerAdmin_vehicleCatalog).sort((a, b) => friendlyVehicleName(a).localeCompare(friendlyVehicleName(b)));
  const playerAdmin_selectedTemplates = [...(playerAdmin_vehicleCatalog[playerAdmin_vehicleId] || [])].sort((a, b) => friendlyVehicleTemplateName(a).localeCompare(friendlyVehicleTemplateName(b)));
  const playerAdmin_starterSkillPresets: Record<string, StarterSkillPreset> = {
    Trooper: {
      label: "Trooper starter skills",
      modules: [
        { id: "Skills.Key.Trooper1", level: 1 },
        { id: "Skills.Ability.CablePull", level: 1 }
      ]
    },
    Mentat: {
      label: "Mentat starter skills",
      modules: [
        { id: "Skills.Key.Mentat1", level: 1 },
        { id: "Skills.Ability.TurretSeeker", level: 1 }
      ]
    },
    Planetologist: {
      label: "Planetologist starter skills",
      modules: [
        { id: "Skills.Key.Planetologist1", level: 1 },
        { id: "Skills.Ability.SuspensorPad", level: 1 }
      ]
    },
    "Bene Gesserit": {
      label: "Bene Gesserit starter skills",
      modules: [
        { id: "Skills.Key.BeneGesserit1", level: 1 },
        { id: "Skills.Ability.VoiceCompel", level: 1 }
      ]
    },
    Swordmaster: {
      label: "Swordmaster starter skills",
      modules: [
        { id: "Skills.Key.Swordmaster1", level: 1 },
        { id: "Skills.Ability.KneeCharge", level: 1 }
      ]
    }
  };
  const playerAdmin_starterSkillPreset = playerAdmin_starterSkillPresets[playerAdmin_skillSchool];
  async function playerAdmin_restoreStarterSkills() {
    if (!playerAdmin_starterSkillPreset) {
      playerAdmin_showResult("starterSkills", `No verified starter preset is available for ${playerAdmin_skillSchool}.`, "danger");
      return;
    }
    if (!(await confirmAction(`Restore the ${playerAdmin_skillSchool} starter unlocks for ${playerName}. This will set the starter phase and starter ability to Rank 1.`, {
      title: "Restore Starter Skills",
      confirmLabel: "Restore",
      details: [{
        label: "Modules",
        value: playerAdmin_starterSkillPreset.modules.map((module) => `${module.id} -> Rank ${module.level}`).join(", "),
        tone: "accent"
      }]
    }))) return;
    onError("");
    playerAdmin_showResult("starterSkills", `Restoring ${playerAdmin_starterSkillPreset.label} for ${playerName}`, "neutral", true);
    try {
      for (const module of playerAdmin_starterSkillPreset.modules) {
        await playerAdmin_runTask(() => playersApi.setSkillModule(actionPlayerId, { module: module.id, level: module.level }));
      }
      playerAdmin_showResult("starterSkills", `${playerAdmin_starterSkillPreset.label} restored for ${playerName}.`, "success");
      playerAdmin_addLog("Restore Starter Skills", playerAdmin_skillSchool, String(playerAdmin_starterSkillPreset.modules.length), "Succeeded");
      await playerAdmin_loadSkillBaseline();
    } catch (error) {
      const message = friendlyInlineError(error);
      playerAdmin_showResult("starterSkills", message, "danger");
      playerAdmin_addLog("Restore Starter Skills", playerAdmin_skillSchool, String(playerAdmin_starterSkillPreset.modules.length), `Failed: ${message}`);
    }
  }
  const playerAdmin_craftingDisplayRows = playerAdmin_filteredCraftingRows.map((row) => ({ ...row, recipeName: row.displayName }));
  const playerAdmin_craftingSort = useSortableRows(playerAdmin_craftingDisplayRows);
  const playerAdmin_craftingTable = (
    <DataTable
      rows={playerAdmin_craftingSort.sortedRows}
      columns={["recipeName", "recipeId", "source", "qualityLevel"]}
      emptyMessage={playerAdmin_craftingLoading ? "Loading recipes..." : "No crafting recipes found for this category."}
      sortColumn={playerAdmin_craftingSort.sortColumn}
      sortDirection={playerAdmin_craftingSort.sortDirection}
      onSort={playerAdmin_craftingSort.onSort}
      resizableColumns
      tableClassName="playerAdmin_schematicTable playerAdmin_craftingTable"
      rowKey={(row) => String(row.recipeId)}
      renderCell={(row, col) =>
        col === "recipeId" ? <code>{String(row.recipeId)}</code> :
        col === "recipeName" ? <RowNameWithPicture src={itemPictureUrl(String(row.itemId || ""))} name={formatCell(row[col])} /> :
        col === "source" ? friendlyCraftingSource(String(row.source)) :
        formatCell(row[col])
      }
      secondaryAction={(row) => <InlineActionResult result={playerAdmin_actionResult} resultKey={`crafting:${row.recipeId}`} />}
      secondaryActionLabel="Result"
      secondaryActionClassName="playerAdmin_schematicResultCell"
      actionClassName="playerAdmin_schematicActionCell"
      action={(row) => <button className="playerAdmin_stateActionButton" disabled={!dbPlayerId || Boolean(row.unlocked) || Boolean(playerAdmin_busyActionKey)} onClick={() => playerAdmin_unlockCraftingRecipe(row as unknown as CraftingRecipeRow)}>{playerAdmin_busyActionKey === `crafting:${row.recipeId}` ? "Unlocking..." : row.unlocked ? "Unlocked" : "Unlock"}</button>}
    />
  );
  const playerAdmin_researchDisplayRows = playerAdmin_filteredResearchRows.map((row) => ({ ...row, researchName: row.displayName }));
  const playerAdmin_researchSort = useSortableRows(playerAdmin_researchDisplayRows);
  const playerAdmin_researchTable = (
    <DataTable
      rows={playerAdmin_researchSort.sortedRows}
      columns={["researchName", "itemKey", "type", "productGroup"]}
      emptyMessage={playerAdmin_researchLoading ? "Loading research..." : "No research entries found for this filter."}
      sortColumn={playerAdmin_researchSort.sortColumn}
      sortDirection={playerAdmin_researchSort.sortDirection}
      onSort={playerAdmin_researchSort.onSort}
      resizableColumns
      tableClassName="playerAdmin_schematicTable playerAdmin_researchTable"
      rowKey={(row) => String(row.itemKey)}
      renderCell={(row, col) =>
        col === "itemKey" ? <code>{String(row.itemKey)}</code> :
        col === "researchName" ? <RowNameWithPicture src={researchRowPicture(String(row.itemKey))} name={formatCell(row[col])} /> :
        formatCell(row[col])}
      secondaryAction={(row) => <InlineActionResult result={playerAdmin_actionResult} resultKey={`research:${row.itemKey}`} />}
      secondaryActionLabel="Result"
      secondaryActionClassName="playerAdmin_schematicResultCell"
      actionClassName="playerAdmin_schematicActionCell"
      action={(row) => <button className="playerAdmin_stateActionButton" title={!row.actionable && !row.unlocked ? (row.locked ? "The game keeps this entry locked, so it cannot be unlocked here." : "Group markers cannot be safely unlocked as one entry. Unlock the individual Recipe or Building entries.") : undefined} disabled={!dbPlayerId || !Boolean(row.actionable) || Boolean(row.unlocked) || Boolean(playerAdmin_busyActionKey)} onClick={() => playerAdmin_unlockResearchItem(row as unknown as ResearchItemRow)}>{playerAdmin_busyActionKey === `research:${row.itemKey}` ? (row.needsUnlockRepair ? "Repairing..." : "Researching...") : row.unlocked ? "Researched" : !row.actionable ? (row.locked ? "Locked" : "Group Entry") : row.needsUnlockRepair ? "Repair Unlock" : "Research"}</button>}
    />
  );
  const playerAdmin_journeySortStory = useSortState();
  const playerAdmin_journeySortContract = useSortState();
  const playerAdmin_journeySortCodex = useSortState();
  const playerAdmin_journeySortTutorial = useSortState();
  const playerAdmin_journeyResizeStory = useResizableColumns();
  const playerAdmin_journeyResizeContract = useResizableColumns();
  const playerAdmin_journeyResizeCodex = useResizableColumns();
  const playerAdmin_journeyResizeTutorial = useResizableColumns();
  const playerAdmin_journeyColumnValue: Record<string, (row: JourneyRow) => unknown> = {
    name: (row) => row.name,
    category: (row) => row.category,
    id: (row) => row.rawName || row.id,
    dependency: (row) => row.dependency || "",
    status: (row) => row.status,
    tags: (row) => row.tags || 0
  };
  const playerAdmin_journeyColumns: { key: string; label: string }[] = [
    { key: "name", label: "Name" },
    { key: "category", label: "Type" },
    { key: "id", label: "ID" },
    { key: "dependency", label: "Depends On" },
    { key: "status", label: "Status" },
    { key: "tags", label: "Tags" }
  ];
  const playerAdmin_journeyTable = (rows: JourneyRow[], emptyText: string, sort: ReturnType<typeof useSortState>, resize: ReturnType<typeof useResizableColumns>) => {
    const sortGroup = (group: JourneyRow[]) => sort.sortColumn ? [...group].sort((a, b) => compareTableValues(playerAdmin_journeyColumnValue[sort.sortColumn!](a), playerAdmin_journeyColumnValue[sort.sortColumn!](b), sort.sortDirection!)) : group;
    const childrenByParent = new Map<string, JourneyRow[]>();
    const rowKeys = new Set(rows.flatMap((row) => [row.id, row.rawName]).filter(Boolean));
    for (const row of rows) {
      const parentKey = row.parentId || row.dependency || "";
      if (!parentKey || !rowKeys.has(parentKey)) continue;
      childrenByParent.set(parentKey, [...(childrenByParent.get(parentKey) || []), row]);
    }
    const pushVisible = (row: JourneyRow, output: JourneyRow[]) => {
      output.push(row);
      const rowKey = row.id || row.rawName;
      if (!playerAdmin_journeyFilterTerms.length && !playerAdmin_expandedJourney[`${row.category}:${rowKey}`]) return;
      for (const child of sortGroup(childrenByParent.get(rowKey) || [])) pushVisible(child, output);
    };
    const childIds = new Set(Array.from(childrenByParent.values()).flat().flatMap((row) => [row.id, row.rawName]).filter(Boolean));
    const visibleRows: JourneyRow[] = [];
    for (const row of sortGroup(rows.filter((row) => !childIds.has(row.id) && !childIds.has(row.rawName)))) {
      pushVisible(row, visibleRows);
    }
    return (
    <div className="playerAdmin_tableWrap">
      <table className="playerAdmin_table playerAdmin_compactTable playerAdmin_fullResultTable playerAdmin_journeyTable">
        <thead><tr>{playerAdmin_journeyColumns.map((col) => <th key={col.key} data-column={col.key} scope="col" tabIndex={0} onKeyDown={activateWithKeyboard} aria-sort={sort.sortColumn === col.key ? (sort.sortDirection === "desc" ? "descending" : "ascending") : "none"} className="sortable" style={resize.columnStyle(col.key)} onClick={() => sort.onSort(col.key)}>{col.label}{sort.sortColumn === col.key && <span className="sort-indicator">{sort.sortDirection === "desc" ? " ↓" : " ↑"}</span>}{resize.resizeHandle(col.key)}</th>)}<th>Result</th><th>Action</th></tr></thead>
        <tbody>
          {visibleRows.map((row) => {
            const key = `journey:${row.category}:${row.id}`;
            const rowKey = row.id || row.rawName;
            const hasChildren = Boolean(childrenByParent.get(rowKey)?.length);
            const expanded = playerAdmin_journeyFilterTerms.length ? hasChildren : Boolean(playerAdmin_expandedJourney[`${row.category}:${rowKey}`]);
            return <tr key={`${row.category}-${row.id}`}>
              <td className="playerAdmin_journeyName" style={{ ...resize.columnStyle("name"), paddingLeft: `${10 + row.depth * 18}px` }}>{hasChildren ? <button className="playerAdmin_expanderButton" type="button" aria-label={expanded ? "Collapse" : "Expand"} aria-expanded={expanded} onClick={() => playerAdmin_toggleJourney(`${row.category}:${rowKey}`)}>{expanded ? <Minus size={12} aria-hidden="true" /> : <Plus size={12} aria-hidden="true" />}</button> : <span className="playerAdmin_expanderSpacer" />}<span title={row.name}>{row.name}</span></td>
              <td style={resize.columnStyle("category")}>{row.category}</td>
              <td className="playerAdmin_shortCode" style={resize.columnStyle("id")}><code title={row.rawName || row.id} style={resize.columnStyle("id") ? { maxWidth: "100%" } : undefined}>{row.rawName || row.id}</code></td>
              <td className="playerAdmin_shortCode" style={resize.columnStyle("dependency")}>{row.dependency ? <code title={row.dependency} style={resize.columnStyle("dependency") ? { maxWidth: "100%" } : undefined}>{row.dependency}</code> : "Unknown"}</td>
              <td style={resize.columnStyle("status")}>{row.status}{row.pendingReward ? " / Pending Reward" : ""}</td>
              <td style={resize.columnStyle("tags")}>{row.category === "Tutorial" ? "-" : row.tags || 0}</td>
              <td className="playerAdmin_resultCell"><InlineActionResult result={playerAdmin_actionResult} resultKey={key} /></td>
              <td className="playerAdmin_actionCell">
                <div className="playerAdmin_actionCellInner">
                {journeyActionsAvailable(row.category) && !row.readOnly ? <>
                  <button disabled={!dbPlayerId || row.complete || playerAdmin_actionResult?.pending} onClick={() => playerAdmin_completeJourney(row)}>Complete</button>
                  <button disabled={!dbPlayerId || playerAdmin_actionResult?.pending} onClick={() => playerAdmin_resetJourney(row)}>Reset</button>
                </> : <span className="playerAdmin_note" title="The game manages related rewards, schematics, and tags.">Read-only</span>}
                </div>
              </td>
            </tr>;
          })}
          {!visibleRows.length && <tr><td colSpan={8}>{playerAdmin_journeyLoading ? "Loading journey data..." : emptyText}</td></tr>}
        </tbody>
      </table>
    </div>
    );
  };
  const playerAdmin_researchGroups: Record<string, string[]> = {
    "Water Discipline": ["Salvage Products", "Copper Products", "Iron Products", "Steel Products", "Aluminum Products", "Duraluminum Products", "Plastanium Products"],
    Combat: ["Salvage Products", "Copper Products", "Iron Products", "Steel Products", "Aluminum Products", "Duraluminum Products", "Plastanium Products"],
    Construction: ["Salvage Products", "Copper Products", "Iron Products", "Steel Products", "Aluminum Products", "Duraluminum Products", "Plastanium Products"],
    Exploration: ["Salvage Products", "Copper Products", "Iron Products", "Steel Products", "Aluminum Products", "Duraluminum Products", "Plastanium Products"],
    Vehicles: ["Copper Products", "Iron Products", "Steel Products", "Aluminum Products", "Duraluminum Products", "Plastanium Products"],
    Augmentations: ["Garment Augmentations", "Melee Weapon Augmentations", "Ranged Weapon Augmentations", "Generic Augmentations"],
    Uniques: ["Copper Products", "Iron Products", "Steel Products", "Aluminum Products", "Duraluminum Products", "Plastanium Products"]
  };
  // The rail follows the game's own strip: the Water Discipline tab button sits between Vehicles and Augmentations (the game
  // puts its tab between Vehicles and Augments). The console's main category of the same name
  // stays a button of its own, with a title that says which is which; once the tab holds the entries of the tab and the
  // category has nothing left in it, the category button is left out (and put back when it is chosen or not empty).
  const playerAdmin_researchRailOptions: Array<string | PlayerCategoryRailOption> = [];
  for (const category of Object.keys(playerAdmin_researchGroups)) {
    if (category === "Augmentations" && playerAdmin_researchHasTab) {
      playerAdmin_researchRailOptions.push({
        value: playerAdmin_researchTabButtonValue,
        label: playerAdmin_researchTabName,
        caption: "Water Discipline Tab",
        title: "The Water Discipline tab of the game's Research screen: its entries in sections, one card each",
        iconKey: RESEARCH_TAB_ICON_KEY
      });
    }
    if (category === playerAdmin_researchTabName && playerAdmin_researchHasTab) {
      const empty = !playerAdmin_researchRows.some((row) => playerAdmin_researchInCategory(row, category));
      if (empty && playerAdmin_researchCategory !== category) continue;
      playerAdmin_researchRailOptions.push({ value: category, label: category, caption: "Water Discipline Category", title: "The Water Discipline research category, not the game's Water Discipline tab (the button between Vehicles and Augmentations)" });
      continue;
    }
    playerAdmin_researchRailOptions.push(category);
  }
  const playerAdmin_skillTrees = PLAYER_ADMIN_SKILL_TREES;

  function playerAdmin_openSkillTreeToggles(school: string) {
    const trees = playerAdmin_skillTrees[school] || [];
    if (!trees.length) return;
    playerAdmin_setOpenToggles((current) => {
      const next = { ...current };
      for (const tree of trees) next[`skill_${school}_${tree.tree}`] = true;
      return next;
    });
  }

  async function playerAdmin_kickPlayer() {
    if (!(await confirmAction(`Kick ${playerName} from the server?`))) return;
    void playerAdmin_runAction("adminKick", `Kicking ${playerName}`, () => playerAdmin_runTask(() => playersApi.kick(actionPlayerId)), `${playerName} was kicked from the server.`, { actionType: "Kick Player", target: playerName, amount: "1" }, "danger");
  }

  // A saved block the relay hasn't got, or a whisper that didn't go out, is said, not hidden.
  function playerAdmin_voiceBlockOutcome(result: VoiceBlockResult, done: string) {
    if (!result.enforced) return { message: `${done} The relay's rules could not be updated, so it may not apply yet.` };
    if (result.notice === "failed") return { message: `${done} The whisper to the player failed and will be tried again.` };
    if (result.notice === "sent") return { message: `${done} They were told by whisper.` };
    return { message: `${done} They will be told by whisper when they are in game.` };
  }

  function playerAdmin_blockVoice(durationMinutes: VoiceBlockMinutes, reason: string) {
    playerAdmin_setVoiceBlockOpen(false);
    void playerAdmin_runAction("adminVoiceBlock", `Blocking ${playerName}'s voice`, async () => {
      const result = await voiceBlocksApi.block(dbPlayerId, durationMinutes, reason);
      onRefresh();
      return playerAdmin_voiceBlockOutcome(result, `${playerName}'s voice was blocked.`);
    }, `${playerName}'s voice was blocked.`, { actionType: "Block Voice", target: playerName, amount: durationMinutes === null ? "Until removed" : `${durationMinutes} min` }, "danger");
  }

  async function playerAdmin_unblockVoice() {
    if (!(await confirmAction(`Let ${playerName} speak over the voice relay again?`, { title: "Unblock Voice", confirmLabel: "Unblock Voice", details: [{ label: "Player", value: playerName, tone: "accent" }] }))) return;
    void playerAdmin_runAction("adminVoiceBlock", `Unblocking ${playerName}'s voice`, async () => {
      const result = await voiceBlocksApi.unblock(dbPlayerId);
      onRefresh();
      return result.wasBlocked ? playerAdmin_voiceBlockOutcome(result, `${playerName}'s voice was unblocked.`) : { message: `${playerName}'s voice wasn't blocked.` };
    }, `${playerName}'s voice was unblocked.`, { actionType: "Unblock Voice", target: playerName, amount: "1" });
  }

  // Teleport needs a destination, so the summary's Teleport button opens the
  // Admin tab's teleport controls rather than running anything itself.
  function playerAdmin_openTeleport() {
    playerAdmin_teleportScrollPending.current = true;
    playerAdmin_setActiveTab("Admin");
    playerAdmin_setTeleportFocusKey((key) => key + 1);
  }

  const playerAdmin_summaryActions = <>
    <button type="button" onClick={playerAdmin_openTeleport}>Teleport</button>
    <button type="button" className="danger" disabled={!playerAdmin_canRunLiveAction || playerAdmin_actionResult?.pending} onClick={() => void playerAdmin_kickPlayer()}>Kick Player</button>
    <InlineActionResult result={playerAdmin_actionResult} resultKey="adminKick" />
  </>;

  return (
    <section className="playerAdmin_container" aria-label="Player admin layout">
      {playerAdmin_voiceBlockOpen && <VoiceBlockDialog playerName={playerName} onClose={() => playerAdmin_setVoiceBlockOpen(false)} onSubmit={playerAdmin_blockVoice} />}
      <div className="playerAdmin_dossier">
      <div className="playerAdmin_navigation">
        <button type="button" className="playerAdmin_back" onClick={onClose}>
          <ArrowLeft size={18} aria-hidden="true" />
          <span>Back to Players</span>
        </button>
        <div className="playerAdmin_sectionMenu" onKeyDown={(event) => { if (event.key === "Escape") playerAdmin_closeSectionMenu(); }}>
        <button ref={playerAdmin_sectionToggleRef} type="button" className="playerAdmin_sectionToggle" aria-expanded={playerAdmin_sectionMenuOpen} aria-controls="player-admin-sections" onClick={() => playerAdmin_setSectionMenuOpen((current) => !current)}>
          {PlayerAdmin_activeSectionIcon && <PlayerAdmin_activeSectionIcon size={18} aria-hidden="true" />}
          <span className="playerAdmin_sectionToggleText"><small>Section</small> <span>{playerAdmin_activeTab}</span></span>
          {playerAdmin_sectionMenuOpen ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
        </button>
        <nav id="player-admin-sections" className={`playerAdmin_tabs playerAdmin_sideNav${playerAdmin_sectionMenuOpen ? " open" : ""}`} role="group" aria-label="Player admin sections">{PLAYER_ADMIN_TAB_GROUPS.map(({ group, tabs }) => <div className="playerAdmin_sideNavGroup" key={group}>
          <span className="playerAdmin_sideNavLabel" aria-hidden="true">{group}</span>
          {tabs.map((playerAdmin_tab) => {
            const TabIcon = playerAdmin_tab.icon;
            return <button key={playerAdmin_tab.label} aria-pressed={playerAdmin_activeTab === playerAdmin_tab.label} className={playerAdmin_activeTab === playerAdmin_tab.label ? "active" : ""} onClick={() => { playerAdmin_closeSectionMenu(); playerAdmin_openSection(playerAdmin_tab.label); }}><TabIcon size={17} aria-hidden="true" /><span>{playerAdmin_tab.label}</span></button>;
          })}
        </div>)}</nav>
        </div>
      </div>
      <div className="playerAdmin_dossierMain">
      <PlayerSummary detail={detail} fallback={fallback} dbPlayerId={dbPlayerId} refreshKey={playerAdmin_summaryRefreshKey} onRepairFactionReputation={playerAdmin_repairFactionReputation} factionRepairDisabled={!dbPlayerId || playerAdmin_isOnline} factionRepairResult={playerAdmin_actionResult?.key === "repairFactionReputation" ? playerAdmin_actionResult : null} actions={playerAdmin_summaryActions} />
      <div ref={playerAdmin_sectionTopRef} className="playerAdmin_sectionTop" aria-hidden="true" />
      {playerAdmin_activeSection && <PlayerSectionHeader section={playerAdmin_activeSection} status={playerStatus} />}
      {playerAdmin_activeTab === "Character" && <div className="playerAdmin_content">
        {playerAdmin_toggleBox("quick_rewards", "Quick Rewards", <div className="playerAdmin_section playerAdmin_quickRewardsSection">
          <div className="playerAdmin_quickButtonRow">
              <button disabled={!playerAdmin_canRunLiveAction || playerAdmin_actionResult?.pending} onClick={() => playerAdmin_runAction("water", `Giving water to ${playerName}`, () => playerAdmin_runTask(() => playersApi.giveItemId(actionPlayerId, { itemId: "WaterPack_Consumable", quantity: 10, durability: 1 })), `${playerName} received water.`, { actionType: "Give Water", target: playerName, amount: "10" })}>Give Water</button>
              <button disabled={!playerAdmin_canRunLiveAction || playerAdmin_actionResult?.pending} onClick={() => playerAdmin_runAction("refill", `Refilling ${playerName}'s container`, () => playerAdmin_runTask(() => playersApi.refillWater(actionPlayerId)), `${playerName}'s container was filled successfully.`, { actionType: "Refill Container", target: playerName, amount: "1" })}>Refill Container</button>
              <div className="playerAdmin_quickButtonResult">
                {playerAdmin_actionResult?.key === "refill"
                  ? <InlineActionResult result={playerAdmin_actionResult} resultKey="refill" />
                  : playerAdmin_actionResultOrNote("water", "The player must be online.")}
              </div>
          </div>
          {playerAdmin_actionRow("xp", "Give XP", <input type="number" min="1" step="1" value={playerAdmin_xpForm.quantity} onChange={(event) => playerAdmin_xpForm.setQuantity(event.target.value)} />, "Give", () => void playerAdmin_xpForm.submitQuantity((amount) => playerAdmin_runAction("xp", `Giving ${amount} XP to ${playerName}`, () => playerAdmin_runTask(() => playersApi.addXp(actionPlayerId, amount)), `${playerName} received ${amount} XP.`, { actionType: "Give XP", target: playerName, amount: String(amount) })), playerAdmin_xpForm.quantityValue === null || playerAdmin_xpForm.submitting || !playerAdmin_canRunLiveAction, "The player must be online.")}
          {playerAdmin_actionRow("currency", "Give Currency", <><select value={playerAdmin_currencyType} onChange={(event) => {
                playerAdmin_setCurrencyType(event.target.value);
                playerAdmin_currencyForm.reset();
              }}>{playerAdmin_currencyOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select><input type="number" min="1" step="1" value={playerAdmin_currencyForm.quantity} onChange={(event) => playerAdmin_currencyForm.setQuantity(event.target.value)} /></>, "Give", () => void playerAdmin_currencyForm.submitQuantity(async (amount, isCurrent) => {
                const succeeded = await playerAdmin_runAction("currency", `Giving ${amount} ${playerAdmin_selectedCurrency.label} to ${playerName}`, () => playerAdmin_withSummaryRefresh(() => playersApi.addCurrency(dbPlayerId, { currencyId: playerAdmin_selectedCurrency.id, amount: amount, confirmation: "ADD CURRENCY" })), `${playerName}'s ${playerAdmin_selectedCurrency.label} was updated. Relog required.`, { actionType: `Give ${playerAdmin_selectedCurrency.label}`, target: playerName, amount: String(amount) });
                if (succeeded && isCurrent()) playerAdmin_setCurrencyType("0");
                return succeeded;
              }), playerAdmin_currencyForm.quantityValue === null || playerAdmin_currencyForm.submitting || !dbPlayerId, "A relog is required to see the change.")}
          {playerAdmin_actionRow("ice", <span className="playerAdmin_labelWithInfo"><span>Give Ice</span><InfoTooltip id="give-ice-help" label="About Give Ice">Ice is not a wallet currency like Solari. In the game it is the Processed Ice item (stacks up to 5000), so this gives that item to the player&apos;s inventory, the same as choosing Processed Ice under Give Items.</InfoTooltip></span>, <input type="number" min="1" step="1" value={playerAdmin_iceForm.quantity} onChange={(event) => playerAdmin_iceForm.setQuantity(event.target.value)} />, "Give", () => void playerAdmin_giveIce(), !playerAdmin_canRunLiveAction || playerAdmin_iceForm.quantityValue === null || playerAdmin_iceForm.submitting, "The player must be online.")}
          {playerAdmin_actionRow("intel", <span className="playerAdmin_labelWithInfo"><span>Give Intel</span><InfoTooltip id="give-intel-help" label="About Give Intel">Adds available Intel while the player is offline and never exceeds the game&apos;s spendable cap. It does not purchase or unlock Research entries. The player should join after the grant before spending it.</InfoTooltip></span>, <input type="number" min="1" step="1" value={playerAdmin_intelForm.quantity} onChange={(event) => playerAdmin_intelForm.setQuantity(event.target.value)} />, "Give", () => void playerAdmin_intelForm.submitQuantity((amount) => playerAdmin_runAction("intel", `Giving ${amount} Intel to ${playerName}`, () => playerAdmin_withSummaryRefresh(() => playersApi.addIntel(dbPlayerId, { amount: amount, confirmation: "ADD INTEL" })), `${playerName}'s Intel was updated and will load on next join.`, { actionType: "Give Intel", target: playerName, amount: String(amount) })), playerAdmin_intelForm.quantityValue === null || playerAdmin_intelForm.submitting || !dbPlayerId || playerAdmin_isOnline, "The player must be offline for this database edit.")}
          {playerAdmin_faction && playerAdmin_actionRow("faction", <span className="playerAdmin_labelWithInfo"><span>Give Faction Reputation</span><InfoTooltip id="faction-reputation-help" label="About Faction Reputation">Faction Reputation affects rank, but Ranks 1–5 also require faction story progression. The player must be offline so the reputation used by vendors can be updated safely.</InfoTooltip></span>, <input type="number" min="1" step="1" max="12474" value={playerAdmin_factionForm.quantity} onChange={(event) => playerAdmin_factionForm.setQuantity(event.target.value)} />, "Give", () => void playerAdmin_factionForm.submitQuantity((amount) => playerAdmin_runAction("faction", `Giving ${amount} ${playerAdmin_faction.name} reputation to ${playerName}`, () => playerAdmin_withSummaryRefresh(() => playersApi.addFactionReputation(dbPlayerId, { factionId: playerAdmin_faction.id, amount: amount, confirmation: "ADD FACTION REPUTATION" })), `${playerName}'s faction reputation and vendor access were synchronized. Estimated rank may be limited by unfinished faction story progression.`, { actionType: "Give Faction Reputation", target: playerAdmin_faction.name, amount: String(amount) })), playerAdmin_factionForm.quantityValue === null || playerAdmin_factionForm.submitting || !dbPlayerId || playerAdmin_isOnline, "The player must be offline for this database edit.")}
        </div>)}
         <div className={`playerAdmin_toggle ${playerAdmin_openToggles.give_items ? "open" : ""}`}><button className="playerAdmin_toggleHeader" onClick={() => playerAdmin_toggle("give_items")}>{playerAdmin_openToggles.give_items ? <ChevronUp size={18} /> : <ChevronDown size={18} />}<span>Give Items</span></button>{playerAdmin_openToggles.give_items && <div className="playerAdmin_toggleBody"><div className="playerAdmin_section"><ItemCatalogSelector selected={playerAdmin_selectedItem} onSelect={playerAdmin_chooseItem} /><div className="playerAdmin_itemActionStack"><div className="playerAdmin_itemInputLine"><span className="playerAdmin_actionLabel playerAdmin_itemSelectedLabel">Selected Item</span><label className="playerAdmin_itemNumberField">Quantity<input className="package-item-quantity-input" type="number" min="1" step="1" aria-invalid={Boolean(playerAdmin_selectedItem && playerAdmin_giveForm.quantityError)} value={playerAdmin_quantity} onChange={(event) => playerAdmin_setQuantity(event.target.value)} /></label><label className="playerAdmin_itemNumberField">Grade<ItemGradeSelect disabled={playerAdmin_selectedItem?.takesGrade === false} value={playerAdmin_selectedItem?.takesGrade === false ? "0" : playerAdmin_grade} minGrade={catalogItemMinimumGrade(playerAdmin_selectedItem)} onChange={playerAdmin_setGrade} /></label>{playerAdmin_filteredAugments.length > 0 && <><div className="playerAdmin_itemNumberField"><span>Augments</span><AugmentDropdown options={playerAdmin_displayAugments} value={playerAdmin_selectedAugments} maxSelected={playerAdmin_augmentLimit(playerAdmin_itemName, playerAdmin_itemId, playerAdmin_selectedItem?.category, playerAdmin_selectedItem?.source)} onChange={(selected) => playerAdmin_setSelectedAugments(selected.slice(0, playerAdmin_augmentLimit(playerAdmin_itemName, playerAdmin_itemId, playerAdmin_selectedItem?.category, playerAdmin_selectedItem?.source)))} /></div><label className="playerAdmin_itemNumberField">Aug. Grade<ItemGradeSelect value={playerAdmin_augmentGradeValue} minGrade={1} disabled={playerAdmin_selectedAugments.length === 0} emptyWhenDisabled onChange={playerAdmin_setAugmentGradeValue} /></label></>}<div className="playerAdmin_actionRow playerAdmin_itemActionRow"><button disabled={!playerAdmin_canGiveSelectedItems || playerAdmin_actionResult?.pending || playerAdmin_giveForm.submitting} onClick={() => void playerAdmin_giveMultipleItems()}>{playerAdmin_multiList.length ? "Give Package" : "Give Item"}</button><button disabled={!playerAdmin_selectedItem || Boolean(playerAdmin_giveForm.quantityError)} onClick={playerAdmin_addSelectedItem}>Add Item</button><InlineActionResult result={playerAdmin_actionResult} resultKey="giveMultiple" /></div></div>{playerAdmin_augmentUnavailable && playerAdmin_filteredAugments.length === 0 && <p className="action-help-note" role="status">{playerAdmin_augmentUnavailable}</p>}{playerAdmin_selectedItem && playerAdmin_giveForm.quantityError && <p className="danger-note" role="alert">{playerAdmin_giveForm.quantityError}</p>}<p className="action-help-note">Give Item keeps your selection for another grant. Add Item queues it and clears the form. A Grade 0 physical schematic requires an online player. Give pre-augmented items while the player is offline.</p></div>
          {playerAdmin_multiList.length ? <div className="table-wrap package-items-table playerAdmin_itemsTable"><table><thead><tr><th>Preview</th><th>Item Name</th><th>Item ID</th><th>Quantity</th><th>Grade</th><th>Augments</th><th>Aug. Grade</th><th>Actions</th></tr></thead><tbody>{playerAdmin_multiList.map((item, index) => {
            const editing = playerAdmin_editedItem === item;
            return <tr key={`${item.itemName || item.itemId}-${index}`}><td><PackageItemPreview item={item} /></td><td>{catalogItemName(item)}</td><td>{catalogItemId(item)}</td><td>{editing ? <input className="package-item-quantity-input" type="number" min="1" value={playerAdmin_itemEditDraft.quantity} onChange={(event) => playerAdmin_setItemEditDraft({ ...playerAdmin_itemEditDraft, quantity: event.target.value })} /> : item.quantity}</td><td>{editing ? <ItemGradeSelect disabled={item.takesGrade === false} value={item.takesGrade === false ? "0" : playerAdmin_itemEditDraft.grade} minGrade={catalogItemMinimumGrade(item)} onChange={(grade) => playerAdmin_setItemEditDraft({ ...playerAdmin_itemEditDraft, grade })} /> : itemGrade(item)}</td><td style={{ fontSize: "11px" }}><span className="package-augment-summary">{(item.augments && item.augments.length > 0) ? item.augments.map((augId) => { const found = playerAdmin_augmentCatalog.find((a) => a.id === augId); return found ? found.name : augId; }).join(", ") : "—"}</span></td><td>{item.augments?.length ? (editing ? <ItemGradeSelect value={playerAdmin_itemEditDraft.augmentGrade} minGrade={1} onChange={(augmentGrade) => playerAdmin_setItemEditDraft({ ...playerAdmin_itemEditDraft, augmentGrade })} /> : (item.augmentQuality ?? 1)) : "—"}</td><td className="package-actions-cell"><div className="service-actions">{editing ? <><button disabled={!playerAdmin_editQuantity.ok} onClick={() => playerAdmin_saveQueuedItem()}>Save</button><button onClick={() => playerAdmin_setEditedItem(null)}>Cancel</button></> : <button onClick={() => playerAdmin_editQueuedItem(index)}>Edit</button>}<button className="danger" onClick={() => { playerAdmin_giveForm.touch(); playerAdmin_setMultiList(playerAdmin_multiList.filter((_, itemIndex) => itemIndex !== index)); }}>Remove</button></div></td></tr>;
          })}</tbody></table></div> : null}
        </div></div>}</div>
        {playerAdmin_toggleBox("character_inventory", `Inventory (${playerAdmin_inventoryAllRows.length})`, <><div className="playerAdmin_invGroupTabs" role="group" aria-label="Inventory type"><button type="button" className={`playerAdmin_invGroupTab ${playerAdmin_inventoryGroup === "backpack" ? "active" : ""}`} aria-pressed={playerAdmin_inventoryGroup === "backpack"} onClick={() => playerAdmin_setInventoryGroup("backpack")}>Backpack <span className="playerAdmin_invGroupCount">{playerAdmin_backpackRows.length}</span></button><button type="button" className={`playerAdmin_invGroupTab ${playerAdmin_inventoryGroup === "character" ? "active" : ""}`} aria-pressed={playerAdmin_inventoryGroup === "character"} onClick={() => playerAdmin_setInventoryGroup("character")}>Character <span className="playerAdmin_invGroupCount">{playerAdmin_characterGearRows.length}</span></button><button type="button" className={`playerAdmin_invGroupTab ${playerAdmin_inventoryGroup === "loadout" ? "active" : ""}`} aria-pressed={playerAdmin_inventoryGroup === "loadout"} onClick={() => playerAdmin_setInventoryGroup("loadout")}>Loadout <span className="playerAdmin_invGroupCount">{playerAdmin_loadoutRows.length}</span></button><button type="button" className={`playerAdmin_invGroupTab ${playerAdmin_inventoryGroup === "schematics" ? "active" : ""}`} aria-pressed={playerAdmin_inventoryGroup === "schematics"} onClick={() => playerAdmin_setInventoryGroup("schematics")}>Unique schematics <span className="playerAdmin_invGroupCount">{playerAdmin_schematicRows.length}</span></button></div><div className="playerAdmin_boxHeaderLine playerAdmin_filterHeaderLine"><p>A relog is required to see the change.</p><div className="playerAdmin_filterToolsRow">{playerAdmin_inventoryFilterTerms.length ? <span className="playerAdmin_note">{playerAdmin_filteredInventoryRows.length} of {playerAdmin_inventoryGroupRows.length}</span> : null}<input className="playerAdmin_filterTextInput" value={playerAdmin_inventoryFilter} onChange={(event) => playerAdmin_setInventoryFilter(event.target.value)} placeholder="Filter by name, item ID, or template" aria-label="Filter Inventory" />{playerAdmin_inventoryFilter && <button type="button" onClick={() => playerAdmin_setInventoryFilter("")}>Clear</button>}</div></div><PlayerDetailTab playerId={dbPlayerId} data={playerAdmin_inventoryData} rows={playerAdmin_filteredInventoryRows} variant={playerAdmin_inventoryGroup === "schematics" ? "schematics" : "standard"} emptyMessage={playerAdmin_inventoryFilterTerms.length ? "No inventory items match this filter." : "No inventory items were found."} onReload={playerAdmin_loadInventoryRows} onError={onError} confirmAction={confirmAction} formatMutationResult={formatMutationResult} playerIsOnline={playerAdmin_isOnline} onActionLog={(actionType, target, amount, notes) => playerAdmin_addLog(actionType, target, amount, notes)} /></>)}
        {playerAdmin_toggleBox("character_log", "Character Action Log", <div className="playerAdmin_logSection">{playerAdmin_characterLog.length > 0 && <div className="action-row admin-history-actions"><button onClick={() => playerAdmin_setCharacterLog([])}>Clear</button></div>}{playerAdmin_characterLog.length ? playerAdmin_table(["Date / Time", "Admin", "Action Type", "Target", "Amount", "Notes"], playerAdmin_characterLog) : <p>No character actions have been recorded in this layout yet.</p>}</div>)}
      </div>}
      {playerAdmin_activeTab === "Crafting" && (
        <div className="playerAdmin_content">
          <section className="playerAdmin_box">
            <h4>Crafting Schematics</h4>
            <div className="playerAdmin_boxHeaderLine playerAdmin_filterHeaderLine">
              <p>Recipe unlocks require the player to be offline. The Grade shown is the recipe grade found in the game database.</p>
            </div>
            <div className="playerAdmin_filterRow playerAdmin_filterActionLine">
              <div className="playerAdmin_filterToolsRow">
                <input className="playerAdmin_filterTextInput" value={playerAdmin_craftingFilter} onChange={(event) => playerAdmin_setCraftingFilter(event.target.value)} placeholder="Filter by name, recipe ID, source, or category" aria-label="Filter Crafting Schematics" />
                {playerAdmin_craftingFilter && <button type="button" onClick={() => playerAdmin_setCraftingFilter("")}>Clear</button>}
                <span className="playerAdmin_note">{playerAdmin_craftingFilterTerms.length ? `${playerAdmin_filteredCraftingRows.length} of ${playerAdmin_craftingCategoryFilteredRows.length}` : playerAdmin_craftingCategoryFilteredRows.length} Schematic{(playerAdmin_craftingFilterTerms.length ? playerAdmin_filteredCraftingRows.length : playerAdmin_craftingCategoryFilteredRows.length) === 1 ? "" : "s"} Detected</span>
              </div>
              <div className="playerAdmin_filterActionsRight">
                <button disabled={!dbPlayerId || playerAdmin_craftingLoading} onClick={() => playerAdmin_loadCraftingRecipes()}>{playerAdmin_craftingLoading ? "Loading..." : "Reload"}</button>
              </div>
            </div>
            <PlayerCategoryIconRail
              options={playerAdmin_craftingCategories}
              value={playerAdmin_craftingCategory}
              onChange={playerAdmin_setCraftingCategory}
              includeAll={false}
            />
            {playerAdmin_craftingError ? <p className="playerAdmin_note danger">{playerAdmin_craftingError}</p> : playerAdmin_craftingTable}
          </section>
        </div>
      )}
      {playerAdmin_activeTab === "Research" && (
        <div className="playerAdmin_content">
          <section className="playerAdmin_box">
            <h4>Research Schematics</h4>
            <div className="playerAdmin_boxHeaderLine playerAdmin_filterHeaderLine">
              <p>Research unlocks require the player to be offline and add the linked build recipe. Existing incomplete unlocks show Repair Unlock. Group markers are informational; unlock their individual Recipe or Building entries.</p>
            </div>
            <div className="playerAdmin_filterRow playerAdmin_filterActionLine">
              <div className="playerAdmin_filterToolsRow">
                <input className="playerAdmin_filterTextInput" value={playerAdmin_researchFilter} onChange={(event) => playerAdmin_setResearchFilter(event.target.value)} placeholder={playerAdmin_researchTabView ? "Filter by name, item key or piece" : "Filter by name, item key, type, or product group"} aria-label={playerAdmin_researchTabView ? "Filter Research Cards" : "Filter Research Schematics"} />
                {playerAdmin_researchFilter && <button type="button" onClick={() => playerAdmin_setResearchFilter("")}>Clear</button>}
                {playerAdmin_researchTabView
                  ? <>
                    <span className="playerAdmin_note">{playerAdmin_researchFilterTerms.length ? `${playerAdmin_researchCardsShown.length} of ${playerAdmin_researchCards.length}` : playerAdmin_researchCards.length} Research Cards Detected</span>
                    <span className="playerAdmin_note">{playerAdmin_researchCards.filter((card) => card.learned).length} Purchased</span>
                  </>
                  : <span className="playerAdmin_note">{playerAdmin_researchFilterTerms.length ? `${playerAdmin_filteredResearchRows.length} of ${playerAdmin_researchCategoryFilteredRows.length}` : playerAdmin_researchCategoryFilteredRows.length} Research Entr{(playerAdmin_researchFilterTerms.length ? playerAdmin_filteredResearchRows.length : playerAdmin_researchCategoryFilteredRows.length) === 1 ? "y" : "ies"} Detected</span>}
              </div>
              <div className="playerAdmin_filterActionsRight">
                {playerAdmin_researchCategory && !playerAdmin_researchTabView && <select value={playerAdmin_productGroup} onChange={(playerAdmin_event) => playerAdmin_setProductGroup(playerAdmin_event.target.value)}><option value="">All Product Groups</option>{playerAdmin_researchGroups[playerAdmin_researchCategory].map((playerAdmin_option) => <option key={playerAdmin_option}>{playerAdmin_option}</option>)}</select>}
                <button disabled={!dbPlayerId || playerAdmin_researchLoading} onClick={() => playerAdmin_loadResearchItems()}>{playerAdmin_researchLoading ? "Loading..." : "Reload"}</button>
              </div>
            </div>
            <PlayerCategoryIconRail
              options={playerAdmin_researchRailOptions}
              value={playerAdmin_researchCategory}
              onChange={(nextCategory) => {
                playerAdmin_setResearchCategory(nextCategory);
                playerAdmin_setProductGroup("");
              }}
              allLabel="All Categories"
            />
            {playerAdmin_researchError
              ? <p className="playerAdmin_note danger">{playerAdmin_researchError}</p>
              : playerAdmin_researchTabView
                ? <ResearchTabCardsView
                    cards={playerAdmin_researchCards}
                    sections={playerAdmin_researchTabInfo?.sections || []}
                    filterTerms={playerAdmin_researchFilterTerms}
                    canAct={Boolean(dbPlayerId) && !playerAdmin_busyActionKey}
                    busyKey={playerAdmin_busyActionKey}
                    onUnlock={(card) => void playerAdmin_unlockResearchCard(card)}
                    renderResult={(resultKey) => <><InlineActionResult result={playerAdmin_actionResult} resultKey={`research:${resultKey}`} /><ResearchCardResult result={playerAdmin_researchCardResult} resultKey={resultKey} /></>}
                    announcement={playerAdmin_researchCardResult ? playerAdmin_researchCardResult.lines.join(" ") : playerAdmin_actionResult?.key.startsWith("research:") ? playerAdmin_actionResult.text : ""}
                    focusRequest={playerAdmin_researchFocus}
                  />
                : playerAdmin_researchTable}
          </section>
        </div>
      )}
      {playerAdmin_activeTab === "Building Sets" && <BuildingUnlocksTab dbPlayerId={dbPlayerId} playerName={playerName} confirmAction={confirmAction} onActionLog={playerAdmin_addLog} />}
      {playerAdmin_activeTab === "Customizations" && <CustomizationsTab key={dbPlayerId} dbPlayerId={dbPlayerId} playerName={playerName} confirmAction={confirmAction} onActionLog={playerAdmin_addLog} />}
      {playerAdmin_activeTab === "Skills" && (
        <div className="playerAdmin_content">
          <section className="playerAdmin_box">
            <h4>Skill Point Controls</h4>
            {playerAdmin_actionRow("skillPoints", "Set Skill Points", <input className="playerAdmin_skillPointsInput" type="number" min="0" value={playerAdmin_skillPointsAmount} onChange={(event) => playerAdmin_setSkillPointsAmount(event.target.value)} />, "Set", () => playerAdmin_runAction("skillPoints", `Setting ${playerName}'s skill points to ${Number(playerAdmin_skillPointsAmount) || 0}`, () => playerAdmin_runTask(() => playersApi.setSkillPoints(actionPlayerId, Number(playerAdmin_skillPointsAmount) || 0)), `${playerName}'s skill points were updated.`, { actionType: "Set Skill Points", target: playerName, amount: String(Number(playerAdmin_skillPointsAmount) || 0) }), !playerAdmin_canRunLiveAction, "The player must be online.")}
          </section>
          <section className="playerAdmin_box">
            <h4>Skill Browser</h4>
            <div className="playerAdmin_boxHeaderLine">
              <p>{playerAdmin_canRunLiveAction ? "Use Restore Starter Skills after a progression reset leaves the starting tree locked." : "The player must be online to change skills or restore starter skills."}</p>
              <div className="playerAdmin_filterRow playerAdmin_filterRowRight">
                <span className="playerAdmin_note">{playerAdmin_skillChangeCount} Unsaved Change{playerAdmin_skillChangeCount === 1 ? "" : "s"}</span>
                <button disabled={!playerAdmin_canRunLiveAction || !playerAdmin_starterSkillPreset || playerAdmin_actionResult?.pending} onClick={() => playerAdmin_restoreStarterSkills()}>Restore Starter Skills</button>
                <button disabled={playerAdmin_skillCatalogLoading || playerAdmin_skillBaselineLoading} onClick={() => playerAdmin_reloadSkills()}>{playerAdmin_skillCatalogLoading || playerAdmin_skillBaselineLoading ? "Loading..." : "Reload"}</button>
                <InlineActionResult result={playerAdmin_actionResult} resultKey="starterSkills" />
              </div>
            </div>
            <PlayerCategoryIconRail
              options={Object.keys(playerAdmin_skillTrees)}
              value={playerAdmin_skillSchool}
              onChange={(school) => {
                playerAdmin_setSkillSchool(school);
                playerAdmin_openSkillTreeToggles(school);
              }}
              emptyLabel="Select Skill School"
              includeAll={false}
            />
            {playerAdmin_skillCatalogError && <p className="playerAdmin_note danger">{playerAdmin_skillCatalogError}</p>}
            {playerAdmin_skillBaselineError && <p className="playerAdmin_note danger">{playerAdmin_skillBaselineError}</p>}
            {playerAdmin_skillSchool && <div className="playerAdmin_section"><h5 className="playerAdmin_skillSchoolHeading"><SkillPicture src={schoolPicturePath(playerAdmin_skillSchool)} alt="" size="school" />{playerAdmin_skillSchool}</h5>{playerAdmin_skillTrees[playerAdmin_skillSchool].map((playerAdmin_tree) => playerAdmin_toggleBox(`skill_${playerAdmin_skillSchool}_${playerAdmin_tree.tree}`, playerAdmin_tree.tree, playerAdmin_tree.cards.length ? playerAdmin_skillCards(playerAdmin_skillSchool, playerAdmin_tree.cards) : <p>Leave empty for now.</p>))}{playerAdmin_skillChangeCount > 0 && <div className="playerAdmin_saveBar"><button disabled={!playerAdmin_canRunLiveAction || playerAdmin_actionResult?.pending} onClick={() => playerAdmin_saveSkillChanges()}>Save</button><button disabled={playerAdmin_actionResult?.pending} onClick={() => playerAdmin_discardSkillChanges()}>Discard</button><InlineActionResult result={playerAdmin_actionResult} resultKey="skillSave" /></div>}</div>}
          </section>
        </div>
      )}
      {playerAdmin_activeTab === "Specialization" && (
        <div className="playerAdmin_content">
          <SpecializationTab
            dbPlayerId={dbPlayerId}
            playerName={playerName}
            isOnline={playerAdmin_isOnline}
            onError={onError}
            confirmAction={confirmAction}
            onSkillBaselineChange={(baseline) => {
              playerAdmin_setSkillBaseline(baseline);
              playerAdmin_setSkillChanges({});
            }}
            onActionLog={(actionType, target, amount, notes) => playerAdmin_addLog(actionType, target, amount, notes)}
          />
        </div>
      )}
      {playerAdmin_activeTab === "Journey" && <div className="playerAdmin_content"><section className="playerAdmin_box"><h4>Journey Browser</h4><div className="playerAdmin_boxHeaderLine playerAdmin_filterHeaderLine"><p>Journey changes require the player to be fully offline and take effect on the next login. Reset keeps rewards already granted and cannot recreate a consumed Contract item.</p><div className="playerAdmin_filterToolsRow"><input className="playerAdmin_filterTextInput" value={playerAdmin_journeyFilter} onChange={(event) => playerAdmin_setJourneyFilter(event.target.value)} placeholder="Filter by name, ID, status, or dependency" aria-label="Filter Journey Browser" />{playerAdmin_journeyFilter && <button type="button" onClick={() => playerAdmin_setJourneyFilter("")}>Clear</button>}<span className="playerAdmin_note">{playerAdmin_journeyFilterTerms.length ? `${playerAdmin_filteredJourneyEntryCount} of ${playerAdmin_journeyEntryCount}` : playerAdmin_journeyEntryCount} Journey Entr{(playerAdmin_journeyFilterTerms.length ? playerAdmin_filteredJourneyEntryCount : playerAdmin_journeyEntryCount) === 1 ? "y" : "ies"} Detected</span></div></div>{playerAdmin_journeyError && <p className="playerAdmin_note danger">{playerAdmin_journeyError}</p>}<PlayerCategoryIconRail options={playerAdmin_journeyRailOptions} value={playerAdmin_journeyCategory} onChange={(category) => { playerAdmin_setJourneyCategory(category); if (category) playerAdmin_setOpenToggles((current) => ({ ...current, [`journey_${category}`]: true })); }} />{(!playerAdmin_journeyCategory || playerAdmin_journeyCategory === "story") && playerAdmin_toggleBox("journey_story", `Story (${playerAdmin_filteredJourneyRows.story.length}${playerAdmin_journeyFilterTerms.length ? `/${playerAdmin_journeyRows.story.length}` : ""})`, playerAdmin_journeyTable(playerAdmin_filteredJourneyRows.story, playerAdmin_journeyFilterTerms.length ? "No story entries match this filter." : "No story entries were found.", playerAdmin_journeySortStory, playerAdmin_journeyResizeStory))}{(!playerAdmin_journeyCategory || playerAdmin_journeyCategory === "contract") && playerAdmin_toggleBox("journey_contract", `Contracts (${playerAdmin_filteredJourneyRows.contract.length}${playerAdmin_journeyFilterTerms.length ? `/${playerAdmin_journeyRows.contract.length}` : ""})`, playerAdmin_journeyTable(playerAdmin_filteredJourneyRows.contract, playerAdmin_journeyFilterTerms.length ? "No contract entries match this filter." : "No contract entries were found.", playerAdmin_journeySortContract, playerAdmin_journeyResizeContract))}{(!playerAdmin_journeyCategory || playerAdmin_journeyCategory === "codex") && playerAdmin_toggleBox("journey_codex", `Codex (${playerAdmin_filteredJourneyRows.codex.length}${playerAdmin_journeyFilterTerms.length ? `/${playerAdmin_journeyRows.codex.length}` : ""})`, playerAdmin_journeyTable(playerAdmin_filteredJourneyRows.codex, playerAdmin_journeyFilterTerms.length ? "No codex entries match this filter." : "No codex entries were found.", playerAdmin_journeySortCodex, playerAdmin_journeyResizeCodex))}{(!playerAdmin_journeyCategory || playerAdmin_journeyCategory === "tutorial") && playerAdmin_toggleBox("journey_tutorial", `Tutorial (${playerAdmin_filteredJourneyRows.tutorial.length}${playerAdmin_journeyFilterTerms.length ? `/${playerAdmin_journeyRows.tutorial.length}` : ""})`, playerAdmin_journeyTable(playerAdmin_filteredJourneyRows.tutorial, playerAdmin_journeyFilterTerms.length ? "No tutorial entries match this filter." : "No tutorial entries were found.", playerAdmin_journeySortTutorial, playerAdmin_journeyResizeTutorial))}</section></div>}
      {playerAdmin_activeTab === "Combat" && <div className="playerAdmin_content"><section className="playerAdmin_box">{Number(playerAdmin_profile.player_controller_id) > 0 ? <CombatPanel controllerId={String(playerAdmin_profile.player_controller_id)} playerName={playerName} hideTitle /> : <p className="empty">Combat history is not available for this character.</p>}</section></div>}
      {playerAdmin_activeTab === "Blueprints" && <div className="playerAdmin_content"><section className="playerAdmin_box"><h4 className="sr-only">Blueprints</h4><BlueprintsPanel dbPlayerId={dbPlayerId} playerName={playerName} onError={onError} confirmAction={confirmAction} /></section></div>}
      {playerAdmin_activeTab === "Bases" && <div className="playerAdmin_content"><Suspense fallback={<section className="playerAdmin_box"><div className="loading-panel"><span className="spinner" aria-hidden="true" /><strong className="loading-dots">Loading Bases</strong></div></section>}><PlayerBasesPanel key={dbPlayerId} playerId={dbPlayerId} playerName={playerName} embedded onError={onError} confirmAction={confirmAction} restartGate={restartGate} formatMutationResult={formatMutationResult} /></Suspense>{/* Picked-up bases sit with the player's bases rather than in a 13th tab. */}<BaseBackupsView key={`backups-${dbPlayerId}`} playerId={dbPlayerId} playerName={playerName} playerOnline={playerAdmin_isOnline} embedded onError={onError} confirmAction={confirmAction} /></div>}
      {playerAdmin_activeTab === "Vehicles" && <PlayerVehiclesTab playerId={dbPlayerId} playerName={playerName} confirmAction={confirmAction} />}
      {playerAdmin_activeTab === "Admin" && <div className="playerAdmin_content"><section className="playerAdmin_box"><h4>Player Admin Actions</h4><p>Use this area for player maintenance and high-impact admin actions. Some actions require the player to be online, while database repairs require the player to be offline.</p><PlayerFactionAssignment playerId={dbPlayerId} playerName={playerName} currentFaction={String(playerAdmin_profile.faction || "Neutral")} guild={playerAdmin_profile.guild} supported={playerAdmin_capabilities.assignFaction === true} confirmAction={confirmAction} onRefresh={() => { onRefresh(); playerAdmin_setSummaryRefreshKey((current) => current + 1); }} onActionLog={(actionType, target, amount, notes) => playerAdmin_addLog(actionType, target, amount, notes)} /><div className="playerAdmin_section playerAdmin_repairSection"><h5>Repair</h5><div className="playerAdmin_repairRow playerAdmin_characterRecoveryRow"><span className="playerAdmin_repairLabel"><span>Recover Deleted Character</span><em>{playerAdmin_isOnline ? "The player must be offline." : playerAdmin_characterRecoveryLoading ? "Checking deleted character history..." : playerAdmin_characterRecoveryError || (playerAdmin_characterRecovery?.candidates.some((candidate) => candidate.recoverable) ? "Restores the selected character's saved data while preserving the current Funcom identity. A safety backup and Sietch restart are included." : "No recoverable deleted character was detected.")}</em></span><span className="playerAdmin_characterRecoveryControls">{playerAdmin_characterRecovery?.candidates.some((candidate) => candidate.recoverable) && <select aria-label="Deleted character to recover" value={playerAdmin_recoveryCandidateId} onChange={(event) => playerAdmin_setRecoveryCandidateId(event.target.value)}>{playerAdmin_characterRecovery.candidates.filter((candidate) => candidate.recoverable).map((candidate) => <option key={candidate.characterStateId} value={candidate.characterStateId}>{candidate.characterName} · {candidate.itemCount} Items · {candidate.deletedAt ? new Date(candidate.deletedAt).toLocaleString() : "Unknown Date"}</option>)}</select>}<button disabled={!dbPlayerId || playerAdmin_isOnline || playerAdmin_characterRecoveryLoading || !playerAdmin_recoveryCandidateId || playerAdmin_actionResult?.pending} onClick={() => void playerAdmin_recoverDeletedCharacter()}>Recover Character</button></span><InlineActionResult result={playerAdmin_actionResult} resultKey="recoverDeletedCharacter" /></div><div className="playerAdmin_repairRow"><span className="playerAdmin_repairLabel"><span>Repair Faction</span><em>{playerAdmin_isOnline ? "The player must be offline." : "Restores earned story progression and synchronizes reputation. Relog required."}</em></span><button disabled={!dbPlayerId || playerAdmin_isOnline || playerAdmin_actionResult?.pending} onClick={() => void playerAdmin_repairFactionReputation()}>Repair Faction</button><InlineActionResult result={playerAdmin_actionResult} resultKey="repairFactionReputation" /></div>
        <div className="playerAdmin_repairRow">
          <span className="playerAdmin_repairLabel"><span>Third Ability Slot</span>
            <em>{repairOffline ? "Restores the Spice unlock if the Fourth Trial is complete. Requires Spice Addiction on the server." : "The player must be fully offline."}</em>
          </span>
          <button disabled={!dbPlayerId || !repairOffline || playerAdmin_actionResult?.pending} onClick={() => void repairThirdAbilitySlot()}>Repair Slot</button>
          <InlineActionResult result={playerAdmin_actionResult} resultKey="repairThirdAbilitySlot" />
        </div>
        <div className="playerAdmin_repairRow"><span className="playerAdmin_repairLabel"><span>Repair Landsraad Quests</span><em>{playerAdmin_isOnline ? "The player must be offline." : "Repairs recognized stuck Landsraad quest states. A safety backup is created when needed."}</em></span><button disabled={!dbPlayerId || playerAdmin_isOnline || playerAdmin_actionResult?.pending} onClick={() => void playerAdmin_repairLandsraadQuests()}>Repair Quests</button><InlineActionResult result={playerAdmin_actionResult} resultKey="repairLandsraadQuests" /></div>
        <div className="playerAdmin_repairRow">
          <span className="playerAdmin_repairLabel"><span>Item Grades and Durability</span>
            <em>{repairOffline ? "Checks for grades and durability on items that cannot have them. Keeps normal gear wear." : "The player must be fully offline."}</em>
          </span>
          <button disabled={!dbPlayerId || !repairOffline || playerAdmin_actionResult?.pending} onClick={() => void repairItems()}>Repair Items</button>
          <InlineActionResult result={playerAdmin_actionResult} resultKey="repairItems" />
        </div>
        {dbPlayerId && <WelcomeBackRecovery key={dbPlayerId} playerId={dbPlayerId} playerName={playerName} offline={repairOffline} confirm={confirmAction} />}
        <div className="playerAdmin_repairRow"><span className="playerAdmin_repairLabel"><span>Repair Gear</span><em>{playerAdmin_isOnline ? "The player must be offline." : "Equipped and carried gear durability. Relog required."}</em></span><button disabled={!dbPlayerId || playerAdmin_isOnline || playerAdmin_actionResult?.pending} onClick={async () => {
        if (!(await confirmAction(`Repair gear for ${playerName}? The player must be offline and should relog after this.`))) return;
        void playerAdmin_runAction("repairGear", `Repairing ${playerName}'s gear`, async () => {
          const response = await playersApi.repairGear(dbPlayerId, "REPAIR GEAR");
          const result = response.result || {};
          const repaired = Number(result.repaired || 0);
          const scanned = Number(result.scanned || 0);
          return {
            message: repaired > 0
              ? `Repaired ${repaired} of ${scanned} gear item${scanned === 1 ? "" : "s"}. Relog required.`
              : `No gear needed repair (${scanned} item${scanned === 1 ? "" : "s"} scanned).`
          };
        }, `${playerName}'s gear was repaired. Relog required.`, { actionType: "Repair Gear", target: playerName, amount: "1" });
      }}>Repair Gear</button><InlineActionResult result={playerAdmin_actionResult} resultKey="repairGear" /></div><div className="playerAdmin_repairRow"><span className="playerAdmin_repairLabel"><span className="playerAdmin_labelWithInfo"><span>Repair Vehicle Durability</span><InfoTooltip id="repair-vehicle-durability-help" label="About Repair Vehicle Durability">Repairs owned vehicle modules whose current durability is below the selected percentage of a trustworthy stored or inferred maximum. Modules without usable current durability or a trustworthy maximum are skipped. Affected running map servers restart so their in-memory vehicle state cannot overwrite the repair.</InfoTooltip></span><label className="playerAdmin_vehicleDecayField"><span>Repair Below</span><input value={playerAdmin_vehicleDecayThreshold} onChange={(event) => playerAdmin_setVehicleDecayThreshold(event.target.value)} inputMode="numeric" aria-label="Vehicle durability repair threshold percent" /><span>%</span></label><em>{playerAdmin_isOnline ? "The player must be offline." : "Repairs eligible modules and restarts only their affected running maps."}</em></span><button disabled={!dbPlayerId || playerAdmin_isOnline || playerAdmin_actionResult?.pending} onClick={async () => {
        const threshold = Number(playerAdmin_vehicleDecayThreshold);
        if (!Number.isFinite(threshold) || threshold < 1 || threshold > 100) {
          playerAdmin_showResult("repairVehicleDecay", "Use a threshold from 1 to 100.", "danger");
          return;
        }
        if (!(await confirmAction(`Repair owned vehicle modules below ${threshold}% durability for ${playerName}? Affected running map servers will restart briefly so the game cannot overwrite the repair. Players on those maps will be disconnected. Modules without a trustworthy stored maximum will be skipped.`, {
          title: "Repair Vehicle Durability",
          confirmLabel: "Repair Vehicles",
          details: [
            { label: "Threshold", value: `${threshold}%`, tone: "accent" },
            { label: "Map Servers", value: "Restart affected maps", tone: "danger" }
          ]
        }))) return;
        void playerAdmin_runAction("repairVehicleDecay", `Repairing ${playerName}'s vehicle decay`, async () => {
          const response = await playersApi.repairVehicleDecay(dbPlayerId, { thresholdPercent: threshold, confirmation: "REPAIR VEHICLE DECAY" });
          const result = response.result || {};
          const repaired = Number(result.repaired || 0);
          const scanned = Number(result.scanned || 0);
          const vehicles = Number(result.vehicles || 0);
          const comparable = Number(result.comparable || 0);
          const missingMaximum = Number(result.missingMaximum || 0);
          const missingCurrent = Number(result.missingCurrent || 0);
          const repairedVehicles = Number(result.repairedVehicles || 0);
          const mapServersRestarted = Number(result.mapServersRestarted || 0);
          const restartFailures = Array.isArray(result.restartFailures) ? result.restartFailures.map(String) : [];
          const skippedMaximumNote = missingMaximum > 0 ? ` ${missingMaximum} module${missingMaximum === 1 ? " was" : "s were"} skipped because no trustworthy maximum durability was available.` : "";
          const skippedCurrentNote = missingCurrent > 0 ? ` ${missingCurrent} module${missingCurrent === 1 ? " was" : "s were"} skipped because no usable current durability was stored.` : "";
          const skippedNote = `${skippedMaximumNote}${skippedCurrentNote}`;
          return {
            message: repaired > 0
              ? `Repaired ${repaired} vehicle module${repaired === 1 ? "" : "s"} across ${repairedVehicles} vehicle${repairedVehicles === 1 ? "" : "s"}.${mapServersRestarted ? ` Restarted ${mapServersRestarted} affected map server${mapServersRestarted === 1 ? "" : "s"}.` : " All affected maps were already stopped."}${restartFailures.length ? ` Restart failed: ${restartFailures.join("; ")}.` : ""}${skippedNote}`
              : `No comparable vehicle modules were below the ${threshold}% durability threshold (${scanned} module${scanned === 1 ? "" : "s"} across ${vehicles} vehicle${vehicles === 1 ? "" : "s"} scanned; ${comparable} had usable current durability and a trustworthy maximum).${skippedNote}`
          };
        }, `${playerName}'s vehicle durability was repaired.`, { actionType: "Repair Vehicle Decay", target: playerName, amount: `${threshold}%` });
      }}>Repair Vehicles</button><InlineActionResult result={playerAdmin_actionResult} resultKey="repairVehicleDecay" /></div></div><div className="playerAdmin_section playerAdmin_dangerSection"><h5>Danger Zone</h5><div className="playerAdmin_buttonRow"><button className="danger" disabled={!actionPlayerId || playerAdmin_actionResult?.pending} onClick={async () => {
        if (!(await confirmAction(`Repair ${playerName}'s login queue? Ask the player to close the game first. Active queues will not be deleted. Use this only for a player stuck on connection errors.`, {
          title: "Repair Login Queue",
          confirmLabel: "Repair Queue",
          danger: true,
          details: [
            { label: "Player", value: playerName, tone: "accent" },
            { label: "Queue", value: `${actionPlayerId}_queue`, tone: "danger" }
          ]
        }))) return;
        void playerAdmin_runAction("repairLoginQueue", `Repairing ${playerName}'s login queue`, () => playerAdmin_runTask(() => playersApi.repairLoginQueue(actionPlayerId, "REPAIR LOGIN QUEUE")), `${playerName}'s login queue was repaired. Ask the player to connect again.`, { actionType: "Repair Login Queue", target: playerName, amount: "1" });
      }}>Repair Login Queue</button><button className="danger" disabled={!playerAdmin_canRunLiveAction || playerAdmin_actionResult?.pending} onClick={() => void playerAdmin_kickPlayer()}>Kick Player</button><button className="danger" disabled={!dbPlayerId || playerAdmin_actionResult?.pending} onClick={async () => {
        if (playerAdmin_isBanned) {
          if (!(await confirmAction(`Unban ${playerName}? This account will be allowed to connect again.`, {
            title: "Unban Player",
            confirmLabel: "Unban Player",
            danger: true,
            details: [{ label: "Player", value: playerName, tone: "accent" }]
          }))) return;
          void playerAdmin_runAction("adminUnban", `Unbanning ${playerName}`, async () => { const result = await playersApi.unban(dbPlayerId); onRefresh(); return result; }, `${playerName} was unbanned and may connect again.`, { actionType: "Unban Player", target: playerName, amount: "1" });
          return;
        }
        if (!(await confirmAction(`Permanently ban ${playerName}? The ban follows the player's Funcom/FLS account across characters and IP addresses.`, {
          title: "Ban Player",
          confirmLabel: "Ban Player",
          danger: true,
          details: [
            { label: "Player", value: playerName, tone: "accent" },
            { label: "Enforcement", value: "Persistent account ban", tone: "danger" }
          ]
        }))) return;
        void playerAdmin_runAction("adminBan", `Banning ${playerName}`, async () => { const result = await playersApi.ban(dbPlayerId); onRefresh(); return result; }, `${playerName} was permanently banned.`, { actionType: "Ban Player", target: playerName, amount: "Permanent" }, "danger");
      }}>{playerAdmin_isBanned ? "Unban Player" : "Ban Player"}</button>{playerAdmin_canVoiceBlock && <button className="danger" disabled={!dbPlayerId || playerAdmin_actionResult?.pending} onClick={() => { if (playerAdmin_isVoiceBlocked) void playerAdmin_unblockVoice(); else playerAdmin_setVoiceBlockOpen(true); }}>{playerAdmin_isVoiceBlocked ? "Unblock Voice" : "Block Voice"}</button>}<button className="danger" disabled={!playerAdmin_canRunLiveAction || playerAdmin_actionResult?.pending} onClick={async () => {
        if (!(await confirmAction(`Wipe ${playerName}'s inventory? The game empties the character's inventory. This cannot be undone.`, { title: "Wipe Inventory", confirmLabel: "Wipe Inventory", danger: true, details: [{ label: "Player", value: playerName, tone: "accent" }, { label: "Command", value: "CleanPlayerInventory", tone: "danger" }] }))) return;
        void playerAdmin_runAction("adminWipe", `Wiping ${playerName}'s inventory`, () => playerAdmin_runTask(() => playersApi.cleanInventory(actionPlayerId, "CLEAN INVENTORY")), `${playerName}'s inventory was wiped.`, { actionType: "Wipe Inventory", target: playerName, amount: "1" }, "danger");
      }}>Wipe Inventory</button><button className="danger" disabled={!playerAdmin_canRunLiveAction || playerAdmin_actionResult?.pending} onClick={async () => {
        if (!(await confirmAction(`Reset ${playerName}'s progression? This runs the game's progression reset for the character and cannot be undone.`, { title: "Reset Progression", confirmLabel: "Reset Progression", danger: true, details: [{ label: "Player", value: playerName, tone: "accent" }, { label: "Command", value: "ResetProgression", tone: "danger" }] }))) return;
        void playerAdmin_runAction("adminReset", `Resetting ${playerName}'s progression`, () => playerAdmin_runTask(() => playersApi.resetProgression(actionPlayerId, "RESET PROGRESSION")), `${playerName}'s progression was reset.`, { actionType: "Reset Progression", target: playerName, amount: "1" }, "danger");
      }}>Reset Progression</button><InlineActionResult result={playerAdmin_actionResult} resultKey="repairLoginQueue" /><InlineActionResult result={playerAdmin_actionResult} resultKey="adminKick" /><InlineActionResult result={playerAdmin_actionResult} resultKey="adminBan" /><InlineActionResult result={playerAdmin_actionResult} resultKey="adminUnban" /><InlineActionResult result={playerAdmin_actionResult} resultKey="adminVoiceBlock" /><InlineActionResult result={playerAdmin_actionResult} resultKey="adminWipe" /><InlineActionResult result={playerAdmin_actionResult} resultKey="adminReset" /></div></div></section><section className="playerAdmin_box"><h4>Movement / Vehicles</h4><div ref={playerAdmin_teleportRef} className="playerAdmin_teleportAnchor"><PlayerTeleportControls playerId={dbPlayerId} playerName={playerName} isOnline={playerAdmin_isOnline} confirmAction={confirmAction} onRefresh={onRefresh} onActionLog={playerAdmin_addLog} /></div><div className="playerAdmin_actionRow playerAdmin_spawnVehicleRow"><span>Spawn Vehicle</span><select value={playerAdmin_vehicleId} onChange={(event) => { const nextVehicle = event.target.value; playerAdmin_setVehicleId(nextVehicle); playerAdmin_setVehicleTemplate([...(playerAdmin_vehicleCatalog[nextVehicle] || [])].sort((a, b) => friendlyVehicleTemplateName(a).localeCompare(friendlyVehicleTemplateName(b)))[0] || ""); }}>{playerAdmin_vehicleIds.length === 0 && <option value="">Manual Vehicle ID</option>}{playerAdmin_vehicleIds.map((id) => <option key={id} value={id}>{friendlyVehicleName(id)}</option>)}</select><select value={playerAdmin_vehicleTemplate} onChange={(event) => playerAdmin_setVehicleTemplate(event.target.value)}>{playerAdmin_selectedTemplates.length === 0 && <option value="">Manual Template</option>}{playerAdmin_selectedTemplates.map((template) => <option key={template} value={template}>{friendlyVehicleTemplateName(template)}</option>)}</select><button disabled={!playerAdmin_canRunLiveAction || playerAdmin_actionResult?.pending} onClick={async () => {
        const knownTemplates = Object.values(playerAdmin_vehicleCatalog).flat();
        if (knownTemplates.includes(playerAdmin_vehicleId) && !playerAdmin_vehicleCatalog[playerAdmin_vehicleId]) {
          playerAdmin_showResult("adminVehicle", `${playerAdmin_vehicleId} is a vehicle template, not a vehicle ID.`, "danger");
          return;
        }
        const vehicleLabel = friendlyVehicleName(playerAdmin_vehicleId);
        const templateLabel = friendlyVehicleTemplateName(playerAdmin_vehicleTemplate);
        const spawnOffset = vehicleSpawnOffsetUnits(playerAdmin_vehicleId);
        const spawnDistance = vehicleSpawnDistanceLabel(spawnOffset);
        if (!(await confirmAction(`Spawn ${vehicleLabel} / ${templateLabel} ${spawnDistance} in front of ${playerName}?`))) return;
        void playerAdmin_runAction("adminVehicle", `Spawning ${vehicleLabel} for ${playerName}`, () => playerAdmin_runTask(() => playersApi.spawnVehicle(actionPlayerId, { vehicleId: playerAdmin_vehicleId, template: playerAdmin_vehicleTemplate, offset: spawnOffset })), `${vehicleLabel} (${templateLabel}) was spawned ${spawnDistance} in front of ${playerName}.`, { actionType: "Spawn Vehicle", target: playerName, amount: vehicleLabel });
      }}>Spawn</button><InlineActionResult result={playerAdmin_actionResult} resultKey="adminVehicle" /></div><details className="technical-details"><summary>Advanced manual override</summary><div className="actions-grid"><label>Manual Vehicle ID<input value={playerAdmin_vehicleId} onChange={(event) => playerAdmin_setVehicleId(event.target.value)} placeholder="Sandbike" /></label><label>Manual Template<input value={playerAdmin_vehicleTemplate} onChange={(event) => playerAdmin_setVehicleTemplate(event.target.value)} placeholder="T1_ExtraSeat" /></label></div></details></section>{playerAdmin_toggleBox("admin_log", "Admin Action Log", <div className="playerAdmin_logSection">{playerAdmin_adminLog.length > 0 && <div className="action-row admin-history-actions"><button onClick={() => playerAdmin_setAdminLog([])}>Clear</button></div>}{playerAdmin_adminLog.length ? playerAdmin_table(["Date / Time", "Admin", "Action Type", "Target", "Amount", "Notes"], playerAdmin_adminLog) : <p>No admin actions have been recorded in this layout yet.</p>}</div>)}</div>}
      </div>
      </div>
    </section>
  );
}

type PlayerSectionNeeds = "online" | "offline" | "mixed" | "read";

// What a section needs from the player, said once at the top instead of under every control.
function playerSectionAvailability(needs: PlayerSectionNeeds | undefined, status: string): { tone: "ready" | "blocked" | "info"; text: string } | null {
  if (needs === "read") return { tone: "info", text: "Read Only" };
  if (needs && status !== "online" && status !== "offline") return { tone: "info", text: "Status Unknown" };
  const isOnline = status === "online";
  if (needs === "offline") return isOnline ? { tone: "blocked", text: "Player Must Log Out First" } : { tone: "ready", text: "Player Is Offline · Changes Allowed" };
  if (needs === "online") return isOnline ? { tone: "ready", text: "Player Is Online · Changes Allowed" } : { tone: "blocked", text: "Player Must Be Online" };
  if (needs === "mixed") return { tone: "info", text: isOnline ? "Player Is Online · Offline Actions Are Locked" : "Player Is Offline · Live Actions Are Locked" };
  return null;
}

function PlayerSectionHeader({ section, status }: { section: { label: string; icon: typeof UserRound; group: string; description: string; needs?: PlayerSectionNeeds }; status: string }) {
  const Icon = section.icon;
  const availability = playerSectionAvailability(section.needs, status);
  return <header className="playerAdmin_sectionHeader">
    <span className="playerAdmin_sectionIcon" aria-hidden="true"><Icon size={20} /></span>
    <div className="playerAdmin_sectionText">
      <span className="playerAdmin_sectionGroup">{section.group}</span>
      <h3>{section.label}</h3>
      <p>{section.description}</p>
    </div>
    {availability && <span className={`playerAdmin_sectionAvailability ${availability.tone}`} role="status">{availability.text}</span>}
  </header>;
}
