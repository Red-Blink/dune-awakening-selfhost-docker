import { useEffect, useState } from "react";
import { Pencil, PackageOpen, Sparkles, Trash2 } from "lucide-react";
import { playersApi } from "../../api/players";
import { adminApi } from "../../api/admin";
import { TechnicalDetails } from "../../components/common/DisplayPrimitives";
import { AugmentDropdown } from "../../components/common/AugmentDropdown";
import { ItemGradeSelect } from "../../components/common/ItemCatalog";
import { Dialog, Empty, Meter } from "../../spatial";
import { Menu } from "../../spatial/overlays";
import { ITEM_PICTURE_PLACEHOLDER, itemPictureUrl } from "./researchRowPictures";
import { formatUiSentence, friendlyColumnName } from "../../lib/display";
import { serializeEditableDbValue, parseEditableDbValue } from "../../lib/dbValues";
import { augmentLimitForItem, filterAugmentsForItem, formatAugmentOptions, itemCanUseAugments } from "../../lib/augmentEligibility";
import { inventoryDurabilityError } from "./inventoryDurability";

const EDITABLE_INVENTORY_COLUMNS = ["stack_size", "quality_level", "position_index", "current_durability", "max_durability"];
// Unique-gear schematics carry no grade, durability, or augments — drop those
// fields and keep only what applies in the edit form.
const SCHEMATIC_EDITABLE_COLUMNS = ["stack_size", "position_index"];

function inventoryAugmentLimit(templateId: string) {
  return augmentLimitForItem({ templateId });
}

function normalizeInventoryAugmentGrade(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 5;
  return Math.max(1, Math.min(5, Math.trunc(parsed)));
}

function inventoryRowAugmentLimit(row: Record<string, unknown>) {
  return augmentLimitForItem({
    templateId: String(row.template_id || ""),
    category: String(row.category || ""),
    source: String(row.source || "")
  });
}

function inventoryItemCanUseAugments(row: Record<string, unknown>) {
  const templateId = String(row.template_id || "");
  return Boolean(templateId) && itemCanUseAugments({
    templateId,
    category: String(row.category || ""),
    source: String(row.source || "")
  });
}

function inventoryAugments(row: Record<string, unknown>) {
  const raw = row.augments;
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return raw.split(",").map((item) => item.trim()).filter(Boolean);
  }
}

function appliedAugmentMessage(response: unknown, fallbackTemplateId: string, fallbackAugments: string[]) {
  const result = response && typeof response === "object" && "result" in response
    ? (response as { result?: Record<string, unknown> }).result || {}
    : response && typeof response === "object"
      ? response as Record<string, unknown>
      : {};
  const templateId = String(result.templateId || fallbackTemplateId || "item");
  const augments = Array.isArray(result.augments) ? result.augments : fallbackAugments;
  const totalCount = augments.length || fallbackAugments.length;
  const totalText = `${totalCount} augment${totalCount === 1 ? "" : "s"}`;
  return `Set ${totalText} on ${templateId}.`;
}

function editedInventoryItemMessage(fallbackTemplateId: string) {
  const templateId = fallbackTemplateId || "item";
  return `Updated ${templateId}.`;
}

type ConfirmAction = (
  message: string,
  options?: {
    title?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
    details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[];
  }
) => Promise<boolean>;

