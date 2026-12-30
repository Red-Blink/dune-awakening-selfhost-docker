import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronUp, Trash2, Info, UserRoundX } from "lucide-react";
import { Avatar, Empty } from "../../spatial";
import { playersApi, type DeletedCharacterAsset, type DeletedCharacterAssetsResult, type DeletedCharacterEntry } from "../../api/players";
import { vehiclesApi } from "../../api/vehicles";
import { DataTable } from "../../components/common/DataTable";
import { formatAbsoluteDateTime, errorText } from "../../lib/display";
import { cachedInstanceNames, resolveInstanceNames } from "../maps/instanceNames";

// Same style as Active players' Last Online one toggle away -- notably "Last
// seen" here is the very same field (last_avatar_activity) that view renders.
function formatTimestamp(value: string | null) {
  return formatAbsoluteDateTime(value, "Unknown");
}

// dune.account_removal_log stores the game's own wording. "new char in fls"
// means the player deleted this character and immediately made another one on
// the same Funcom account, which is a very different situation for an admin
// than an outright deletion -- the account is still active, just under a new
// character.
export function deletionLabel(reason: string) {
  const normalized = reason.trim().toLowerCase();
  if (normalized === "new char in fls") return "Recreated Character";
  if (normalized === "deleted in fls") return "Deleted In FLS";
  if (!normalized) return "Reason Unrecorded";
  return reason.trim().replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function coordinateSummary(asset: DeletedCharacterAsset) {
  if (asset.x === null || asset.y === null) return "";
  return `${Math.round(asset.x)}, ${Math.round(asset.y)}`;
}

function locationLabel(asset: DeletedCharacterAsset, instanceNames: Map<string, string>) {
  const instanceName = asset.partitionMap && asset.partitionId
    ? instanceNames.get(`${asset.partitionMap}:${asset.partitionId}`)
    : "";
  return instanceName || asset.partitionLabel || asset.map || "Unknown";
}

function assetRows(assets: DeletedCharacterAsset[], instanceNames: Map<string, string>) {
  return assets.map((asset) => ({
    id: asset.id,
    name: asset.name || "Unnamed",
    asset_type: asset.assetType || "Unknown",
    location: locationLabel(asset, instanceNames),
    size: asset.kind === "base"
      ? asset.pieceCount === null ? "" : `${asset.pieceCount.toLocaleString()} pieces`
      : asset.moduleCount === null ? "" : `${asset.moduleCount.toLocaleString()} modules`,
    coordinates: coordinateSummary(asset),
    matched_by: asset.matchedBy || "No Respawn Record"
  }));
}

const BASE_COLUMNS = ["id", "name", "asset_type", "location", "size", "coordinates", "matched_by"];
const VEHICLE_COLUMNS = ["id", "name", "asset_type", "location", "size", "coordinates", "matched_by"];

// Label and value carry different neutral steps inside the pill so the four
// chips read as four facts rather than one run-on line. Both are neutrals, not
// further amber steps -- another warm tone here blends into the panel.
function MetaChip({ label, value }: { label: string; value: string }) {
  return (
    <span className="deleted-character-chip">
      <span className="deleted-character-chip-label">{label}</span>
      <span className="deleted-character-chip-value">{value}</span>
    </span>
  );
}

type AssetTableProps = {
  title: string;
  assets: DeletedCharacterAsset[];
  emptyMessage: string;
  columns: string[];
  columnLabels: Record<string, string>;
  onOpen?: (id: string) => void;
  onDelete?: (asset: DeletedCharacterAsset) => void;
  deletingId?: string;
  queuedDeleteIds?: Set<string>;
  instanceNames: Map<string, string>;
};

function AssetTable({ title, assets, emptyMessage, columns, columnLabels, onOpen, onDelete, deletingId = "", queuedDeleteIds = new Set(), instanceNames }: AssetTableProps) {
  const assetsById = new Map(assets.map((asset) => [asset.id, asset]));
  return (
    <div className="deleted-character-assets-group">
      <h5 className="deleted-character-assets-subtitle">{title}</h5>
      <DataTable
        rows={assetRows(assets, instanceNames)}
        columns={columns}
        columnLabels={columnLabels}
        tableClassName="deleted-character-assets-table"
        wrapClassName="deleted-character-table-wrap"
        rowKey={(row) => String(row.id)}
        emptyMessage={emptyMessage}
        actionClassName="actions-column deleted-character-asset-actions"
        action={onDelete ? (row) => {
          const asset = assetsById.get(String(row.id));
          if (!asset) return null;
          const label = asset.name || `vehicle ${asset.id}`;
          const queued = queuedDeleteIds.has(asset.id);
          return <button
            type="button"
            className="icon-toggle-button danger"
            title={queued ? "Delete Queued" : "Delete Vehicle"}
            aria-label={queued ? `Delete queued for ${label}` : `Delete ${label}`}
            disabled={queued || deletingId === asset.id}
            onClick={(event) => { event.stopPropagation(); onDelete(asset); }}
          ><Trash2 size={16} /></button>;
        } : onOpen ? (row) => (
          <button type="button" onClick={() => onOpen(String(row.id))}>Open Base</button>
        ) : undefined}
      />
    </div>
  );
}

type DeletedCharacterAssetsProps = {
  onOpenBase?: (baseId: string) => void;
  onError?: (text: string) => void;
  confirmAction?: (message: string, options?: { title?: string; confirmLabel?: string; warning?: string; danger?: boolean; details?: { label: string; value: string; tone?: "accent" | "success" | "danger" }[] }) => Promise<boolean>;
};

export function DeletedCharacterAssets({ onOpenBase, onError, confirmAction }: DeletedCharacterAssetsProps) {
  const [result, setResult] = useState<DeletedCharacterAssetsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [supported, setSupported] = useState(true);
  const [message, setMessage] = useState("");
  const [actionMessage, setActionMessage] = useState("");
  const [actionFailed, setActionFailed] = useState(false);
  const [expandedId, setExpandedId] = useState("");
  const [unattributedOpen, setUnattributedOpen] = useState(false);
  const [deletingVehicleId, setDeletingVehicleId] = useState("");
  const [queuedDeleteIds, setQueuedDeleteIds] = useState<Set<string>>(new Set());
  const [instanceNames, setInstanceNames] = useState<Map<string, string>>(new Map());
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setMessage("");
    try {
      const next = await playersApi.deletedCharacters();
      if (requestIdRef.current !== requestId) return;
      const isSupported = next.capabilities?.deletedCharacters !== false;
      setSupported(isSupported);
      setResult(isSupported ? next : null);
      setMessage(isSupported ? "" : next.reason || "");
      setExpandedId((current) => (current && (next.characters || []).some(
        (character) => character.characterStateId === current) ? current : ""));
    } catch (error) {
      if (requestIdRef.current !== requestId) return;
      setResult(null);
      setSupported(true);
      setMessage(errorText(error));
    } finally {
      if (requestIdRef.current === requestId) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => { requestIdRef.current += 1; };
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    void vehiclesApi.pendingDeletes().then((pending) => {
      if (!cancelled && pending.supported) {
        setQueuedDeleteIds((current) => new Set([
          ...current,
          ...(pending.pending || []).map((entry) => String(entry.vehicleId))
        ]));
      }
    }).catch(() => {
      // Queue state is informational here. The delete endpoint remains the
      // authority and will safely deduplicate an already queued request.
    });
    return () => { cancelled = true; };
  }, []);

  const characters = result?.characters || [];
  const totals = result?.totals;
  const unattributed = result?.unattributed || { bases: [], vehicles: [] };
  const unattributedCount = unattributed.bases.length + unattributed.vehicles.length;
  const partitionMapsKey = [...new Set([
    ...characters.flatMap((character) => [
      ...(Array.isArray(character.bases) ? character.bases : []),
      ...(Array.isArray(character.vehicles) ? character.vehicles : [])
    ]),
    ...unattributed.bases,
    ...unattributed.vehicles
  ].map((asset) => String(asset.partitionMap || "").trim()).filter(Boolean))].sort().join(",");

  useEffect(() => {
    const maps = partitionMapsKey ? partitionMapsKey.split(",") : [];
    if (!maps.length) return undefined;
    const cached = cachedInstanceNames(maps);
    if (cached) {
      setInstanceNames(cached);
      return undefined;
    }
    let cancelled = false;
    void resolveInstanceNames(maps).then((resolved) => {
      if (!cancelled && resolved) setInstanceNames(resolved);
    });
    return () => { cancelled = true; };
  }, [partitionMapsKey]);

  const assetsOf = (character: DeletedCharacterEntry) => ({
    bases: Array.isArray(character.bases) ? character.bases : [],
    vehicles: Array.isArray(character.vehicles) ? character.vehicles : []
  });
  // Refresh keeps the previous result on screen. Tearing the whole tree down for
  // the spinner collapsed the section from ~918px to ~71px and back on every
  // click; only the very first load, with nothing to show yet, gets the panel.
  const showInitialLoading = loading && !result && !message;

  function toggleExpanded(id: string) {
    setExpandedId((current) => (current === id ? "" : id));
  }

  async function deleteVehicle(asset: DeletedCharacterAsset) {
    if (!confirmAction) return;
    const label = asset.name || `vehicle ${asset.id}`;
    const confirmed = await confirmAction(
      `Delete "${label}"? This permanently deletes the vehicle and everything stored in it.`,
      {
        title: "Delete Vehicle",
        confirmLabel: "Delete",
        danger: true,
        details: [{ label: "Location", value: locationLabel(asset, instanceNames), tone: "danger" }],
        warning: "A full database backup is taken automatically. If the vehicle's map is running, deletion is queued until that map safely restarts or stops."
      }
    );
    if (!confirmed) return;

    setActionMessage("");
    setActionFailed(false);
    onError?.("");
    setDeletingVehicleId(asset.id);
    try {
      const response = await vehiclesApi.deleteVehicle(asset.id);
      if (response.result?.queued) {
        setQueuedDeleteIds((current) => new Set(current).add(asset.id));
        setActionMessage(`Delete for "${label}" is queued and will apply when its map next restarts or stops.`);
      } else {
        setActionMessage(`"${label}" was deleted.`);
        await load();
      }
    } catch (error) {
      const text = errorText(error);
      setActionMessage(text);
      setActionFailed(true);
      onError?.(text);
    } finally {
      setDeletingVehicleId("");
    }
  }

  return (
    <section className="sp-stack deleted-character-assets" aria-busy={loading}>
      <div className="sp-note"><Info size={17} aria-hidden="true" /><span>What a deleted character owned stays until it is removed. Recover the character itself in the player's dossier, under Admin and Repairs.</span></div>
      {showInitialLoading && <p className="muted loading-dots" role="status">Loading Deleted Characters</p>}
      {!loading && message && <p className={`sp-note ${supported ? "bad" : ""}`}>{message}</p>}
      {actionMessage && <p className={`sp-note ${actionFailed ? "bad" : "ok"}`} role={actionFailed ? "alert" : "status"}>{actionMessage}</p>}
      {result?.truncated && <p className="sp-note">Results were capped. Some deleted characters or orphaned assets are not shown.</p>}

      {!showInitialLoading && !message && totals && <>
        <section className="sp-card flush"><div className="sp-rows" style={DELETED_COLUMNS}>
          {characters.length ? <><div className="sp-rows-head"><span>Character</span><span>Deleted</span><span>Last Seen</span><span>Left Behind</span><span /></div>{characters.map((character) => {
            const { bases, vehicles } = assetsOf(character), id = character.characterStateId, isExpanded = id === expandedId, name = character.characterName || `Character ${id}`, label = `${isExpanded ? "Collapse" : "Show"} Assets Held By ${name}`, deleted = formatTimestamp(character.deletedAt);
            return <div key={id}><div className="sp-row" data-expand="" onClick={() => toggleExpanded(id)}><div className="sp-cell"><Avatar name={name} /><div><strong data-no-translate>{name}</strong><small><span>{deletionLabel(character.removalReason)}</span>{character.replacementCharacterName && <> · replaced by <span data-no-translate>{character.replacementCharacterName}</span></>}<span className="sp-pl-only-m"> · Deleted {deleted}</span></small></div></div>
              <span className="hide-s">{deleted}</span><span className="muted hide-s">{formatTimestamp(character.lastAvatarActivity || character.lastLoginTime)}</span><span className="hide-s">{`${bases.length} ${bases.length === 1 ? "base" : "bases"}, ${vehicles.length} ${vehicles.length === 1 ? "vehicle" : "vehicles"}`}</span>
              <button type="button" className="sp-btn sm right" title={label} aria-label={label} aria-expanded={isExpanded} onClick={(event) => { event.stopPropagation(); toggleExpanded(id); }}>{isExpanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}{isExpanded ? "Hide" : "Assets"}</button></div>
              {isExpanded && <div className="sp-stack sp-pl-left"><div className="sp-flex"><MetaChip label="Account" value={character.accountId || "Unknown"} /><MetaChip label="Character State" value={id} />{character.flsId && <MetaChip label="FLS" value={character.flsId} />}</div>
                <AssetTable
                  title="Bases"
                  assets={assetsOf(character).bases}
                  emptyMessage="No bases."
                  columns={BASE_COLUMNS}
                  columnLabels={{ id: "Base ID", asset_type: "Type", size: "Size", matched_by: "Matched By" }}
                  onOpen={onOpenBase}
                  instanceNames={instanceNames}
                />
                <AssetTable
                  title="Vehicles"
                  assets={assetsOf(character).vehicles}
                  emptyMessage="No vehicles."
                  columns={VEHICLE_COLUMNS}
                  columnLabels={{ id: "Vehicle ID", asset_type: "Type", size: "Fitted", matched_by: "Matched By" }}
                  onDelete={confirmAction ? deleteVehicle : undefined}
                  deletingId={deletingVehicleId}
                  queuedDeleteIds={queuedDeleteIds}
                  instanceNames={instanceNames}
                />
              </div>}</div>;
          })}</> : <Empty icon={UserRoundX} title="No Deleted Characters">No deleted characters are holding bases or vehicles.</Empty>}</div>
          <div className="sp-pl-foot"><span className="muted sp-small">{totals.deletedCharactersHoldingAssets.toLocaleString()} deleted {totals.deletedCharactersHoldingAssets === 1 ? "character holds" : "characters hold"} {totals.attributedBases.toLocaleString()} {totals.attributedBases === 1 ? "base" : "bases"} and {totals.attributedVehicles.toLocaleString()} {totals.attributedVehicles === 1 ? "vehicle" : "vehicles"}.
            {totals.deletedCharactersWithoutAssets > 0 && ` ${totals.deletedCharactersWithoutAssets.toLocaleString()} other deleted ${totals.deletedCharactersWithoutAssets === 1 ? "character holds" : "characters hold"} none.`}</span><button type="button" className="sp-btn ghost sm sp-push" disabled={loading} onClick={() => void load()}>Refresh</button></div></section>
        <section className="sp-card"><button type="button" className="sp-pl-orphans" aria-expanded={unattributedOpen} onClick={() => setUnattributedOpen((current) => !current)}>{unattributedOpen ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}<span>Unattributed Orphans</span><span className="muted">{unattributedCount.toLocaleString()} {unattributedCount === 1 ? "Asset" : "Assets"}</span></button>
          {unattributedOpen && <div className="sp-stack"><p className="muted">Claimed once but held by no living character, with no respawn record tying them to a specific deleted one.
            A character who never set a respawn point at a base or vehicle leaves it here rather than under their name.</p>
            <AssetTable
              title="Bases"
              assets={unattributed.bases}
              emptyMessage="No unattributed bases."
              columns={BASE_COLUMNS}
              columnLabels={{ id: "Base ID", asset_type: "Type", size: "Size", matched_by: "Matched By" }}
              onOpen={onOpenBase}
              instanceNames={instanceNames}
            />
            <AssetTable
              title="Vehicles"
              assets={unattributed.vehicles}
              emptyMessage="No unattributed vehicles."
              columns={VEHICLE_COLUMNS}
              columnLabels={{ id: "Vehicle ID", asset_type: "Type", size: "Fitted", matched_by: "Matched By" }}
              onDelete={confirmAction ? deleteVehicle : undefined}
              deletingId={deletingVehicleId}
              queuedDeleteIds={queuedDeleteIds}
              instanceNames={instanceNames}
            />
          </div>}</section>
      </>}
      {message && <div><button type="button" className="sp-btn sm" disabled={loading} onClick={() => void load()}>Refresh</button></div>}
    </section>
  );
}

const DELETED_COLUMNS = { "--sp-cols": "1.6fr 1fr 1fr 1fr auto" } as CSSProperties;
