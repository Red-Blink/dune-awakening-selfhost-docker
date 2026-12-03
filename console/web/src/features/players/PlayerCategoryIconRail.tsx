const DUNE_ASSET_BASE = "/assets/dune";

const PLAYER_ADMIN_ICON_RAIL_LABELS = [
  "All Categories",
  "Essentials",
  "Water Discipline",
  "Combat",
  "Construction",
  "Exploration",
  "Vehicles",
  "Augmentations",
  "Uniques",
  "Trooper",
  "Swordmaster",
  "Bene Gesserit",
  "Mentat",
  "Planetologist"
];

// A rail entry. A plain string is a category whose value, label and icon are its name. An object lets an entry have a value that
// differs from its name (the Research rail has two entries named Water Discipline: the category and the game's tab), a
// hover title, a caption (the short name shown under the rail when the entry is selected, which is also the button's accessible
// name, so a screen reader speaks it and not the long hover title), the name of its own icon files when the label is not the
// name of them (iconKey: /assets/dune/<iconKey>_icon.png and _icon_selected.png), and the name shown as text where the game has
// no icon picture for it here (textOnly).
export type PlayerCategoryRailOption = { value: string; label: string; title?: string; caption?: string; iconKey?: string; textOnly?: boolean };

// The icon files of the Research screen's Water Discipline tab (the game's tab picture, set on the console's tile). The console's own
// Water Discipline category keeps water_discipline_icon.png.
export const RESEARCH_TAB_ICON_KEY = "water_discipline_tab";

let playerAdminIconRailPreloadStarted = false;

function duneCategoryAssetKey(label: string) {
  const normalized = label.trim().toLowerCase();
  if (!normalized || normalized === "all categories") return "all_categories";
  if (normalized === "specializations") return "all_categories";
  return normalized.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function duneCategoryIconPath(label: string, selected: boolean, iconKey?: string) {
  const key = iconKey || duneCategoryAssetKey(label);
  if (selected && key === "all_categories") return `${DUNE_ASSET_BASE}/${key}_selected.png`;
  return `${DUNE_ASSET_BASE}/${key}_icon${selected ? "_selected" : ""}.png`;
}

export function preloadPlayerAdminIconRailAssets() {
  if (playerAdminIconRailPreloadStarted || typeof window === "undefined") return;
  playerAdminIconRailPreloadStarted = true;
  const paths = new Set<string>();
  PLAYER_ADMIN_ICON_RAIL_LABELS.forEach((label) => {
    paths.add(duneCategoryIconPath(label, false));
    paths.add(duneCategoryIconPath(label, true));
  });
  // The Research screen's Water Discipline tab has icon files of its own (see PlayerCategoryRailOption.iconKey).
  paths.add(duneCategoryIconPath("", false, RESEARCH_TAB_ICON_KEY));
  paths.add(duneCategoryIconPath("", true, RESEARCH_TAB_ICON_KEY));
  paths.forEach((path) => {
    const image = new Image();
    image.decoding = "async";
    image.src = path;
  });
}

export function PlayerCategoryIconRail({
  options,
  value,
  onChange,
  allLabel = "All Categories",
  emptyLabel = "Select Category",
  includeAll = true
}: {
  options: Array<string | PlayerCategoryRailOption>;
  value: string;
  onChange: (value: string) => void;
  allLabel?: string;
  emptyLabel?: string;
  includeAll?: boolean;
}) {
  const entries: PlayerCategoryRailOption[] = options.map((option) => typeof option === "string" ? { value: option, label: option } : option);
  const items: PlayerCategoryRailOption[] = includeAll ? [{ value: "", label: allLabel }, ...entries] : entries;
  const selectedItem = items.find((item) => item.value === value);
  const selectedLabel = selectedItem?.caption || selectedItem?.label || emptyLabel;

  return (
    <div className="playerAdmin_iconRail" aria-label="Category selector">
      <div className="playerAdmin_iconRailItems">
        <div className="playerAdmin_iconRailIconGroup">
          {items.map((item) => {
            const selected = item.value === value;
            const categoryKey = duneCategoryAssetKey(item.textOnly || item.iconKey ? item.value : item.label);
            return (
              <button
                key={item.value || item.label}
                type="button"
                className={`playerAdmin_iconRailButton${item.textOnly ? " playerAdmin_iconRailButton--text" : ""}${selected ? " active" : ""}`}
                aria-pressed={selected}
                aria-current={selected ? "true" : undefined}
                aria-label={item.caption || item.label}
                title={item.title || item.label}
                data-category={categoryKey}
                onClick={() => onChange(item.value)}
              >
                {item.textOnly
                  ? <span className="playerAdmin_iconRailText">{item.label}</span>
                  : <img src={duneCategoryIconPath(item.label, selected, item.iconKey)} alt="" loading="eager" decoding="async" fetchPriority="high" />}
              </button>
            );
          })}
        </div>
        <span className="playerAdmin_iconRailLabel">{selectedLabel}</span>
      </div>
    </div>
  );
}