export function PlayerDetailTab({
  playerId,
  data,
  rows,
  emptyMessage,
  onReload,
  onError,
  onActionLog,
  confirmAction,
  formatMutationResult,
  playerIsOnline = false,
  variant = "standard"
}: {
  playerId: string;
  data: Record<string, unknown> | null;
  rows: Record<string, unknown>[];
  emptyMessage: string;
  onReload: () => void | Promise<void>;
  onError: (text: string) => void;
  onActionLog?: (actionType: string, target: string, amount: string, notes: string) => void;
  confirmAction: ConfirmAction;
  formatMutationResult: (result: unknown) => string;
  playerIsOnline?: boolean;
  variant?: "standard" | "schematics";
}) {
  const isSchematics = variant === "schematics";
  const editableColumns = isSchematics ? SCHEMATIC_EDITABLE_COLUMNS : EDITABLE_INVENTORY_COLUMNS;
  const [message, setMessage] = useState("");
  const [messageDetails, setMessageDetails] = useState("");
  const [messageTone, setMessageTone] = useState<"default" | "success">("default");
  const [menu, setMenu] = useState<{ row: Record<string, unknown>; anchor: HTMLElement } | null>(null);
  const [editRow, setEditRow] = useState<Record<string, unknown> | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [editSaving, setEditSaving] = useState(false);
  const [augmentTargetRow, setAugmentTargetRow] = useState<Record<string, unknown> | null>(null);
  const [augmentSelected, setAugmentSelected] = useState<string[]>([]);
  const [augmentGrade, setAugmentGrade] = useState("5");
  const [augmentCatalog, setAugmentCatalog] = useState<{ id: string; name: string }[]>([]);
  const [augmentApplying, setAugmentApplying] = useState(false);

  useEffect(() => {
    adminApi.itemCatalog("", 10000).then((result) => {
      const augs = (result.rows || []).filter((item) =>
        (item.category || "").toLowerCase().includes("augment") ||
        (item.source || "").toLowerCase() === "augments"
      ).map((item) => ({ id: item.itemId || item.id, name: item.name }));
      setAugmentCatalog(augs);
    }).catch(() => setAugmentCatalog([]));
  }, []);

  useEffect(() => {
    if (!message) return undefined;
    const timer = window.setTimeout(() => {
      setMessage("");
      setMessageDetails("");
      setMessageTone("default");
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [message]);

  async function deleteItem(row: Record<string, unknown>) {
    const itemId = String(row.id || "");
    const templateId = String(row.template_id || "Unknown item");
    if (!(await confirmAction("Delete this inventory item?", {
      title: "Delete Inventory Item",
      confirmLabel: "Delete",
      danger: true,
      details: [
        { label: "Item ID", value: itemId, tone: "danger" },
        { label: "Template", value: templateId, tone: "accent" }
      ]
    }))) return;

    try {
      const response = await playersApi.deleteInventoryItem(playerId, itemId, "DELETE ITEM");
      setMessageTone("default");
      setMessage(formatMutationResult(response));
      setMessageDetails(JSON.stringify(response, null, 2));
      onActionLog?.("Delete Inventory Item", templateId, "1", "Succeeded");
      onReload();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setMessageTone("default");
      setMessage(text);
      setMessageDetails("");
      onActionLog?.("Delete Inventory Item", templateId, "1", `Failed: ${text}`);
      onError(text);
    }
  }

  function startEditItem(row: Record<string, unknown>) {
    if (editRow && String(editRow.id) === String(row.id)) {
      closeEditItem();
      return;
    }
    setAugmentTargetRow(null);
    setAugmentSelected([]);
    setEditRow(row);
    setEditValues(Object.fromEntries(editableColumns.map((column) => {
      if (column === "max_durability" && row.max_durability == null) return [column, ""];
      if (column === "current_durability" && row.current_durability == null) return [column, ""];
      return [column, serializeEditableDbValue(row[column])];
    })));
  }

  function closeEditItem() {
    setEditRow(null);
  }

  function startApplyAugments(row: Record<string, unknown>) {
    if (augmentTargetRow && String(augmentTargetRow.id) === String(row.id)) {
      closeApplyAugments();
      return;
    }
    setEditRow(null);
    setAugmentTargetRow(row);
    setAugmentSelected([]);
    setAugmentGrade("5");
  }

  function closeApplyAugments() {
    setAugmentTargetRow(null);
    setAugmentSelected([]);
    setAugmentGrade("5");
  }

  async function saveEditItem() {
    if (!editRow) return;
    const itemId = String(editRow.id || "");
    const templateId = String(editRow.template_id || "Unknown item");

    const canEditDurability = editRow.takes_durability !== false && editRow.current_durability != null && editRow.max_durability != null;
    const durabilityError = inventoryDurabilityError(editValues.current_durability, editRow.max_durability, canEditDurability);
    if (durabilityError) {
      setMessage(durabilityError);
      setMessageTone("default");
      setMessageDetails("");
      return;
    }

    if (!(await confirmAction("Save changes to this inventory item?", {
      title: "Edit Inventory Item",
      confirmLabel: "Save",
      details: [
        { label: "Item ID", value: itemId, tone: "accent" },
        { label: "Template", value: templateId, tone: "accent" }
      ]
    }))) return;

    setEditSaving(true);
    try {
      const values = Object.fromEntries(editableColumns
        .filter((column) => column !== "max_durability" && !(column === "current_durability" && !canEditDurability))
        .map((column) => [column, parseEditableDbValue(editValues[column] ?? "", editRow[column])]));
      const response = await playersApi.updateInventoryItem(playerId, itemId, values, "SAVE ITEM");
      setMessageTone("success");
      setMessage(editedInventoryItemMessage(templateId));
      setMessageDetails(JSON.stringify(response, null, 2));
      onActionLog?.("Edit Inventory Item", templateId, "1", "Succeeded");
      closeEditItem();
      onReload();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setMessageTone("default");
      setMessage(text);
      setMessageDetails("");
      onActionLog?.("Edit Inventory Item", templateId, "1", `Failed: ${text}`);
      onError(text);
    } finally {
      setEditSaving(false);
    }
  }

  async function applyAugments() {
    if (!augmentTargetRow || augmentSelected.length === 0) return;
    if (playerIsOnline) {
      const text = "Apply augments requires the player to be offline. Have the player log out fully, wait until their status is Offline, then apply the edit.";
      setMessageTone("default");
      setMessage(text);
      setMessageDetails("");
      onError(text);
      return;
    }
    const itemId = String(augmentTargetRow.id || "");
    const templateId = String(augmentTargetRow.template_id || "Unknown item");
    const allowedAugments = augmentSelected.slice(0, inventoryRowAugmentLimit(augmentTargetRow));
    const selectedAugmentGrade = normalizeInventoryAugmentGrade(augmentGrade);
    if (allowedAugments.length === 0) return;
    const displayOptions = formatAugmentOptions(
      augmentCatalog.filter((augment) => allowedAugments.includes(augment.id)),
      selectedAugmentGrade
    );
    const augmentLabel = allowedAugments.map((augId) => {
      const found = displayOptions.find((augment) => augment.id === augId);
      return found?.displayName || found?.name || augId;
    }).join(", ");
    if (!(await confirmAction(`Apply ${allowedAugments.length} augment(s) to this item?`, {
      title: "Apply Augments",
      confirmLabel: "Apply",
      details: [
        { label: "Item ID", value: itemId, tone: "accent" },
        { label: "Template", value: templateId, tone: "accent" },
        { label: "Aug. Grade", value: String(selectedAugmentGrade), tone: "accent" },
        { label: "Augments", value: augmentLabel, tone: "success" }
      ]
    }))) return;

    setAugmentApplying(true);
    try {
      const response = await playersApi.augmentInventoryItem(playerId, itemId, allowedAugments, selectedAugmentGrade, "APPLY AUGMENTS");
      setMessageTone("success");
      setMessage(appliedAugmentMessage(response, templateId, allowedAugments));
      setMessageDetails(JSON.stringify(response, null, 2));
      onActionLog?.("Apply Augments", templateId, String(allowedAugments.length), "Succeeded");
      closeApplyAugments();
      await onReload();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      setMessageTone("default");
      setMessage(text);
      setMessageDetails("");
      onActionLog?.("Apply Augments", templateId, String(allowedAugments.length), `Failed: ${text}`);
      onError(text);
    } finally {
      setAugmentApplying(false);
    }
  }

  function renderEditPanel(row: Record<string, unknown>) {
    const hasCurrentAtLoad = row.current_durability != null;
    const hasMaxAtLoad = row.max_durability != null;
    const canEditDurability = row.takes_durability !== false && hasCurrentAtLoad && hasMaxAtLoad;
    return <Dialog title={`Edit ${itemName(row)}`} className="sp-pl" dismissable={!editSaving} onClose={closeEditItem} footer={<><button type="button" className="sp-btn ghost" disabled={editSaving} onClick={closeEditItem}>Cancel</button><button type="button" className="sp-btn primary" disabled={editSaving} onClick={() => void saveEditItem()}>{editSaving ? "Saving..." : "Save Item"}</button></>}>
      <div className="sp-form sp-pl-edit">
        {editableColumns.map((column) => {
          // Same item rule as the give (#1646): the API says whether the item takes a grade and whether the game's table gives it durability.
          const isDisabled = column === "current_durability" ? !canEditDurability : column === "max_durability";
          const isDurability = column === "current_durability" || column === "max_durability";
          if (column === "quality_level") {
            if (row.takes_grade === false) {
              // An item that takes no grade can only sit at 0. A row stored before the rule may already hold a grade: it can keep it or be cleared.
              const held = Number(row.quality_level) || 0;
              return <label key={column}>Grade
                <select className="package-item-durability-input" value={editValues[column] ?? String(held)} onChange={(event) => setEditValues({ ...editValues, [column]: event.target.value })}>
                  <option value="0">0</option>
                  {held !== 0 && <option value={String(held)}>{held}</option>}
                </select>
              </label>;
            }
            return <label key={column}>Grade
              <ItemGradeSelect value={editValues[column] || "0"} minGrade={0} onChange={(value) => setEditValues({ ...editValues, [column]: value })} />
            </label>;
          }
          const label = column === "max_durability" ? "Max Durability (Read-only)" : friendlyColumnName(column);
          const currentMaximum = column === "current_durability" && hasMaxAtLoad ? Number(row.max_durability) : undefined;
          return <label key={column}>{label}
            <input type="number" step="any" min={isDurability ? 0 : undefined} max={currentMaximum} value={editValues[column] || ""} disabled={isDisabled} placeholder={!hasMaxAtLoad && isDurability ? "N/A" : undefined} onChange={(event) => setEditValues({ ...editValues, [column]: event.target.value })} />
          </label>;
        })}
      </div>
      {hasMaxAtLoad && row.takes_durability !== false && <p className="muted inventory-durability-note">Maximum durability is set by the game when the item is created. Current durability can be repaired up to that stored maximum.</p>}
      {message && messageTone !== "success" && <p className="sp-note bad" role="alert">{formatUiSentence(message)}</p>}
    </Dialog>;
  }

  const augmentNameById = new Map(augmentCatalog.map((augment) => [augment.id, augment.name]));

  function renderTile(row: Record<string, unknown>) {
    const id = String(row.id), name = itemName(row), quantity = Number(row.stack_size) || 0, grade = Number(row.quality_level) || 0, augments = inventoryAugments(row);
    const current = row.current_durability == null ? null : Number(row.current_durability), max = Number(row.max_durability) || 0;
    const wear = current === null || max <= 0 || row.takes_durability === false ? null : Math.max(0, Math.min(100, current / max * 100));
    return <button type="button" key={id} className="sp-pl-item" aria-haspopup="menu" aria-expanded={menu !== null && String(menu.row.id) === id} onClick={(event) => setMenu(menu && String(menu.row.id) === id ? null : { row, anchor: event.currentTarget })}>
      <img src={itemPictureUrl(String(row.template_id || "")) || ITEM_PICTURE_PLACEHOLDER} alt="" loading="lazy" onError={(event) => { if (!event.currentTarget.src.endsWith(ITEM_PICTURE_PLACEHOLDER)) event.currentTarget.src = ITEM_PICTURE_PLACEHOLDER; }} />
      <span className="sp-pl-item-n sp-num">{quantity > 1 ? quantity.toLocaleString() : grade ? `Grade ${grade}` : ""}</span><strong>{name}</strong>{augments.length > 0 && <small className="sp-pl-faint" title={augments.map((augment) => augmentNameById.get(augment) || augment).join(", ")}>{augments.length} augment{augments.length === 1 ? "" : "s"}</small>}
      {wear !== null && <Meter value={wear} tone={wear < 35 ? "bad" : wear < 65 ? "" : "ok"} label={`Durability of ${name}`} />}</button>;
  }
  const canAugment = menu !== null && !isSchematics && inventoryItemCanUseAugments(menu.row);
  const facts = menu ? [`Template ID: ${String(menu.row.template_id || "—")}`, menu.row.position_index != null && `Slot ${String(menu.row.position_index)}`, Number(menu.row.quality_level) > 0 && `Grade ${String(menu.row.quality_level)}`, menu.row.current_durability != null && `Durability ${String(menu.row.current_durability)}${menu.row.max_durability == null ? "" : ` / ${String(menu.row.max_durability)}`}`, ...inventoryAugments(menu.row).map((augment) => augmentNameById.get(augment) || augment)].filter(Boolean).join(" · ") : "";

  return <div className="sp-stack sp-pl-inventory">
    {data?.reason ? <p className="sp-note bad">{formatUiSentence(data.reason)}</p> : null}
    {message && !editRow && <div className={`sp-note ${messageTone === "success" ? "ok" : ""}`} role="status"><div><span>{formatUiSentence(message)}</span>{messageDetails && <TechnicalDetails text={messageDetails} />}</div></div>}
    {rows.length ? <><div className="sp-pl-items">{rows.map(renderTile)}</div><p className="muted sp-small">Select an item to edit or delete it. The player sees a change after the next login.</p></> : <Empty icon={PackageOpen} title="Nothing Here">{emptyMessage}</Empty>}
    {menu && <Menu anchor={menu.anchor} label={`Actions for ${itemName(menu.row)}`} onClose={() => setMenu(null)} items={[{ heading: facts }, { label: "Edit Item", icon: Pencil, run: () => startEditItem(menu.row) },
      canAugment && { label: "Apply Augments", icon: Sparkles, disabled: playerIsOnline, note: playerIsOnline ? "The player must be offline" : undefined, run: () => startApplyAugments(menu.row) }, { label: "Delete Item", icon: Trash2, danger: true, run: () => void deleteItem(menu.row) }]} />}
    {editRow && renderEditPanel(editRow)}
    {augmentTargetRow && (() => {
      const row = augmentTargetRow, itemTemplate = String(row.template_id || ""), itemMeta = { templateId: itemTemplate, category: String(row.category || ""), source: String(row.source || "") };
      const limit = inventoryRowAugmentLimit(row), usable = !/_schematic$/i.test(itemTemplate) && itemCanUseAugments(itemMeta), options = usable ? formatAugmentOptions(filterAugmentsForItem(itemMeta, augmentCatalog), augmentGrade) : [];
      return <Dialog title={`Augments for ${itemName(row)}`} className="sp-pl" dismissable={!augmentApplying} onClose={closeApplyAugments} footer={<><button type="button" className="sp-btn ghost" disabled={augmentApplying} onClick={closeApplyAugments}>Cancel</button><button type="button" className="sp-btn primary" disabled={playerIsOnline || augmentSelected.length === 0 || augmentApplying} onClick={() => void applyAugments()}>{augmentApplying ? "Applying..." : `Apply ${augmentSelected.length} Augment(s)`}</button></>}>
        {playerIsOnline && <p className="sp-note bad">The player must be offline so live server state cannot overwrite this database edit.</p>}
        {!options.length ? <p className="muted">{/_schematic$/i.test(itemTemplate) ? "Schematics cannot be augmented." : "No matching augments for this item type."}</p> : <><div className="sp-field"><span>Augments</span><AugmentDropdown options={options} value={augmentSelected} maxSelected={limit} onChange={(selected) => setAugmentSelected(selected.slice(0, limit))} /><small>Selected {augmentSelected.length} of {limit} allowed augment(s).</small></div>
          <label className="sp-field"><span>Augment Grade</span><ItemGradeSelect value={augmentGrade} minGrade={1} disabled={augmentSelected.length === 0} emptyWhenDisabled onChange={setAugmentGrade} /></label></>}
      </Dialog>;
    })()}
  </div>;
}

function itemName(row: Record<string, unknown>) {
  return String(row.item_name || row.template_id || "Unknown Item");
}
